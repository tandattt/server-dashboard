package apps

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"

	"server-dashboard/internal/docker"
)

type PortStatus struct {
	Port       int    `json:"port"`
	BindIP     string `json:"bindIp"`
	Online     bool   `json:"online"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	LatencyMs  int64  `json:"latencyMs"`
	Domain     string `json:"domain,omitempty"`
}

type AppExtraMetric struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type AppProject struct {
	ID              string           `json:"id"`
	Name            string           `json:"name"`
	Category        string           `json:"category"` // "src" or "database/container"
	Path            string           `json:"path"`
	TechStack       []string         `json:"techStack"`
	PrimaryCompose  string           `json:"primaryCompose,omitempty"`
	ComposeFiles    []string         `json:"composeFiles"`
	ComposeServices []string         `json:"composeServices"`
	ConfigFiles     []string         `json:"configFiles"`
	Ports           []PortStatus     `json:"ports"`
	PublicDomains   []string         `json:"publicDomains"`
	Status          string           `json:"status"` // "running", "partial", "stopped", "standalone"
	Containers      []string         `json:"containers"`
	DiskBytes       int64            `json:"diskBytes"`
	LastModified    time.Time        `json:"lastModified"`
	Extras          []AppExtraMetric `json:"extras,omitempty"`
}

type sizeCacheEntry struct {
	bytes int64
	at    time.Time
}

type Manager struct {
	srcRoot       string
	containerRoot string
	storageRoot   string
	mu            sync.Mutex
	sizeCache     map[string]sizeCacheEntry
}

func NewManager(srcRoot, containerRoot, storageRoot string) *Manager {
	return &Manager{
		srcRoot:       srcRoot,
		containerRoot: containerRoot,
		storageRoot:   storageRoot,
		sizeCache:     make(map[string]sizeCacheEntry),
	}
}

var composeCandidates = []string{
	"docker-compose.v3.yml",
	"docker-compose.yml",
	"docker-compose.yaml",
	"compose.yaml",
	"compose.yml",
}

var inspectableFiles = []string{
	"docker-compose.v3.yml",
	"docker-compose.yml",
	"docker-compose.yaml",
	"compose.yaml",
	"Dockerfile",
	"Dockerfile.v3",
	".env",
	".env.example",
	"appsettings.json",
	"appsettings.Production.json",
	"next.config.ts",
	"next.config.mjs",
	"requirements.txt",
	"README.md",
}

func (m *Manager) Discover(domainByPort map[int]string, containers []docker.ContainerSummary) []AppProject {
	var dirs []struct {
		id       string
		name     string
		category string
		path     string
	}

	// Scan /home/tdat/container/*
	if entries, err := os.ReadDir(m.containerRoot); err == nil {
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			full := filepath.Join(m.containerRoot, e.Name())
			dirs = append(dirs, struct {
				id, name, category, path string
			}{
				id:       "container-" + e.Name(),
				name:     e.Name(),
				category: "infrastructure",
				path:     full,
			})
		}
	}

	// Scan /home/tdat/src/* (and nested 1-level subprojects if parent has no compose/code of its own, e.g. mindx/gamemaker)
	if entries, err := os.ReadDir(m.srcRoot); err == nil {
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			full := filepath.Join(m.srcRoot, e.Name())
			if hasProjectMarkers(full) {
				dirs = append(dirs, struct {
					id, name, category, path string
				}{
					id:       "src-" + e.Name(),
					name:     e.Name(),
					category: "application",
					path:     full,
				})
			} else {
				// Check nested directories (like /home/tdat/src/mindx/*)
				subs, _ := os.ReadDir(full)
				addedSub := false
				for _, sub := range subs {
					if !sub.IsDir() || strings.HasPrefix(sub.Name(), ".") {
						continue
					}
					subFull := filepath.Join(full, sub.Name())
					if hasProjectMarkers(subFull) {
						addedSub = true
						dirs = append(dirs, struct {
							id, name, category, path string
						}{
							id:       "src-" + e.Name() + "-" + sub.Name(),
							name:     e.Name() + "/" + sub.Name(),
							category: "application",
							path:     subFull,
						})
					}
				}
				if !addedSub {
					dirs = append(dirs, struct {
						id, name, category, path string
					}{
						id:       "src-" + e.Name(),
						name:     e.Name(),
						category: "application",
						path:     full,
					})
				}
			}
		}
	}

	results := make([]AppProject, len(dirs))
	var wg sync.WaitGroup
	for i, d := range dirs {
		wg.Add(1)
		go func(idx int, item struct{ id, name, category, path string }) {
			defer wg.Done()
			results[idx] = m.inspectApp(item.id, item.name, item.category, item.path, domainByPort, containers)
		}(i, d)
	}
	wg.Wait()

	sort.Slice(results, func(i, j int) bool {
		rank := func(s string) int {
			switch s {
			case "running":
				return 0
			case "partial":
				return 1
			case "stopped":
				return 2
			default:
				return 3
			}
		}
		if rank(results[i].Status) != rank(results[j].Status) {
			return rank(results[i].Status) < rank(results[j].Status)
		}
		return strings.ToLower(results[i].Name) < strings.ToLower(results[j].Name)
	})

	return results
}

func hasProjectMarkers(dir string) bool {
	markers := []string{
		"docker-compose.yml", "docker-compose.yaml", "compose.yaml", "docker-compose.v3.yml",
		"Dockerfile", "package.json", "go.mod", "requirements.txt", "appsettings.json", "index.html",
	}
	for _, m := range markers {
		if _, err := os.Stat(filepath.Join(dir, m)); err == nil {
			return true
		}
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "*.jar"))
	if len(matches) > 0 {
		return true
	}
	csMatches, _ := filepath.Glob(filepath.Join(dir, "*.csproj"))
	if len(csMatches) > 0 {
		return true
	}
	pyMatches, _ := filepath.Glob(filepath.Join(dir, "*.py"))
	return len(pyMatches) > 0
}

func (m *Manager) inspectApp(id, name, category, dir string, domainByPort map[int]string, containers []docker.ContainerSummary) AppProject {
	app := AppProject{
		ID:       id,
		Name:     name,
		Category: category,
		Path:     dir,
	}

	if st, err := os.Stat(dir); err == nil {
		app.LastModified = st.ModTime()
	}

	for _, cf := range composeCandidates {
		if _, err := os.Stat(filepath.Join(dir, cf)); err == nil {
			app.ComposeFiles = append(app.ComposeFiles, cf)
		}
	}
	if len(app.ComposeFiles) > 0 {
		app.PrimaryCompose = app.ComposeFiles[0]
	}

	for _, f := range inspectableFiles {
		if _, err := os.Stat(filepath.Join(dir, f)); err == nil {
			app.ConfigFiles = append(app.ConfigFiles, f)
		}
	}

	app.TechStack = detectTechStack(dir)
	envMap := loadDotEnv(filepath.Join(dir, ".env"))

	// Parse ports & services from compose files
	portMap := make(map[int]string) // port -> bindIP
	serviceSet := make(map[string]bool)
	var usesHostNet bool

	for _, cf := range app.ComposeFiles {
		svcs, ports, hostNet := parseComposeFile(filepath.Join(dir, cf), envMap)
		if hostNet {
			usesHostNet = true
		}
		for _, s := range svcs {
			if !serviceSet[s] {
				serviceSet[s] = true
				app.ComposeServices = append(app.ComposeServices, s)
			}
		}
		for p, ip := range ports {
			if _, exists := portMap[p]; !exists {
				portMap[p] = ip
			}
		}
	}

	// Extra port detection for host_network or standalone projects (like mynote backend 5006, elearning 8080, server-dashboard 9090)
	if usesHostNet {
		// Look for port hints in docker-compose comments or backend/appsettings.json
		for _, cf := range app.ComposeFiles {
			if raw, err := os.ReadFile(filepath.Join(dir, cf)); err == nil {
				for _, p := range extractCommentPorts(string(raw)) {
					if _, ok := portMap[p]; !ok {
						portMap[p] = "0.0.0.0"
					}
				}
			}
		}
	}
	if filepath.Base(dir) == "elearning" && len(portMap) == 0 {
		portMap[8080] = "127.0.0.1"
	}
	if filepath.Base(dir) == "server-dashboard" && len(portMap) == 0 {
		portMap[9090] = "0.0.0.0"
	}

	// Match Docker containers if available
	for _, c := range containers {
		if c.ComposeWorkdir == dir || strings.EqualFold(c.ComposeProject, filepath.Base(dir)) {
			label := fmt.Sprintf("%s (%s)", c.Name, c.State)
			app.Containers = append(app.Containers, label)
			for _, pb := range c.Ports {
				if pb.PublicPort > 0 {
					if _, ok := portMap[pb.PublicPort]; !ok {
						portMap[pb.PublicPort] = pb.IP
					}
				}
			}
		}
	}

	// Probe each port
	var portNums []int
	for p := range portMap {
		portNums = append(portNums, p)
	}
	sort.Ints(portNums)

	onlineCount := 0
	domainSet := make(map[string]bool)
	for _, p := range portNums {
		ps := probeLocalPort(p, portMap[p])
		if dom := domainByPort[p]; dom != "" {
			ps.Domain = dom
			for _, singleDom := range strings.Split(dom, ",") {
				singleDom = strings.TrimSpace(singleDom)
				if singleDom != "" && !domainSet[singleDom] {
					domainSet[singleDom] = true
					app.PublicDomains = append(app.PublicDomains, singleDom)
				}
			}
		}
		if ps.Online {
			onlineCount++
		}
		app.Ports = append(app.Ports, ps)
	}

	if len(app.Ports) > 0 {
		if onlineCount == len(app.Ports) {
			app.Status = "running"
		} else if onlineCount > 0 {
			app.Status = "partial"
		} else {
			app.Status = "stopped"
		}
	} else if len(app.ComposeFiles) > 0 {
		app.Status = "stopped"
	} else {
		app.Status = "standalone"
	}

	app.DiskBytes = m.cachedDirSize(dir)
	app.Extras = m.collectDomainExtras(name, dir)

	return app
}

func (m *Manager) collectDomainExtras(name, dir string) []AppExtraMetric {
	var extras []AppExtraMetric
	base := strings.ToLower(filepath.Base(dir))

	// Camera AI Alerts counter
	if base == "camera" {
		alertsDir := filepath.Join(dir, "alerts")
		if entries, err := os.ReadDir(alertsDir); err == nil {
			extras = append(extras, AppExtraMetric{
				Label: "Ảnh cảnh báo AI (alerts)",
				Value: fmt.Sprintf("%d files", len(entries)),
			})
		}
		if _, err := os.Stat(filepath.Join(dir, "yolov8n_openvino_model")); err == nil {
			extras = append(extras, AppExtraMetric{
				Label: "AI Accelerator",
				Value: "YOLOv8 OpenVINO (Intel iGPU)",
			})
		}
	}

	// Image storage hub external storage stats
	if base == "image-storage-hub" && m.storageRoot != "" {
		imgDir := filepath.Join(m.storageRoot, "image")
		if st, err := os.Stat(imgDir); err == nil && st.IsDir() {
			sz := m.cachedDirSize(imgDir)
			extras = append(extras, AppExtraMetric{
				Label: "Kho ảnh ngoài (/home/tdat/storage/image)",
				Value: humanBytes(sz),
			})
		}
	}

	// Sculptok check-in history file size
	if base == "sculptok-dotnet" {
		if st, err := os.Stat(filepath.Join(dir, "checkin_history.json")); err == nil {
			extras = append(extras, AppExtraMetric{
				Label: "Dữ liệu checkin_history.json",
				Value: humanBytes(st.Size()),
			})
		}
	}

	_ = name
	return extras
}

func humanBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(b)/float64(div), "KMGTPE"[exp])
}

func (m *Manager) cachedDirSize(dir string) int64 {
	m.mu.Lock()
	if entry, ok := m.sizeCache[dir]; ok && time.Since(entry.at) < 3*time.Minute {
		m.mu.Unlock()
		return entry.bytes
	}
	m.mu.Unlock()

	var total int64
	const maxEntries = 25000
	visited := 0
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		visited++
		if visited > maxEntries {
			return filepath.SkipAll
		}
		if d.IsDir() && (d.Name() == "node_modules" || d.Name() == ".git") {
			// Still count quickly or skip deep traversal if huge
		}
		if !d.IsDir() {
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})

	m.mu.Lock()
	m.sizeCache[dir] = sizeCacheEntry{bytes: total, at: time.Now()}
	m.mu.Unlock()
	return total
}

func detectTechStack(dir string) []string {
	var tags []string
	add := func(t string) {
		for _, existing := range tags {
			if existing == t {
				return
			}
		}
		tags = append(tags, t)
	}

	for _, cf := range composeCandidates {
		if raw, err := os.ReadFile(filepath.Join(dir, cf)); err == nil {
			add("Docker Compose")
			s := strings.ToLower(string(raw))
			if strings.Contains(s, "postgres:") {
				add("PostgreSQL")
			}
			if strings.Contains(s, "mysql:") {
				add("MySQL")
			}
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
		add("Go")
	}
	if _, err := os.Stat(filepath.Join(dir, "next.config.ts")); err == nil {
		add("Next.js")
	} else if _, err := os.Stat(filepath.Join(dir, "next.config.mjs")); err == nil {
		add("Next.js")
	}
	if _, err := os.Stat(filepath.Join(dir, "appsettings.json")); err == nil {
		add(".NET Core")
	} else if m, _ := filepath.Glob(filepath.Join(dir, "*.csproj")); len(m) > 0 {
		add(".NET Core")
	}
	if _, err := os.Stat(filepath.Join(dir, "backend", "appsettings.json")); err == nil {
		add(".NET Core")
	}
	if _, err := os.Stat(filepath.Join(dir, "frontend", "package.json")); err == nil {
		add("React / Vite")
	}
	if _, err := os.Stat(filepath.Join(dir, "CameraV3.py")); err == nil {
		add("Python AI")
		add("OpenVINO")
	} else if _, err := os.Stat(filepath.Join(dir, "requirements.txt")); err == nil {
		add("Python")
	} else if m, _ := filepath.Glob(filepath.Join(dir, "*.py")); len(m) > 0 {
		add("Python")
	}
	if m, _ := filepath.Glob(filepath.Join(dir, "*.jar")); len(m) > 0 {
		add("Java Spring Boot")
	}
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && len(tags) == 0 {
		add("Static HTML/JS")
	}
	return tags
}

func loadDotEnv(path string) map[string]string {
	res := make(map[string]string)
	raw, err := os.ReadFile(path)
	if err != nil {
		return res
	}
	for _, ln := range strings.Split(string(raw), "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" || strings.HasPrefix(ln, "#") {
			continue
		}
		parts := strings.SplitN(ln, "=", 2)
		if len(parts) == 2 {
			res[strings.TrimSpace(parts[0])] = strings.Trim(strings.TrimSpace(parts[1]), `"'`)
		}
	}
	return res
}

var reEnvPlaceholder = regexp.MustCompile(`\$\{([A-Za-z0-9_]+)(?::-([^}]*))?\}`)

func expandEnvVars(s string, env map[string]string) string {
	return reEnvPlaceholder.ReplaceAllStringFunc(s, func(match string) string {
		sub := reEnvPlaceholder.FindStringSubmatch(match)
		if len(sub) < 2 {
			return match
		}
		if val, ok := env[sub[1]]; ok && val != "" {
			return val
		}
		if len(sub) >= 3 {
			return sub[2]
		}
		return ""
	})
}

func parseComposeFile(path string, env map[string]string) (services []string, ports map[int]string, usesHostNet bool) {
	ports = make(map[int]string)
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var doc struct {
		Services map[string]struct {
			NetworkMode string   `yaml:"network_mode"`
			Ports       []string `yaml:"ports"`
		} `yaml:"services"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return
	}
	for svcName, svc := range doc.Services {
		services = append(services, svcName)
		if svc.NetworkMode == "host" {
			usesHostNet = true
		}
		for _, pSpec := range svc.Ports {
			expanded := expandEnvVars(pSpec, env)
			// Strip "/tcp" or "/udp"
			if idx := strings.IndexByte(expanded, '/'); idx >= 0 {
				expanded = expanded[:idx]
			}
			parts := strings.Split(expanded, ":")
			switch len(parts) {
			case 2:
				if hp, err := strconv.Atoi(parts[0]); err == nil && hp > 0 {
					ports[hp] = "0.0.0.0"
				}
			case 3:
				if hp, err := strconv.Atoi(parts[1]); err == nil && hp > 0 {
					ports[hp] = parts[0]
				}
			}
		}
	}
	sort.Strings(services)
	return
}

var reCommentPort = regexp.MustCompile(`(?i)port\s+([0-9]{2,5})`)

func extractCommentPorts(raw string) []int {
	var out []int
	for _, m := range reCommentPort.FindAllStringSubmatch(raw, -1) {
		if p, err := strconv.Atoi(m[1]); err == nil && p > 0 && p < 65536 {
			out = append(out, p)
		}
	}
	return out
}

func probeLocalPort(port int, bindIP string) PortStatus {
	if bindIP == "" {
		bindIP = "0.0.0.0"
	}
	ps := PortStatus{Port: port, BindIP: bindIP}
	start := time.Now()
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 1000*time.Millisecond)
	ps.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		return ps
	}
	_ = conn.Close()
	ps.Online = true

	// Quick HTTP check for non-DB ports
	if port != 5432 && port != 3306 && port != 6379 && port != 22 {
		client := &http.Client{
			Timeout: 1000 * time.Millisecond,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		if resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/", port)); err == nil {
			ps.HTTPStatus = resp.StatusCode
			_ = resp.Body.Close()
		}
	}
	return ps
}

func (m *Manager) resolveAppDir(appID string) (string, error) {
	// Re-scan lightweight list to validate appID against known directories (prevents path traversal)
	projects := m.Discover(nil, nil)
	for _, p := range projects {
		if p.ID == appID {
			return p.Path, nil
		}
	}
	return "", errors.New("không tìm thấy ứng dụng: " + appID)
}

func (m *Manager) ReadProjectFile(appID, relName string, maskSecrets bool) (string, error) {
	dir, err := m.resolveAppDir(appID)
	if err != nil {
		return "", err
	}
	cleanName := filepath.Base(relName)
	allowed := false
	for _, f := range inspectableFiles {
		if f == cleanName {
			allowed = true
			break
		}
	}
	if !allowed {
		return "", errors.New("tệp không nằm trong danh sách cho phép xem nhanh")
	}
	raw, err := os.ReadFile(filepath.Join(dir, cleanName))
	if err != nil {
		return "", err
	}
	content := string(raw)
	if maskSecrets && (strings.HasPrefix(cleanName, ".env") || strings.Contains(strings.ToLower(cleanName), "appsettings")) {
		content = maskSensitiveText(content)
	}
	return content, nil
}

var reSensitiveKV = regexp.MustCompile(`(?im)(password|secret|token|key|pwd)(\s*[:=]\s*["']?)([^"'\r\n,}]+)`)

func maskSensitiveText(s string) string {
	return reSensitiveKV.ReplaceAllString(s, "${1}${2}••••••••")
}

func (m *Manager) RunComposeAction(appID, composeFile, action string) (string, error) {
	dir, err := m.resolveAppDir(appID)
	if err != nil {
		return "", err
	}
	if composeFile == "" {
		for _, cf := range composeCandidates {
			if _, err := os.Stat(filepath.Join(dir, cf)); err == nil {
				composeFile = cf
				break
			}
		}
	} else {
		composeFile = filepath.Base(composeFile)
		validCompose := false
		for _, cf := range composeCandidates {
			if cf == composeFile {
				validCompose = true
				break
			}
		}
		if !validCompose {
			return "", errors.New("tệp docker-compose không hợp lệ")
		}
	}
	if composeFile == "" {
		return "", errors.New("ứng dụng này không có tệp docker-compose")
	}

	var args []string
	// Detect whether "docker compose" or "docker-compose" is available
	composeBin := "docker"
	baseArgs := []string{"compose", "-f", composeFile}
	if _, err := exec.LookPath("docker"); err != nil {
		if _, err2 := exec.LookPath("docker-compose"); err2 == nil {
			composeBin = "docker-compose"
			baseArgs = []string{"-f", composeFile}
		}
	}

	switch action {
	case "up":
		args = append(baseArgs, "up", "-d")
	case "stop":
		args = append(baseArgs, "stop")
	case "restart":
		args = append(baseArgs, "restart")
	case "down":
		args = append(baseArgs, "down")
	case "logs":
		args = append(baseArgs, "logs", "--tail=150", "--no-color")
	case "ps":
		args = append(baseArgs, "ps")
	default:
		return "", errors.New("hành động compose không hợp lệ: " + action)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, composeBin, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	outputStr := strings.TrimSpace(string(out))
	if err != nil {
		if strings.Contains(strings.ToLower(outputStr), "permission denied") {
			return outputStr, fmt.Errorf("chưa có quyền truy cập /var/run/docker.sock (%s)", outputStr)
		}
		return outputStr, fmt.Errorf("%v: %s", err, outputStr)
	}
	return outputStr, nil
}
