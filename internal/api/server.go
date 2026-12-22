package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"

	"server-dashboard/internal/apps"
	"server-dashboard/internal/audit"
	"server-dashboard/internal/auth"
	"server-dashboard/internal/config"
	"server-dashboard/internal/docker"
	"server-dashboard/internal/ports"
	"server-dashboard/internal/processes"
	"server-dashboard/internal/screen"
	"server-dashboard/internal/services"
	"server-dashboard/internal/storage"
	"server-dashboard/internal/system"
	"server-dashboard/internal/terminal"
	"server-dashboard/internal/tunnels"
)

type Server struct {
	cfg          *config.Config
	authMgr      *auth.Manager
	loginLimiter *auth.LoginLimiter
	auditLog     *audit.Logger
	collector    *system.Collector
	dockerCli    *docker.Client
	appsMgr      *apps.Manager
	procMgr      *processes.Manager
	storageEx    *storage.Explorer
	snippets     *terminal.SnippetStore
	screenMgr    *screen.Manager
	webFS        fs.FS
}

func NewServer(cfg *config.Config, webFS fs.FS) *Server {
	col := system.NewCollector()
	col.Start(2 * time.Second)

	// Warm up process CPU delta once
	pm := processes.NewManager()
	_ = pm.List("", "cpu", 10)

	return &Server{
		cfg:          cfg,
		authMgr:      auth.New(cfg),
		loginLimiter: auth.NewLoginLimiter(),
		auditLog:     audit.New(cfg.DataDir),
		collector:    col,
		dockerCli:    docker.NewClient(cfg.DockerSocketPath),
		appsMgr:      apps.NewManager(cfg.SrcRoot, cfg.ContainerRoot, cfg.StorageRoot),
		procMgr:      pm,
		storageEx:    storage.NewExplorer(cfg.AllowedRoots),
		snippets:     terminal.NewSnippetStore(cfg.DataDir),
		screenMgr:    screen.NewManager(cfg.GetScreenStreamEnabled()),
		webFS:        webFS,
	}
}

var wsUpgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Auth endpoints
	mux.HandleFunc("/api/auth/login", s.handleLogin)
	mux.HandleFunc("/api/auth/me", s.authMgr.Middleware(s.handleMe))
	mux.HandleFunc("/api/auth/password", s.authMgr.Middleware(s.handlePasswordChange))

	// System & Live WebSocket
	mux.HandleFunc("/api/system/overview", s.authMgr.Middleware(s.handleOverview))
	mux.HandleFunc("/api/ws/metrics", s.authMgr.Middleware(s.handleMetricsWS))

	// Applications & Compose ecosystem
	mux.HandleFunc("/api/apps", s.authMgr.Middleware(s.handleAppsList))
	mux.HandleFunc("/api/apps/file", s.authMgr.Middleware(s.handleAppFile))
	mux.HandleFunc("/api/apps/action", s.authMgr.Middleware(s.handleAppAction))

	// Docker Engine
	mux.HandleFunc("/api/docker/containers", s.authMgr.Middleware(s.handleDockerContainers))
	mux.HandleFunc("/api/docker/container/action", s.authMgr.Middleware(s.handleDockerContainerAction))
	mux.HandleFunc("/api/docker/container/logs", s.authMgr.Middleware(s.handleDockerContainerLogs))
	mux.HandleFunc("/api/ws/docker/logs", s.authMgr.Middleware(s.handleDockerContainerLogsWS))
	mux.HandleFunc("/api/docker/container/inspect", s.authMgr.Middleware(s.handleDockerContainerInspect))
	mux.HandleFunc("/api/docker/resources", s.authMgr.Middleware(s.handleDockerResources))
	mux.HandleFunc("/api/docker/images/prune", s.authMgr.Middleware(s.handleDockerPruneImages))
	mux.HandleFunc("/api/docker/image", s.authMgr.Middleware(s.handleDockerDeleteImage))

	// Ports & Prober
	mux.HandleFunc("/api/ports", s.authMgr.Middleware(s.handlePorts))
	mux.HandleFunc("/api/ports/probe", s.authMgr.Middleware(s.handlePortProbe))

	// Tunnels & Gateways
	mux.HandleFunc("/api/tunnels", s.authMgr.Middleware(s.handleTunnels))
	mux.HandleFunc("/api/tunnels/cloudflared/route", s.authMgr.Middleware(s.handleCloudflaredRoute))
	mux.HandleFunc("/api/tunnels/cloudflared/restart", s.authMgr.Middleware(s.handleCloudflaredRestart))

	// Processes
	mux.HandleFunc("/api/processes", s.authMgr.Middleware(s.handleProcesses))
	mux.HandleFunc("/api/processes/signal", s.authMgr.Middleware(s.handleProcessSignal))

	// Systemd Services
	mux.HandleFunc("/api/services", s.authMgr.Middleware(s.handleServices))
	mux.HandleFunc("/api/services/action", s.authMgr.Middleware(s.handleServiceAction))
	mux.HandleFunc("/api/services/logs", s.authMgr.Middleware(s.handleServiceLogs))

	// Storage & File/Image Explorer
	mux.HandleFunc("/api/storage/roots", s.authMgr.Middleware(s.handleStorageRoots))
	mux.HandleFunc("/api/storage/browse", s.authMgr.Middleware(s.handleStorageBrowse))
	mux.HandleFunc("/api/storage/dirsizes", s.authMgr.Middleware(s.handleStorageDirSizes))
	mux.HandleFunc("/api/storage/preview", s.authMgr.Middleware(s.handleStoragePreview))
	mux.HandleFunc("/api/storage/raw", s.authMgr.Middleware(s.handleStorageRaw))
	mux.HandleFunc("/api/storage/upload", s.authMgr.Middleware(s.handleStorageUpload))
	mux.HandleFunc("/api/storage/upload/preflight", s.authMgr.Middleware(s.handleStorageUploadPreflight))
	mux.HandleFunc("/api/storage/upload/chunk", s.authMgr.Middleware(s.handleStorageUploadChunk))
	mux.HandleFunc("/api/storage/write", s.authMgr.Middleware(s.handleStorageWrite))
	mux.HandleFunc("/api/storage/delete", s.authMgr.Middleware(s.handleStorageDelete))
	mux.HandleFunc("/api/storage/mkdir", s.authMgr.Middleware(s.handleStorageMkdir))
	mux.HandleFunc("/api/storage/rename", s.authMgr.Middleware(s.handleStorageRename))

	// Audit Logs
	mux.HandleFunc("/api/audit", s.authMgr.Middleware(s.handleAudit))

	// Interactive Web Terminal (PTY) & Saved Quick Commands
	mux.HandleFunc("/api/ws/terminal", s.authMgr.Middleware(s.handleTerminalWS))
	mux.HandleFunc("/api/terminal/snippets", s.authMgr.Middleware(s.handleTerminalSnippets))

	// Interactive Screen Stream & Remote Desktop Control
	mux.HandleFunc("/api/ws/screen", s.authMgr.Middleware(s.handleScreenWS))
	mux.HandleFunc("/api/screen/status", s.authMgr.Middleware(s.handleScreenStatus))
	mux.HandleFunc("/api/screen/toggle", s.authMgr.Middleware(s.handleScreenToggle))
	mux.HandleFunc("/api/screen/frame", s.authMgr.Middleware(s.handleScreenFrame))
	mux.HandleFunc("/api/screen/input", s.authMgr.Middleware(s.handleScreenInput))

	// Static SPA fallback
	mux.HandleFunc("/", s.handleSPA)

	return withCORS(mux)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}

	clientIP, isDirectLocal := auth.ClientIP(r)
	if allowed, retryAfter, reason := s.loginLimiter.Check(clientIP, isDirectLocal); !allowed {
		secs := int(math.Ceil(retryAfter.Seconds()))
		if secs < 1 {
			secs = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		msg := fmt.Sprintf("Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau %s.", auth.FormatRetryDuration(retryAfter))
		s.auditLog.Record("auth", "login_blocked", clientIP, "blocked", reason)
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":      msg,
			"retryAfter": secs,
		})
		return
	}

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
		return
	}
	if !s.cfg.CheckCredentials(strings.TrimSpace(req.Username), req.Password) {
		remaining, lockedFor := s.loginLimiter.RecordFailure(clientIP, isDirectLocal)
		// Slow down automated password guessing
		time.Sleep(500 * time.Millisecond)

		if lockedFor > 0 {
			secs := int(math.Ceil(lockedFor.Seconds()))
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			msg := fmt.Sprintf("Sai quá số lần quy định. Đã tạm khóa đăng nhập trong %s.", auth.FormatRetryDuration(lockedFor))
			s.auditLog.Record("auth", "login_locked", fmt.Sprintf("%s (%s)", req.Username, clientIP), "blocked", msg)
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error":      msg,
				"retryAfter": secs,
			})
			return
		}

		msg := fmt.Sprintf("Sai tên đăng nhập hoặc mật khẩu (còn %d lần thử)", remaining)
		s.auditLog.Record("auth", "login", fmt.Sprintf("%s (%s)", req.Username, clientIP), "failed", msg)
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error":             msg,
			"remainingAttempts": remaining,
		})
		return
	}

	s.loginLimiter.RecordSuccess(clientIP)
	token, err := s.authMgr.IssueToken(req.Username, 7*24*time.Hour)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.auditLog.Record("auth", "login", fmt.Sprintf("%s (%s)", req.Username, clientIP), "success", "Đăng nhập thành công")
	writeJSON(w, http.StatusOK, map[string]any{
		"token":    token,
		"username": s.cfg.GetUsername(),
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	snap := s.collector.Latest()
	dStatus := s.dockerCli.Status()
	writeJSON(w, http.StatusOK, map[string]any{
		"username":     s.cfg.GetUsername(),
		"isRoot":       snap.IsRoot,
		"currentUser":  snap.CurrentUser,
		"hostname":     snap.Hostname,
		"dockerStatus": dStatus,
	})
}

func (s *Server) handlePasswordChange(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Username        string `json:"username"`
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if !s.cfg.CheckCredentials(s.cfg.GetUsername(), req.CurrentPassword) {
		writeErr(w, http.StatusForbidden, "Mật khẩu hiện tại không đúng")
		return
	}
	if len(req.NewPassword) < 4 {
		writeErr(w, http.StatusBadRequest, "Mật khẩu mới phải có ít nhất 4 ký tự")
		return
	}
	if err := s.cfg.UpdatePassword(strings.TrimSpace(req.Username), req.NewPassword); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.auditLog.Record("auth", "change_password", s.cfg.GetUsername(), "success", "Cập nhật thông tin đăng nhập")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "username": s.cfg.GetUsername()})
}

func (s *Server) buildPortHints() (map[int]ports.PortHint, map[int]string, []apps.AppProject, docker.AccessStatus) {
	domByPort := tunnels.PortDomainMap(s.cfg.CloudflaredCfg)
	containers, dStatus := s.dockerCli.ListContainers(false)
	appList := s.appsMgr.Discover(domByPort, containers)

	hints := make(map[int]ports.PortHint)
	appByPort := make(map[int]string)

	for p, dom := range domByPort {
		hints[p] = ports.PortHint{PublicDomain: dom}
	}
	for _, app := range appList {
		for _, ps := range app.Ports {
			appByPort[ps.Port] = app.Name
			h := hints[ps.Port]
			h.AppName = app.Name
			if h.PublicDomain == "" {
				h.PublicDomain = ps.Domain
			}
			hints[ps.Port] = h
		}
	}
	return hints, appByPort, appList, dStatus
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	snap := s.collector.Latest()
	hist := s.collector.History()
	hints, appByPort, appList, dStatus := s.buildPortHints()
	_, portSum := ports.Scan(hints)
	tunOv := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)

	runningApps := 0
	for _, a := range appList {
		if a.Status == "running" || a.Status == "partial" {
			runningApps++
		}
	}
	healthyTunnels := 0
	for _, t := range tunOv.Cloudflared {
		if t.Healthy {
			healthyTunnels++
		}
	}
	topProcs := s.procMgr.List("", "cpu", 8)

	writeJSON(w, http.StatusOK, map[string]any{
		"snapshot":           snap,
		"history":            hist,
		"dockerStatus":       dStatus,
		"portSummary":        portSum,
		"apps":               appList,
		"appsTotal":          len(appList),
		"appsRunning":        runningApps,
		"tunnelsTotal":       len(tunOv.Cloudflared),
		"tunnelsHealthy":     healthyTunnels,
		"agents":             tunOv.Agents,
		"topProcesses":       topProcs,
	})
}

func (s *Server) handleMetricsWS(w http.ResponseWriter, r *http.Request) {
	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	// Send initial payload with history
	_ = conn.WriteJSON(map[string]any{
		"type":     "init",
		"snapshot": s.collector.Latest(),
		"history":  s.collector.History(),
	})

	ch := s.collector.Subscribe()
	defer s.collector.Unsubscribe(ch)

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-done:
			return
		case snap, ok := <-ch:
			if !ok {
				return
			}
			_ = conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
			if err := conn.WriteJSON(map[string]any{
				"type":     "tick",
				"snapshot": snap,
			}); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleAppsList(w http.ResponseWriter, r *http.Request) {
	domByPort := tunnels.PortDomainMap(s.cfg.CloudflaredCfg)
	containers, dStatus := s.dockerCli.ListContainers(false)
	appList := s.appsMgr.Discover(domByPort, containers)
	writeJSON(w, http.StatusOK, map[string]any{
		"apps":         appList,
		"dockerStatus": dStatus,
	})
}

func (s *Server) handleAppFile(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	file := r.URL.Query().Get("file")
	mask := r.URL.Query().Get("mask") != "false"
	content, err := s.appsMgr.ReadProjectFile(id, file, mask)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":      id,
		"file":    file,
		"masked":  mask,
		"content": content,
	})
}

func (s *Server) handleAppAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		ID          string `json:"id"`
		ComposeFile string `json:"composeFile"`
		Action      string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	out, err := s.appsMgr.RunComposeAction(req.ID, req.ComposeFile, req.Action)
	if err != nil {
		s.auditLog.Record("compose", req.Action, req.ID, "failed", err.Error())
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":  err.Error(),
			"output": out,
		})
		return
	}
	if req.Action != "logs" && req.Action != "ps" {
		s.auditLog.Record("compose", req.Action, req.ID, "success", "Thực thi docker compose "+req.Action)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func (s *Server) handleDockerContainers(w http.ResponseWriter, r *http.Request) {
	withStats := r.URL.Query().Get("stats") == "true"
	list, status := s.dockerCli.ListContainers(withStats)
	writeJSON(w, http.StatusOK, map[string]any{
		"containers": list,
		"status":     status,
	})
}

func (s *Server) handleDockerContainerAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		ID     string `json:"id"`
		Action string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if err := s.dockerCli.ContainerAction(req.ID, req.Action); err != nil {
		s.auditLog.Record("docker", req.Action, req.ID, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("docker", req.Action, req.ID, "success", "Container "+req.Action)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDockerContainerLogs(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	tail, _ := strconv.Atoi(r.URL.Query().Get("tail"))
	logs, err := s.dockerCli.ContainerLogs(id, tail)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}

func (s *Server) handleDockerContainerLogsWS(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "Thiếu container id")
		return
	}
	tail, _ := strconv.Atoi(r.URL.Query().Get("tail"))
	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	// Detect client disconnect promptly so Docker follow stream stops immediately
	go func() {
		defer cancel()
		for {
			if _, _, rerr := conn.ReadMessage(); rerr != nil {
				return
			}
		}
	}()

	err = s.dockerCli.StreamContainerLogs(ctx, id, tail, func(chunk string) error {
		_ = conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
		return conn.WriteJSON(map[string]any{
			"type": "log",
			"data": chunk,
		})
	})
	if err != nil && ctx.Err() == nil {
		_ = conn.WriteJSON(map[string]any{
			"type":  "error",
			"error": err.Error(),
		})
	}
}

func (s *Server) handleDockerContainerInspect(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	data, err := s.dockerCli.InspectContainer(id)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"inspect": data})
}

func (s *Server) handleDockerResources(w http.ResponseWriter, r *http.Request) {
	st := s.dockerCli.Status()
	if !st.Available {
		writeJSON(w, http.StatusOK, map[string]any{"status": st})
		return
	}
	imgs, _ := s.dockerCli.ListImages()
	vols, _ := s.dockerCli.ListVolumes()
	nets, _ := s.dockerCli.ListNetworks()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":   st,
		"images":   imgs,
		"volumes":  vols,
		"networks": nets,
	})
}

func (s *Server) handleDockerPruneImages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	reclaimed, err := s.dockerCli.PruneUnusedImages()
	if err != nil {
		s.auditLog.Record("docker", "prune_images", "dangling", "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("docker", "prune_images", "dangling", "success", "Reclaimed bytes: "+strconv.FormatUint(reclaimed, 10))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "spaceReclaimed": reclaimed})
}

func (s *Server) handleDockerDeleteImage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	id := r.URL.Query().Get("id")
	if err := s.dockerCli.RemoveImage(id); err != nil {
		s.auditLog.Record("docker", "remove_image", id, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("docker", "remove_image", id, "success", "Đã xóa Docker image")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handlePorts(w http.ResponseWriter, r *http.Request) {
	hints, _, _, _ := s.buildPortHints()
	list, sum := ports.Scan(hints)
	writeJSON(w, http.StatusOK, map[string]any{
		"ports":   list,
		"summary": sum,
	})
}

func (s *Server) handlePortProbe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Target string `json:"target"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	res := ports.ProbeTarget(req.Target)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleTunnels(w http.ResponseWriter, r *http.Request) {
	_, appByPort, _, _ := s.buildPortHints()
	ov := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)
	writeJSON(w, http.StatusOK, ov)
}

func (s *Server) handleCloudflaredRoute(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		var req struct {
			Hostname string `json:"hostname"`
			Port     int    `json:"port"`
			Protocol string `json:"protocol"`
			Host     string `json:"host"`
			Restart  bool   `json:"restart"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
			return
		}
		svcURL, err := tunnels.UpsertCloudflaredRoute(s.cfg.CloudflaredCfg, s.cfg.DataDir, req.Hostname, req.Protocol, req.Port, req.Host)
		if err != nil {
			s.auditLog.Record("cloudflared", "upsert_route", req.Hostname, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.Record("cloudflared", "upsert_route", req.Hostname, "success", "→ "+svcURL)

		var restarted, needsSudo bool
		var restartMsg string
		if req.Restart {
			restarted, needsSudo, restartMsg = tunnels.RestartCloudflared()
			status := "success"
			if !restarted {
				status = "failed"
			}
			s.auditLog.Record("cloudflared", "restart", "cloudflared.service", status, restartMsg)
		}

		_, appByPort, _, _ := s.buildPortHints()
		ov := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"service":        svcURL,
			"restarted":      restarted,
			"needsSudo":      needsSudo,
			"restartMessage": restartMsg,
			"overview":       ov,
		})

	case http.MethodDelete:
		hostname := r.URL.Query().Get("hostname")
		wantRestart := r.URL.Query().Get("restart") == "true"
		if err := tunnels.DeleteCloudflaredRoute(s.cfg.CloudflaredCfg, s.cfg.DataDir, hostname); err != nil {
			s.auditLog.Record("cloudflared", "delete_route", hostname, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.Record("cloudflared", "delete_route", hostname, "success", "Đã xóa domain khỏi config.yml")

		var restarted, needsSudo bool
		var restartMsg string
		if wantRestart {
			restarted, needsSudo, restartMsg = tunnels.RestartCloudflared()
		}

		_, appByPort, _, _ := s.buildPortHints()
		ov := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"restarted":      restarted,
			"needsSudo":      needsSudo,
			"restartMessage": restartMsg,
			"overview":       ov,
		})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleCloudflaredRestart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	restarted, needsSudo, msg := tunnels.RestartCloudflared()
	status := "success"
	if !restarted {
		status = "failed"
	}
	s.auditLog.Record("cloudflared", "restart", "cloudflared.service", status, msg)
	writeJSON(w, http.StatusOK, map[string]any{
		"restarted": restarted,
		"needsSudo": needsSudo,
		"message":   msg,
		"command":   "sudo systemctl restart cloudflared",
	})
}

func (s *Server) handleProcesses(w http.ResponseWriter, r *http.Request) {
	search := r.URL.Query().Get("search")
	sortBy := r.URL.Query().Get("sort")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 150
	}
	list := s.procMgr.List(search, sortBy, limit)
	writeJSON(w, http.StatusOK, map[string]any{"processes": list})
}

func (s *Server) handleProcessSignal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		PID    int    `json:"pid"`
		Signal string `json:"signal"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if err := s.procMgr.SendSignal(req.PID, req.Signal); err != nil {
		s.auditLog.Record("process", req.Signal, strconv.Itoa(req.PID), "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("process", req.Signal, strconv.Itoa(req.PID), "success", "Gửi tín hiệu "+req.Signal+" tới PID "+strconv.Itoa(req.PID))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleServices(w http.ResponseWriter, r *http.Request) {
	search := r.URL.Query().Get("search")
	onlyFeatured := r.URL.Query().Get("featured") == "true"
	list, err := services.List(search, onlyFeatured)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"services": list,
		"isRoot":   os.Geteuid() == 0,
	})
}

func (s *Server) handleServiceAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Unit   string `json:"unit"`
		Action string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if err := services.Control(req.Unit, req.Action); err != nil {
		s.auditLog.Record("systemd", req.Action, req.Unit, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("systemd", req.Action, req.Unit, "success", "systemctl "+req.Action+" "+req.Unit)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleServiceLogs(w http.ResponseWriter, r *http.Request) {
	unit := r.URL.Query().Get("unit")
	lines, _ := strconv.Atoi(r.URL.Query().Get("lines"))
	logs, err := services.Logs(unit, lines)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}

func (s *Server) handleStorageRoots(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"roots": s.storageEx.RootSummaries()})
}

func (s *Server) handleStorageBrowse(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	res, err := s.storageEx.Browse(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleStorageDirSizes(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	sizes, err := s.storageEx.DirSizes(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sizes": sizes})
}

func (s *Server) handleStoragePreview(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	res, err := s.storageEx.ReadTextPreview(p, storage.MaxPreviewBytes)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleStorageRaw(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	s.storageEx.ServeImageOrDownload(w, r, p)
}

func (s *Server) handleStorageUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	destDir := strings.TrimSpace(r.URL.Query().Get("dir"))
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "Định dạng multipart không hợp lệ: "+err.Error())
		return
	}

	var uploaded []storage.UploadFileResult
	var errs []string
	var totalBytes int64
	overwrittenCount := 0
	pendingRelPath := ""

	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, "Lỗi đọc dữ liệu tải lên: "+err.Error())
			return
		}

		formName := part.FormName()
		switch formName {
		case "dir":
			raw, _ := io.ReadAll(io.LimitReader(part, 4096))
			if v := strings.TrimSpace(string(raw)); v != "" {
				destDir = v
			}
			_ = part.Close()
		case "path":
			raw, _ := io.ReadAll(io.LimitReader(part, 4096))
			pendingRelPath = strings.TrimSpace(string(raw))
			_ = part.Close()
		case "file", "files":
			relPath := pendingRelPath
			pendingRelPath = ""
			if relPath == "" {
				relPath = part.FileName()
			}
			if destDir == "" {
				_ = part.Close()
				writeErr(w, http.StatusBadRequest, "Thiếu thư mục đích (dir)")
				return
			}
			res, saveErr := s.storageEx.SaveUploadStream(destDir, relPath, part)
			_ = part.Close()
			if saveErr != nil {
				errs = append(errs, fmt.Sprintf("%s: %v", relPath, saveErr))
				continue
			}
			uploaded = append(uploaded, res)
			totalBytes += res.Size
			if res.Overwritten {
				overwrittenCount++
			}
		default:
			_ = part.Close()
		}
	}

	if len(uploaded) == 0 && len(errs) > 0 {
		s.auditLog.Record("storage", "upload", destDir, "failed", strings.Join(errs, "; "))
		writeErr(w, http.StatusBadRequest, strings.Join(errs, "; "))
		return
	}

	detail := fmt.Sprintf("Tải lên %d tệp (ghi đè %d)", len(uploaded), overwrittenCount)
	s.auditLog.Record("storage", "upload", destDir, "success", detail)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"uploaded":    len(uploaded),
		"overwritten": overwrittenCount,
		"totalBytes":  totalBytes,
		"files":       uploaded,
		"errors":      errs,
	})
}

func (s *Server) handleStorageUploadPreflight(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Dir            string                     `json:"dir"`
		ForceOverwrite bool                       `json:"forceOverwrite"`
		Items          []storage.PreflightItemReq `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	results, err := s.storageEx.PreflightUpload(req.Dir, req.Items, req.ForceOverwrite)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "results": results})
}

func (s *Server) handleStorageUploadChunk(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	action := r.URL.Query().Get("action")
	switch action {
	case "init":
		var req struct {
			Dir            string `json:"dir"`
			RelPath        string `json:"relPath"`
			TotalSize      int64  `json:"totalSize"`
			QuickHash      string `json:"quickHash"`
			ForceOverwrite bool   `json:"forceOverwrite"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Invalid JSON")
			return
		}
		id, resumeOffset, skipped, err := s.storageEx.InitChunkUpload(req.Dir, req.RelPath, req.TotalSize, req.QuickHash, req.ForceOverwrite)
		if err != nil {
			s.auditLog.Record("storage", "upload_init", req.Dir+"/"+req.RelPath, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"uploadId":     id,
			"resumeOffset": resumeOffset,
			"skipped":      skipped,
		})

	case "append":
		id := r.URL.Query().Get("id")
		offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
		if err != nil || id == "" {
			writeErr(w, http.StatusBadRequest, "Thiếu id hoặc offset")
			return
		}
		written, err := s.storageEx.AppendChunkUpload(id, offset, r.Body)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "written": written})

	case "complete":
		id := r.URL.Query().Get("id")
		if id == "" {
			writeErr(w, http.StatusBadRequest, "Thiếu uploadId")
			return
		}
		res, err := s.storageEx.CompleteChunkUpload(id)
		if err != nil {
			s.auditLog.Record("storage", "upload_chunk", id, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.Record("storage", "upload_chunk", res.Path, "success", fmt.Sprintf("Tải lên tệp (%d bytes)", res.Size))
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "file": res})

	case "abort":
		id := r.URL.Query().Get("id")
		deletePart := r.URL.Query().Get("keep") != "1"
		if id != "" {
			s.storageEx.AbortChunkUpload(id, deletePart)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		writeErr(w, http.StatusBadRequest, "Action không hợp lệ")
	}
}

func (s *Server) handleStorageWrite(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodPut {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, storage.MaxEditWriteSize+64*1024)
	var req struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ hoặc vượt quá giới hạn dung lượng")
		return
	}
	entry, err := s.storageEx.WriteTextFile(req.Path, req.Content)
	if err != nil {
		s.auditLog.Record("storage", "write_file", req.Path, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("storage", "write_file", entry.Path, "success", fmt.Sprintf("Lưu tệp (%d bytes)", entry.Size))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entry": entry})
}

func (s *Server) handleStorageDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var paths []string
	if r.Method == http.MethodDelete {
		if p := strings.TrimSpace(r.URL.Query().Get("path")); p != "" {
			paths = append(paths, p)
		}
	} else {
		var req struct {
			Path  string   `json:"path"`
			Paths []string `json:"paths"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Invalid JSON")
			return
		}
		if req.Path != "" {
			paths = append(paths, req.Path)
		}
		paths = append(paths, req.Paths...)
	}
	if len(paths) == 0 {
		writeErr(w, http.StatusBadRequest, "Chưa chọn tệp hoặc thư mục cần xóa")
		return
	}

	deleted := 0
	var errs []string
	for _, p := range paths {
		if err := s.storageEx.DeletePath(p); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, err))
			s.auditLog.Record("storage", "delete", p, "failed", err.Error())
			continue
		}
		deleted++
		s.auditLog.Record("storage", "delete", p, "success", "Đã xóa tệp/thư mục")
	}

	if deleted == 0 && len(errs) > 0 {
		writeErr(w, http.StatusBadRequest, strings.Join(errs, "; "))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"deleted": deleted,
		"errors":  errs,
	})
}

func (s *Server) handleStorageMkdir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Dir  string `json:"dir"`
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	entry, err := s.storageEx.CreateDir(req.Dir, req.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("storage", "mkdir", entry.Path, "success", "Tạo thư mục mới")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entry": entry})
}

func (s *Server) handleStorageRename(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Path    string `json:"path"`
		NewName string `json:"newName"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	entry, err := s.storageEx.RenamePath(req.Path, req.NewName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.Record("storage", "rename", req.Path, "success", "→ "+entry.Name)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entry": entry})
}

func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"entries": s.auditLog.List()})
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	s.auditLog.Record("terminal", "open_pty", r.URL.Query().Get("cwd"), "success", "Mở phiên Web Terminal")
	terminal.ServeWS(w, r, s.cfg.SrcRoot)
}

func (s *Server) handleScreenWS(w http.ResponseWriter, r *http.Request) {
	clientIP, _ := auth.ClientIP(r)
	s.auditLog.Record("screen", "open_stream", clientIP, "success", "Mở phiên Stream Màn Hình trực tiếp")
	s.screenMgr.ServeWS(w, r)
}

func (s *Server) handleScreenStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.screenMgr.Status())
}

func (s *Server) handleScreenToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if err := s.cfg.SetScreenStreamEnabled(req.Enabled); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.screenMgr.SetEnabled(req.Enabled)
	act := "disable_stream"
	detail := "Đã tắt Stream Màn Hình (lưu trạng thái OFF - 0% CPU)"
	if req.Enabled {
		act = "enable_stream"
		detail = "Đã bật Stream Màn Hình (lưu trạng thái ON)"
	}
	clientIP, _ := auth.ClientIP(r)
	s.auditLog.Record("screen", act, clientIP, "success", detail)
	writeJSON(w, http.StatusOK, s.screenMgr.Status())
}

func (s *Server) handleScreenFrame(w http.ResponseWriter, r *http.Request) {
	frame, meta, err := s.screenMgr.GetSnapshotFrame(3 * time.Second)
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	if meta != nil {
		w.Header().Set("X-Screen-Backend", meta.Backend)
		w.Header().Set("X-Screen-Monitor", meta.ActiveMonitor)
		w.Header().Set("X-Logical-Width", strconv.Itoa(meta.LogicalWidth))
		w.Header().Set("X-Logical-Height", strconv.Itoa(meta.LogicalHeight))
		w.Header().Set("X-Stream-Width", strconv.Itoa(meta.StreamWidth))
		w.Header().Set("X-Stream-Height", strconv.Itoa(meta.StreamHeight))
	}
	if r.URL.Query().Get("download") == "1" {
		ts := time.Now().Format("20060102-150405")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="nexusops-screen-%s.jpg"`, ts))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(frame)
}

func (s *Server) handleScreenInput(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 16*1024))
	if err != nil || len(raw) == 0 {
		writeErr(w, http.StatusBadRequest, "Dữ liệu điều khiển không hợp lệ")
		return
	}
	if err := s.screenMgr.SendCommand(raw); err != nil {
		writeErr(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTerminalSnippets(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{"snippets": s.snippets.List()})

	case http.MethodPost:
		var item terminal.Snippet
		if err := json.NewDecoder(r.Body).Decode(&item); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu lệnh nhanh không hợp lệ")
			return
		}
		saved, err := s.snippets.Upsert(item)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.Record("terminal", "save_snippet", saved.Label, "success", saved.Command)
		writeJSON(w, http.StatusOK, map[string]any{
			"snippet":  saved,
			"snippets": s.snippets.List(),
		})

	case http.MethodPut:
		var req struct {
			Action    string `json:"action"` // "move" or "reset"
			ID        string `json:"id"`
			Direction string `json:"direction"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Invalid JSON")
			return
		}
		if req.Action == "reset" {
			list := s.snippets.ResetDefaults()
			s.auditLog.Record("terminal", "reset_snippets", "defaults", "success", "Khôi phục danh sách lệnh nhanh mặc định")
			writeJSON(w, http.StatusOK, map[string]any{"snippets": list})
			return
		}
		list := s.snippets.Move(req.ID, req.Direction)
		writeJSON(w, http.StatusOK, map[string]any{"snippets": list})

	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		if err := s.snippets.Delete(id); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.Record("terminal", "delete_snippet", id, "success", "Đã xóa lệnh nhanh")
		writeJSON(w, http.StatusOK, map[string]any{"snippets": s.snippets.List()})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if s.webFS == nil {
		http.Error(w, "Frontend build not embedded", http.StatusNotFound)
		return
	}
	cleanPath := strings.TrimPrefix(r.URL.Path, "/")
	if cleanPath == "" || cleanPath == "index.html" {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		r.URL.Path = "/"
		http.FileServer(http.FS(s.webFS)).ServeHTTP(w, r)
		return
	}
	if f, err := s.webFS.Open(cleanPath); err == nil {
		_ = f.Close()
		http.FileServer(http.FS(s.webFS)).ServeHTTP(w, r)
		return
	}
	// Fallback to index.html for client-side routing
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	r.URL.Path = "/"
	http.FileServer(http.FS(s.webFS)).ServeHTTP(w, r)
}
