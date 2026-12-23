package tunnels

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

type OriginRequestConfig struct {
	HTTPHostHeader         string `yaml:"httpHostHeader,omitempty" json:"httpHostHeader,omitempty"`
	OriginServerName       string `yaml:"originServerName,omitempty" json:"originServerName,omitempty"`
	NoTLSVerify            bool   `yaml:"noTLSVerify,omitempty" json:"noTLSVerify,omitempty"`
	HTTP2Origin            bool   `yaml:"http2Origin,omitempty" json:"http2Origin,omitempty"`
	DisableChunkedEncoding bool   `yaml:"disableChunkedEncoding,omitempty" json:"disableChunkedEncoding,omitempty"`
	ConnectTimeout         string `yaml:"connectTimeout,omitempty" json:"connectTimeout,omitempty"`
}

func (o *OriginRequestConfig) IsEmpty() bool {
	if o == nil {
		return true
	}
	return strings.TrimSpace(o.HTTPHostHeader) == "" &&
		strings.TrimSpace(o.OriginServerName) == "" &&
		strings.TrimSpace(o.ConnectTimeout) == "" &&
		!o.NoTLSVerify &&
		!o.HTTP2Origin &&
		!o.DisableChunkedEncoding
}

func sanitizeOriginRequest(in *OriginRequestConfig) (*OriginRequestConfig, error) {
	if in == nil || in.IsEmpty() {
		return nil, nil
	}
	cleanStr := func(s string) (string, error) {
		s = strings.TrimSpace(s)
		if strings.ContainsAny(s, "\r\n") {
			return "", errors.New("giá trị originRequest không được chứa ký tự xuống dòng")
		}
		return s, nil
	}
	hostHdr, err := cleanStr(in.HTTPHostHeader)
	if err != nil {
		return nil, err
	}
	sni, err := cleanStr(in.OriginServerName)
	if err != nil {
		return nil, err
	}
	timeout, err := cleanStr(in.ConnectTimeout)
	if err != nil {
		return nil, err
	}
	out := &OriginRequestConfig{
		HTTPHostHeader:         hostHdr,
		OriginServerName:       sni,
		NoTLSVerify:            in.NoTLSVerify,
		HTTP2Origin:            in.HTTP2Origin,
		DisableChunkedEncoding: in.DisableChunkedEncoding,
		ConnectTimeout:         timeout,
	}
	if out.IsEmpty() {
		return nil, nil
	}
	return out, nil
}

type CloudflaredRoute struct {
	Hostname      string               `json:"hostname"`
	Service       string               `json:"service"`
	Protocol      string               `json:"protocol"`
	LocalHost     string               `json:"localHost,omitempty"`
	LocalPort     int                  `json:"localPort"`
	OriginRequest *OriginRequestConfig `json:"originRequest,omitempty"`
	Healthy       bool                 `json:"healthy"`
	HTTPStatus    int                  `json:"httpStatus,omitempty"`
	LatencyMs     int64                `json:"latencyMs"`
	AppName       string               `json:"appName,omitempty"`
	Error         string               `json:"error,omitempty"`
}

type FrpProxy struct {
	Name       string `json:"name"`
	Type       string `json:"type"`
	LocalIP    string `json:"localIp"`
	LocalPort  int    `json:"localPort"`
	RemotePort int    `json:"remotePort"`
	ServerAddr string `json:"serverAddr"`
	ServerPort int    `json:"serverPort"`
	Healthy    bool   `json:"healthy"`
	LatencyMs  int64  `json:"latencyMs"`
}

type NginxSite struct {
	Name       string   `json:"name"`
	Path       string   `json:"path"`
	Listens    []string `json:"listens"`
	ServerName string   `json:"serverName"`
	ProxyPass  []string `json:"proxyPass"`
	Root       string   `json:"root"`
}

type AgentStatus struct {
	Name        string `json:"name"`
	Unit        string `json:"unit"`
	Active      bool   `json:"active"`
	State       string `json:"state"`
	Description string `json:"description"`
}

type Overview struct {
	TunnelName  string             `json:"tunnelName"`
	Cloudflared []CloudflaredRoute `json:"cloudflared"`
	FrpProxies  []FrpProxy         `json:"frpProxies"`
	FrpLogTail  string             `json:"frpLogTail,omitempty"`
	NginxSites  []NginxSite        `json:"nginxSites"`
	Agents      []AgentStatus      `json:"agents"`
}

func Inspect(cloudflaredPath, frpcPath, frpcLogPath, nginxDir string, appByPort map[int]string) Overview {
	var ov Overview
	ov.TunnelName, ov.Cloudflared = parseCloudflared(cloudflaredPath, appByPort)
	ov.FrpProxies = parseFrpc(frpcPath)
	ov.FrpLogTail = readTail(frpcLogPath, 25)
	ov.NginxSites = parseNginxSites(nginxDir)
	ov.Agents = checkRemoteAgents()
	return ov
}

func PortDomainMap(cloudflaredPath string) map[int]string {
	res := make(map[int]string)
	_, routes := parseCloudflaredNoProbe(cloudflaredPath)
	for _, r := range routes {
		if r.LocalPort > 0 && r.Hostname != "" {
			if existing, ok := res[r.LocalPort]; ok {
				res[r.LocalPort] = existing + ", " + r.Hostname
			} else {
				res[r.LocalPort] = r.Hostname
			}
		}
	}
	return res
}

func parseCloudflaredNoProbe(cfgPath string) (string, []CloudflaredRoute) {
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		return "", nil
	}
	var doc struct {
		Tunnel  string `yaml:"tunnel"`
		Ingress []struct {
			Hostname      string               `yaml:"hostname"`
			Service       string               `yaml:"service"`
			OriginRequest *OriginRequestConfig `yaml:"originRequest,omitempty"`
		} `yaml:"ingress"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return "", nil
	}

	var routes []CloudflaredRoute
	for _, ing := range doc.Ingress {
		if ing.Hostname == "" && strings.HasPrefix(ing.Service, "http_status:") {
			continue
		}
		proto := "http"
		host := "localhost"
		port := 0
		if u, err := url.Parse(ing.Service); err == nil {
			proto = u.Scheme
			if h := u.Hostname(); h != "" {
				host = h
			}
			if p := u.Port(); p != "" {
				port, _ = strconv.Atoi(p)
			} else if proto == "http" {
				port = 80
			} else if proto == "https" {
				port = 443
			}
		}
		var origReq *OriginRequestConfig
		if ing.OriginRequest != nil && !ing.OriginRequest.IsEmpty() {
			cp := *ing.OriginRequest
			origReq = &cp
		}
		routes = append(routes, CloudflaredRoute{
			Hostname:      ing.Hostname,
			Service:       ing.Service,
			Protocol:      proto,
			LocalHost:     host,
			LocalPort:     port,
			OriginRequest: origReq,
		})
	}
	return doc.Tunnel, routes
}

func parseCloudflared(cfgPath string, appByPort map[int]string) (string, []CloudflaredRoute) {
	tunnelName, routes := parseCloudflaredNoProbe(cfgPath)
	var wg sync.WaitGroup
	for i := range routes {
		if appByPort != nil && routes[i].LocalPort > 0 {
			routes[i].AppName = appByPort[routes[i].LocalPort]
		}
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			probeRoute(&routes[idx])
		}(i)
	}
	wg.Wait()
	return tunnelName, routes
}

func probeRoute(r *CloudflaredRoute) {
	if r.LocalPort <= 0 {
		return
	}
	addr := fmt.Sprintf("127.0.0.1:%d", r.LocalPort)
	start := time.Now()
	conn, err := net.DialTimeout("tcp", addr, 1500*time.Millisecond)
	r.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		r.Healthy = false
		r.Error = "Connection refused / offline"
		return
	}
	_ = conn.Close()
	r.Healthy = true

	if r.Protocol == "http" || r.Protocol == "https" {
		client := &http.Client{
			Timeout: 1500 * time.Millisecond,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		if resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/", r.LocalPort)); err == nil {
			r.HTTPStatus = resp.StatusCode
			_ = resp.Body.Close()
		}
	}
}

func parseFrpc(path string) []FrpProxy {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	lines := strings.Split(string(raw), "\n")
	var serverAddr string
	var serverPort int
	var proxies []FrpProxy
	var cur *FrpProxy

	unquote := func(v string) string {
		v = strings.TrimSpace(v)
		return strings.Trim(v, `"'`)
	}

	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if line == "[[proxies]]" {
			if cur != nil {
				proxies = append(proxies, *cur)
			}
			cur = &FrpProxy{ServerAddr: serverAddr, ServerPort: serverPort}
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.TrimSpace(parts[0])
		v := unquote(parts[1])
		if cur == nil {
			switch k {
			case "serverAddr":
				serverAddr = v
			case "serverPort":
				serverPort, _ = strconv.Atoi(v)
			}
		} else {
			switch k {
			case "name":
				cur.Name = v
			case "type":
				cur.Type = v
			case "localIP":
				cur.LocalIP = v
			case "localPort":
				cur.LocalPort, _ = strconv.Atoi(v)
			case "remotePort":
				cur.RemotePort, _ = strconv.Atoi(v)
			}
		}
	}
	if cur != nil {
		proxies = append(proxies, *cur)
	}

	for i := range proxies {
		if proxies[i].LocalPort > 0 {
			ip := proxies[i].LocalIP
			if ip == "" {
				ip = "127.0.0.1"
			}
			start := time.Now()
			if conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", ip, proxies[i].LocalPort), 1200*time.Millisecond); err == nil {
				proxies[i].Healthy = true
				proxies[i].LatencyMs = time.Since(start).Milliseconds()
				_ = conn.Close()
			}
		}
	}
	return proxies
}

var (
	reListen     = regexp.MustCompile(`(?m)^\s*listen\s+([^;]+);`)
	reServerName = regexp.MustCompile(`(?m)^\s*server_name\s+([^;]+);`)
	reProxyPass  = regexp.MustCompile(`(?m)^\s*proxy_pass\s+([^;]+);`)
	reRoot       = regexp.MustCompile(`(?m)^\s*root\s+([^;]+);`)
)

func parseNginxSites(dir string) []NginxSite {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []NginxSite
	for _, e := range entries {
		full := filepath.Join(dir, e.Name())
		raw, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		// Strip commented lines
		var cleanLines []string
		for _, ln := range strings.Split(string(raw), "\n") {
			t := strings.TrimSpace(ln)
			if strings.HasPrefix(t, "#") {
				continue
			}
			cleanLines = append(cleanLines, ln)
		}
		content := strings.Join(cleanLines, "\n")

		site := NginxSite{
			Name: e.Name(),
			Path: full,
		}
		for _, m := range reListen.FindAllStringSubmatch(content, -1) {
			site.Listens = append(site.Listens, strings.TrimSpace(m[1]))
		}
		if m := reServerName.FindStringSubmatch(content); len(m) > 1 {
			site.ServerName = strings.TrimSpace(m[1])
		}
		for _, m := range reProxyPass.FindAllStringSubmatch(content, -1) {
			site.ProxyPass = append(site.ProxyPass, strings.TrimSpace(m[1]))
		}
		if m := reRoot.FindStringSubmatch(content); len(m) > 1 {
			site.Root = strings.TrimSpace(m[1])
		}
		out = append(out, site)
	}
	return out
}

func checkRemoteAgents() []AgentStatus {
	targets := []struct {
		name string
		unit string
		desc string
	}{
		{"Cloudflare Tunnel", "cloudflared.service", "Public HTTPS Ingress (*.tdat.site, *.carot.site)"},
		{"Nginx Reverse Proxy", "nginx.service", "Local HTTP/HTTPS Web Server (Port 80/443)"},
		{"FRP Client Tunnel", "frpc.service", "TCP Proxy Tunnel (ssh.carot.site)"},
		{"Tailscale Mesh VPN", "tailscaled.service", "Zero-config WireGuard VPN"},
		{"RustDesk Remote", "rustdesk.service", "Remote Desktop P2P Agent"},
		{"XRDP Server", "xrdp.service", "RDP Remote Desktop (Port 3389)"},
		{"OpenSSH Server", "ssh.service", "SSH Terminal Access (Port 22)"},
		{"Docker Engine (Snap)", "snap.docker.dockerd.service", "Container Runtime Daemon"},
	}

	out := make([]AgentStatus, len(targets))
	for i, t := range targets {
		cmd := exec.Command("systemctl", "is-active", t.unit)
		b, _ := cmd.Output()
		state := strings.TrimSpace(string(b))
		if state == "" {
			state = "unknown"
		}
		out[i] = AgentStatus{
			Name:        t.name,
			Unit:        t.unit,
			Active:      state == "active",
			State:       state,
			Description: t.desc,
		}
	}
	return out
}

func readTail(path string, maxLines int) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return strings.Join(lines, "\n")
}

var validHostnameRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`)

type cfIngressEntry struct {
	Hostname      string               `yaml:"hostname,omitempty"`
	Service       string               `yaml:"service"`
	OriginRequest *OriginRequestConfig `yaml:"originRequest,omitempty"`
}

type cfConfigDoc struct {
	Tunnel          string           `yaml:"tunnel"`
	CredentialsFile string           `yaml:"credentials-file"`
	Ingress         []cfIngressEntry `yaml:"ingress"`
}

func readCloudflaredDoc(cfgPath string) (*cfConfigDoc, error) {
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		return nil, fmt.Errorf("không thể đọc %s: %w", cfgPath, err)
	}
	var doc cfConfigDoc
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("lỗi phân tích YAML %s: %w", cfgPath, err)
	}
	return &doc, nil
}

func writeCloudflaredDoc(cfgPath, backupDir string, doc *cfConfigDoc) error {
	// Ensure catch-all rule is always last
	var routes []cfIngressEntry
	catchAll := cfIngressEntry{Service: "http_status:404"}
	for _, ing := range doc.Ingress {
		if strings.TrimSpace(ing.Hostname) == "" {
			if strings.TrimSpace(ing.Service) != "" {
				catchAll = ing
			}
			continue
		}
		routes = append(routes, ing)
	}

	var sb strings.Builder
	sb.WriteString("tunnel: " + doc.Tunnel + "\n")
	if doc.CredentialsFile != "" {
		sb.WriteString("credentials-file: " + doc.CredentialsFile + "\n")
	}
	sb.WriteString("\ningress:\n")
	for _, r := range routes {
		sb.WriteString("  - hostname: " + r.Hostname + "\n")
		sb.WriteString("    service: " + r.Service + "\n")
		if r.OriginRequest != nil && !r.OriginRequest.IsEmpty() {
			sb.WriteString("    originRequest:\n")
			if r.OriginRequest.HTTPHostHeader != "" {
				sb.WriteString("      httpHostHeader: " + r.OriginRequest.HTTPHostHeader + "\n")
			}
			if r.OriginRequest.OriginServerName != "" {
				sb.WriteString("      originServerName: " + r.OriginRequest.OriginServerName + "\n")
			}
			if r.OriginRequest.NoTLSVerify {
				sb.WriteString("      noTLSVerify: true\n")
			}
			if r.OriginRequest.HTTP2Origin {
				sb.WriteString("      http2Origin: true\n")
			}
			if r.OriginRequest.DisableChunkedEncoding {
				sb.WriteString("      disableChunkedEncoding: true\n")
			}
			if r.OriginRequest.ConnectTimeout != "" {
				sb.WriteString("      connectTimeout: " + r.OriginRequest.ConnectTimeout + "\n")
			}
		}
		sb.WriteString("\n")
	}
	sb.WriteString("  - service: " + catchAll.Service + "\n")
	content := []byte(sb.String())

	// Validate via cloudflared CLI if available before overwriting live config
	if cfBin, err := exec.LookPath("cloudflared"); err == nil {
		tmp, err := os.CreateTemp("", "cloudflared-validate-*.yml")
		if err == nil {
			tmpPath := tmp.Name()
			_, _ = tmp.Write(content)
			_ = tmp.Close()
			defer os.Remove(tmpPath)

			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, cfBin, "tunnel", "ingress", "validate", "--config", tmpPath)
			if out, err := cmd.CombinedOutput(); err != nil {
				return fmt.Errorf("cấu hình không hợp lệ (cloudflared validate): %s", strings.TrimSpace(string(out)))
			}
		}
	}

	// Backup previous config into data dir
	if backupDir != "" {
		if oldRaw, err := os.ReadFile(cfgPath); err == nil {
			_ = os.WriteFile(filepath.Join(backupDir, "cloudflared-config.yml.bak"), oldRaw, 0600)
		}
	}

	// Preserve existing file mode if possible
	mode := os.FileMode(0644)
	if st, err := os.Stat(cfgPath); err == nil {
		mode = st.Mode().Perm()
	}
	return os.WriteFile(cfgPath, content, mode)
}

func UpsertCloudflaredRoute(cfgPath, backupDir, hostname, protocol string, port int, host string, originReq *OriginRequestConfig) (string, error) {
	h := strings.ToLower(strings.TrimSpace(hostname))
	h = strings.TrimPrefix(h, "https://")
	h = strings.TrimPrefix(h, "http://")
	h = strings.TrimSuffix(h, "/")
	if idx := strings.IndexByte(h, '/'); idx >= 0 {
		h = h[:idx]
	}
	if !validHostnameRe.MatchString(h) {
		return "", errors.New("tên miền không hợp lệ (VD: app.tdat.site)")
	}
	if port < 1 || port > 65535 {
		return "", errors.New("cổng (port) phải nằm trong khoảng 1–65535")
	}

	proto := strings.ToLower(strings.TrimSpace(protocol))
	switch proto {
	case "", "http":
		proto = "http"
	case "https", "tcp", "ssh", "rdp":
	default:
		return "", errors.New("giao thức không hợp lệ (chỉ hỗ trợ http, https, tcp, ssh, rdp)")
	}

	targetHost := strings.TrimSpace(host)
	if targetHost == "" {
		targetHost = "localhost"
	}
	if strings.ContainsAny(targetHost, " \t\r\n/") {
		return "", errors.New("địa chỉ host không hợp lệ (VD: localhost hoặc 127.0.0.1)")
	}
	cleanOrigin, err := sanitizeOriginRequest(originReq)
	if err != nil {
		return "", err
	}
	serviceURL := fmt.Sprintf("%s://%s:%d", proto, targetHost, port)

	doc, err := readCloudflaredDoc(cfgPath)
	if err != nil {
		return "", err
	}

	updated := false
	for i := range doc.Ingress {
		if strings.EqualFold(strings.TrimSpace(doc.Ingress[i].Hostname), h) {
			doc.Ingress[i].Hostname = h
			doc.Ingress[i].Service = serviceURL
			doc.Ingress[i].OriginRequest = cleanOrigin
			updated = true
			break
		}
	}
	if !updated {
		doc.Ingress = append(doc.Ingress, cfIngressEntry{
			Hostname:      h,
			Service:       serviceURL,
			OriginRequest: cleanOrigin,
		})
	}

	if err := writeCloudflaredDoc(cfgPath, backupDir, doc); err != nil {
		return "", err
	}
	return serviceURL, nil
}

func DeleteCloudflaredRoute(cfgPath, backupDir, hostname string) error {
	h := strings.ToLower(strings.TrimSpace(hostname))
	if h == "" {
		return errors.New("thiếu tên miền cần xóa")
	}
	doc, err := readCloudflaredDoc(cfgPath)
	if err != nil {
		return err
	}

	var kept []cfIngressEntry
	found := false
	for _, ing := range doc.Ingress {
		if strings.EqualFold(strings.TrimSpace(ing.Hostname), h) {
			found = true
			continue
		}
		kept = append(kept, ing)
	}
	if !found {
		return fmt.Errorf("không tìm thấy tên miền '%s' trong config", h)
	}
	doc.Ingress = kept
	return writeCloudflaredDoc(cfgPath, backupDir, doc)
}

func CanRestartCloudflared() bool {
	if os.Geteuid() == 0 {
		return true
	}
	if _, err := os.Stat("/etc/sudoers.d/nexusops-cloudflared"); err == nil {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "sudo", "-n", "-l", "/usr/bin/systemctl", "restart", "cloudflared.service")
	return cmd.Run() == nil
}

// RestartCloudflared schedules a graceful restart of cloudflared.service after a brief 350ms delay
// so the HTTP 200 response finishes flushing cleanly even when the user accesses NexusOps through
// Cloudflare Tunnel itself (preventing false HTTP 502 errors).
func RestartCloudflared() (restarted bool, needsSudo bool, message string) {
	if !CanRestartCloudflared() {
		return false, true, "Cần quyền root để restart cloudflared. Hãy chạy lệnh 1 lần 'Restart Cloudflared không cần mật khẩu' trong Web Terminal."
	}

	time.AfterFunc(350*time.Millisecond, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		var cmd *exec.Cmd
		if os.Geteuid() == 0 {
			cmd = exec.CommandContext(ctx, "/usr/bin/systemctl", "restart", "cloudflared.service")
		} else {
			cmd = exec.CommandContext(ctx, "sudo", "-n", "/usr/bin/systemctl", "restart", "cloudflared.service")
		}
		_ = cmd.Run()
	})
	return true, false, "Đã gửi lệnh khởi động lại cloudflared.service! Nếu đang vào qua domain Cloudflare, kết nối sẽ tự hồi phục sau 3–5 giây."
}
