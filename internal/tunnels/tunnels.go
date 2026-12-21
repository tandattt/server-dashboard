package tunnels

import (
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

type CloudflaredRoute struct {
	Hostname   string `json:"hostname"`
	Service    string `json:"service"`
	Protocol   string `json:"protocol"`
	LocalPort  int    `json:"localPort"`
	Healthy    bool   `json:"healthy"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	LatencyMs  int64  `json:"latencyMs"`
	AppName    string `json:"appName,omitempty"`
	Error      string `json:"error,omitempty"`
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
			Hostname string `yaml:"hostname"`
			Service  string `yaml:"service"`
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
		port := 0
		if u, err := url.Parse(ing.Service); err == nil {
			proto = u.Scheme
			if p := u.Port(); p != "" {
				port, _ = strconv.Atoi(p)
			} else if proto == "http" {
				port = 80
			} else if proto == "https" {
				port = 443
			}
		}
		routes = append(routes, CloudflaredRoute{
			Hostname:  ing.Hostname,
			Service:   ing.Service,
			Protocol:  proto,
			LocalPort: port,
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
