package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"server-dashboard/internal/apps"
	"server-dashboard/internal/audit"
	"server-dashboard/internal/auth"
	"server-dashboard/internal/config"
	"server-dashboard/internal/docker"
	"server-dashboard/internal/machines"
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
	machines     machines.Store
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
		storageEx:    storage.NewExplorer(cfg.AllowedRoots, cfg.BlockedPaths...),
		snippets:     terminal.NewSnippetStore(cfg.DataDir),
		screenMgr:    screen.NewManager(),
		webFS:        webFS,
	}
}

var wsUpgrader = websocket.Upgrader{
	CheckOrigin: auth.CheckSameOrigin,
}

func (s *Server) handleMachines(w http.ResponseWriter, r *http.Request) {
	user, ok := s.cfg.GetUserView(s.actorName(r))
	if !ok || user.Role != "admin" || (r.Header.Get("Origin") != "" && !auth.CheckSameOrigin(r)) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeErr(w, http.StatusForbidden, "Chỉ quản trị viên được quản lý máy.")
		return
	}
	s.machines.Configure(w, r)
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/center", s.authMgr.Middleware(s.handleMachines))

	// Auth & Account endpoints
	mux.HandleFunc("/api/auth/login", s.handleLogin)
	mux.HandleFunc("/api/auth/local-desktop", s.handleLocalDesktopLogin)
	mux.HandleFunc("/api/auth/logout", s.handleLogout)
	mux.HandleFunc("/api/auth/logout-all", s.authMgr.Middleware(s.handleLogoutAll))
	mux.HandleFunc("/api/auth/sessions", s.authMgr.Middleware(s.handleAuthSessions))
	mux.HandleFunc("/api/auth/me", s.authMgr.Middleware(s.handleMe))
	mux.HandleFunc("/api/auth/password", s.authMgr.Middleware(s.handlePasswordChange))

	// Multi-User Management & RBAC Permissions
	mux.HandleFunc("/api/users", s.authMgr.RequirePerm(config.PermUsersManage, s.handleUsers))
	mux.HandleFunc("/api/users/presets", s.authMgr.RequirePerm(config.PermUsersManage, s.handleUserPresets))
	mux.HandleFunc("/api/users/scope-options", s.authMgr.RequirePerm(config.PermUsersManage, s.handleUserScopeOptions))

	// System & Live WebSocket
	mux.HandleFunc("/api/system/overview", s.authMgr.RequirePerm(config.PermOverviewView, s.handleOverview))
	mux.HandleFunc("/api/system/hardware", s.authMgr.RequirePerm(config.PermOverviewView, s.handleSystemHardware))
	mux.HandleFunc("/api/ws/metrics", s.authMgr.Middleware(s.handleMetricsWS))

	// Applications & Compose ecosystem
	mux.HandleFunc("/api/apps", s.authMgr.RequirePerm(config.PermAppsView, s.handleAppsList))
	mux.HandleFunc("/api/apps/file", s.authMgr.RequirePerm(config.PermAppsView, s.handleAppFile))
	mux.HandleFunc("/api/apps/action", s.authMgr.RequirePerm(config.PermAppsControl, s.handleAppAction))

	// Docker Engine
	mux.HandleFunc("/api/docker/containers", s.authMgr.RequirePerm(config.PermDockerView, s.handleDockerContainers))
	mux.HandleFunc("/api/docker/container/action", s.authMgr.RequirePerm(config.PermDockerControl, s.handleDockerContainerAction))
	mux.HandleFunc("/api/docker/rebuild/status", s.authMgr.RequirePerm(config.PermDockerControl, s.handleDockerRebuildStatus))
	mux.HandleFunc("/api/docker/container/logs", s.authMgr.RequirePerm(config.PermDockerView, s.handleDockerContainerLogs))
	mux.HandleFunc("/api/ws/docker/logs", s.authMgr.RequirePerm(config.PermDockerView, s.handleDockerContainerLogsWS))
	mux.HandleFunc("/api/docker/container/inspect", s.authMgr.RequirePerm(config.PermDockerView, s.handleDockerContainerInspect))
	mux.HandleFunc("/api/docker/resources", s.authMgr.RequirePerm(config.PermDockerView, s.handleDockerResources))
	mux.HandleFunc("/api/docker/images/prune", s.authMgr.RequirePerm(config.PermDockerControl, s.handleDockerPruneImages))
	mux.HandleFunc("/api/docker/image", s.authMgr.RequirePerm(config.PermDockerControl, s.handleDockerDeleteImage))

	// Ports & Prober
	mux.HandleFunc("/api/ports", s.authMgr.RequirePerm(config.PermPortsView, s.handlePorts))
	mux.HandleFunc("/api/ports/probe", s.authMgr.RequirePerm(config.PermPortsView, s.handlePortProbe))

	// Tunnels & Gateways
	mux.HandleFunc("/api/tunnels", s.authMgr.RequirePerm(config.PermTunnelsView, s.handleTunnels))
	mux.HandleFunc("/api/tunnels/cloudflared/route", s.authMgr.RequirePerm(config.PermTunnelsControl, s.handleCloudflaredRoute))
	mux.HandleFunc("/api/tunnels/cloudflared/restart", s.authMgr.RequirePerm(config.PermTunnelsControl, s.handleCloudflaredRestart))

	// Processes
	mux.HandleFunc("/api/processes", s.authMgr.RequirePerm(config.PermProcessesView, s.handleProcesses))
	mux.HandleFunc("/api/processes/signal", s.authMgr.RequirePerm(config.PermProcessesControl, s.handleProcessSignal))

	// Systemd Services
	mux.HandleFunc("/api/services", s.authMgr.RequirePerm(config.PermProcessesView, s.handleServices))
	mux.HandleFunc("/api/services/action", s.authMgr.RequirePerm(config.PermProcessesControl, s.handleServiceAction))
	mux.HandleFunc("/api/services/logs", s.authMgr.RequirePerm(config.PermProcessesView, s.handleServiceLogs))
	mux.HandleFunc("/api/services/user/create", s.authMgr.RequirePerm(config.PermProcessesControl, s.handleCreateUserService))

	// Storage & File/Image Explorer
	mux.HandleFunc("/api/storage/roots", s.authMgr.RequirePerm(config.PermStorageView, s.handleStorageRoots))
	mux.HandleFunc("/api/storage/browse", s.authMgr.RequirePerm(config.PermStorageView, s.handleStorageBrowse))
	mux.HandleFunc("/api/storage/dirsizes", s.authMgr.RequirePerm(config.PermStorageView, s.handleStorageDirSizes))
	mux.HandleFunc("/api/storage/preview", s.authMgr.RequirePerm(config.PermStorageView, s.handleStoragePreview))
	mux.HandleFunc("/api/storage/raw", s.authMgr.RequirePerm(config.PermStorageView, s.handleStorageRaw))
	mux.HandleFunc("/api/storage/upload", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageUpload))
	mux.HandleFunc("/api/storage/upload/preflight", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageUploadPreflight))
	mux.HandleFunc("/api/storage/upload/chunk", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageUploadChunk))
	mux.HandleFunc("/api/storage/write", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageWrite))
	mux.HandleFunc("/api/storage/delete", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageDelete))
	mux.HandleFunc("/api/storage/mkdir", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageMkdir))
	mux.HandleFunc("/api/storage/rename", s.authMgr.RequirePerm(config.PermStorageWrite, s.handleStorageRename))

	// Audit Logs
	mux.HandleFunc("/api/audit", s.authMgr.RequirePerm(config.PermAuditView, s.handleAudit))

	// Interactive Web Terminal (PTY) & Saved Quick Commands
	mux.HandleFunc("/api/ws/terminal", s.authMgr.RequirePerm(config.PermTerminalAccess, s.handleTerminalWS))
	mux.HandleFunc("/api/terminal/snippets", s.authMgr.RequirePerm(config.PermTerminalAccess, s.handleTerminalSnippets))
	mux.HandleFunc("/api/terminal/setup-commands", s.authMgr.RequirePerm(config.PermTerminalAccess, s.handleTerminalSetupCommands))

	// Interactive Screen Stream & Remote Desktop Control
	mux.HandleFunc("/api/ws/screen", s.authMgr.RequirePerm(config.PermScreenView, s.handleScreenWS))
	mux.HandleFunc("/api/screen/status", s.authMgr.Middleware(s.handleScreenStatus))
	mux.HandleFunc("/api/screen/frame", s.authMgr.RequirePerm(config.PermScreenView, s.handleScreenFrame))
	mux.HandleFunc("/api/screen/input", s.authMgr.RequirePerm(config.PermScreenControl, s.handleScreenInput))

	// Static SPA fallback
	mux.HandleFunc("/", s.handleSPA)

	handler := withSecurityHeaders(mux)
	s.machines.Start(s.cfg.DataDir, handler, func() machines.Summary {
		snap := s.collector.Latest()
		return machines.Summary{Hostname: snap.Hostname, Platform: snap.Platform, CPU: snap.CPUPercent, RAM: snap.MemPercent}
	})
	return handler
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if !strings.HasPrefix(r.URL.Path, "/api/storage/raw") {
			w.Header().Set(
				"Content-Security-Policy",
				"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
			)
		}
		if auth.IsSecureRequest(r) {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusMethodNotAllowed)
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

func (s *Server) actorName(r *http.Request) string {
	if claims, err := s.authMgr.ExtractRequestClaims(r); err == nil && claims != nil && claims.Username != "" {
		return claims.Username
	}
	return "anonymous"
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
		s.auditLog.RecordActor(s.actorName(r), "auth", "login_blocked", clientIP, "blocked", reason)
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":      msg,
			"retryAfter": secs,
		})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 8*1024)
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
		return
	}
	userView, ok := s.cfg.AuthenticateUser(strings.TrimSpace(req.Username), req.Password)
	if !ok || userView == nil {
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
			s.auditLog.RecordActor(strings.TrimSpace(req.Username), "auth", "login_locked", fmt.Sprintf("%s (%s)", req.Username, clientIP), "blocked", msg)
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error":      msg,
				"retryAfter": secs,
			})
			return
		}

		msg := fmt.Sprintf("Sai tên đăng nhập hoặc mật khẩu (còn %d lần thử)", remaining)
		s.auditLog.RecordActor(strings.TrimSpace(req.Username), "auth", "login", fmt.Sprintf("%s (%s)", req.Username, clientIP), "failed", msg)
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error":             msg,
			"remainingAttempts": remaining,
		})
		return
	}

	s.loginLimiter.RecordSuccess(clientIP)
	const sessionTTL = 24 * time.Hour
	token, claims, err := s.authMgr.IssueTokenWithClaims(userView.Username, sessionTTL)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	auth.EnsureDeviceCookie(w, r)
	s.authMgr.RegisterSession(r, claims, clientIP, false)
	auth.SetSessionCookie(w, r, token, sessionTTL)
	s.auditLog.RecordActor(userView.Username, "auth", "login", fmt.Sprintf("%s (%s)", userView.Username, clientIP), "success", "Đăng nhập thành công")
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"token":             token,
		"username":          userView.Username,
		"displayName":       userView.DisplayName,
		"role":              userView.Role,
		"permissions":       userView.Permissions,
		"isDefaultPassword": userView.Role == "admin" && s.cfg.IsDefaultPassword(),
	})
}

// handleLocalDesktopLogin allows the local Native GTK Desktop app to authenticate
// ONLY from direct loopback (no proxy/Cloudflare headers) using data/.local-desktop-key.
func (s *Server) handleLocalDesktopLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	clientIP, isDirectLocal := auth.ClientIP(r)
	if !isDirectLocal {
		s.auditLog.RecordActor(s.actorName(r), "auth", "local_desktop_blocked", clientIP, "blocked", "Từ chối local-desktop từ IP ngoài")
		writeErr(w, http.StatusForbidden, "Chỉ cho phép kết nối trực tiếp từ máy chủ nội bộ")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4*1024)
	var req struct {
		Key string `json:"key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !s.cfg.CheckDesktopKey(req.Key) {
		writeErr(w, http.StatusUnauthorized, "Khóa Desktop nội bộ không hợp lệ")
		return
	}
	token, claims, err := s.authMgr.IssueTokenWithClaims(s.cfg.GetUsername(), 24*time.Hour)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.authMgr.RegisterSession(r, claims, clientIP, true)
	writeJSON(w, http.StatusOK, map[string]any{
		"token":    token,
		"username": s.cfg.GetUsername(),
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	actor := s.actorName(r)
	if tok := s.authMgr.ExtractRawToken(r); tok != "" {
		s.authMgr.RevokeToken(tok)
	}
	auth.ClearSessionCookie(w, r)
	clientIP, _ := auth.ClientIP(r)
	s.auditLog.RecordActor(actor, "auth", "logout", clientIP, "success", "Đăng xuất và thu hồi phiên hiện tại")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	actor := s.actorName(r)
	clientIP, _ := auth.ClientIP(r)

	if s.cfg.HasPermission(actor, config.PermUsersManage) {
		if err := s.cfg.RevokeAllTokens(); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.authMgr.ClearAllSessions()
		s.auditLog.RecordActor(actor, "auth", "logout_all", clientIP, "success", "Xoay khóa ký & đăng xuất toàn bộ thiết bị")
	} else {
		s.authMgr.RevokeSessionsForUser(actor)
		s.auditLog.RecordActor(actor, "auth", "logout_all", clientIP, "success", "Đăng xuất toàn bộ thiết bị của tài khoản "+actor)
	}
	auth.ClearSessionCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAuthSessions(w http.ResponseWriter, r *http.Request) {
	claims, err := s.authMgr.ExtractRequestClaims(r)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}
	canManageAll := s.cfg.HasPermission(claims.Username, config.PermUsersManage)
	filterUser := claims.Username
	if canManageAll {
		filterUser = "" // Admins see all active devices across all accounts
	}

	switch r.Method {
	case http.MethodGet:
		list := s.authMgr.ListSessions(claims.JTI, filterUser)
		writeJSON(w, http.StatusOK, map[string]any{
			"sessions":         list,
			"currentSessionId": claims.JTI,
		})
	case http.MethodDelete:
		targetID := strings.TrimSpace(r.URL.Query().Get("id"))
		if targetID == "" {
			writeErr(w, http.StatusBadRequest, "Thiếu id phiên cần thu hồi")
			return
		}
		owner := s.authMgr.GetSessionOwner(targetID)
		if !canManageAll && owner != "" && !strings.EqualFold(owner, claims.Username) {
			writeErr(w, http.StatusForbidden, "Không thể thu hồi phiên của tài khoản khác")
			return
		}
		s.authMgr.RevokeSessionByID(targetID)
		if targetID == claims.JTI {
			auth.ClearSessionCookie(w, r)
		}
		clientIP, _ := auth.ClientIP(r)
		s.auditLog.RecordActor(claims.Username, "auth", "revoke_session", targetID, "success", "Thu hồi phiên đăng nhập từ "+clientIP)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"revokedSelf": targetID == claims.JTI,
			"sessions":    s.authMgr.ListSessions(claims.JTI, filterUser),
		})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	claims, _ := s.authMgr.ExtractRequestClaims(r)
	uname := s.cfg.GetUsername()
	if claims != nil && claims.Username != "" {
		uname = claims.Username
	}
	uv, _ := s.cfg.GetUserView(uname)
	snap := s.collector.Latest()
	dStatus := s.dockerCli.Status()
	displayAvail, displayReason := screen.CheckDisplayAvailability()
	writeJSON(w, http.StatusOK, map[string]any{
		"username":          uv.Username,
		"displayName":       uv.DisplayName,
		"role":              uv.Role,
		"permissions":       uv.Permissions,
		"scopes":            uv.Scopes,
		"isRoot":            snap.IsRoot,
		"currentUser":       snap.CurrentUser,
		"hostname":          snap.Hostname,
		"dockerStatus":      dStatus,
		"displayAvailable":  displayAvail,
		"displayReason":     displayReason,
		"isDefaultPassword": uv.Role == "admin" && s.cfg.IsDefaultPassword(),
	})
}

func (s *Server) handlePasswordChange(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	claims, err := s.authMgr.ExtractRequestClaims(r)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8*1024)
	var req struct {
		Username        string `json:"username"`
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	updatedUser, err := s.cfg.ChangeOwnPassword(claims.Username, req.Username, req.CurrentPassword, req.NewPassword)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.authMgr.RevokeSessionsForUser(claims.Username)
	const sessionTTL = 24 * time.Hour
	newToken, newClaims, _ := s.authMgr.IssueTokenWithClaims(updatedUser, sessionTTL)
	if newToken != "" {
		clientIP, _ := auth.ClientIP(r)
		s.authMgr.RegisterSession(r, newClaims, clientIP, false)
		auth.SetSessionCookie(w, r, newToken, sessionTTL)
	}
	s.auditLog.RecordActor(updatedUser, "auth", "change_password", updatedUser, "success", "Cập nhật mật khẩu & thu hồi toàn bộ phiên cũ")
	uv, _ := s.cfg.GetUserView(updatedUser)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"username":          updatedUser,
		"isDefaultPassword": uv.Role == "admin" && s.cfg.IsDefaultPassword(),
	})
}

func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{
			"users":       s.cfg.ListUsers(),
			"permissions": config.PermissionCatalog(),
			"presets":     s.cfg.ListPresets(),
		})

	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		var req struct {
			Username    string                `json:"username"`
			DisplayName string                `json:"displayName"`
			Password    string                `json:"password"`
			Role        string                `json:"role"`
			Permissions []string              `json:"permissions"`
			Scopes      config.ResourceScopes `json:"scopes"`
			Enabled     *bool                 `json:"enabled"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
			return
		}
		en := true
		if req.Enabled != nil {
			en = *req.Enabled
		}
		created, err := s.cfg.CreateUser(req.Username, req.DisplayName, req.Password, req.Role, req.Permissions, req.Scopes, en)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.RecordActor(actor, "users", "create_user", created.Username, "success", fmt.Sprintf("Role=%s (%d quyền)", created.Role, len(created.Permissions)))
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"user":  created,
			"users": s.cfg.ListUsers(),
		})

	case http.MethodPut:
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		var req struct {
			Username    string                `json:"username"`
			DisplayName string                `json:"displayName"`
			Password    string                `json:"password"`
			Role        string                `json:"role"`
			Permissions []string              `json:"permissions"`
			Scopes      config.ResourceScopes `json:"scopes"`
			Enabled     bool                  `json:"enabled"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
			return
		}
		updated, revoked, err := s.cfg.UpdateUser(req.Username, req.DisplayName, req.Role, req.Permissions, req.Scopes, req.Enabled, req.Password)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if revoked {
			s.authMgr.RevokeSessionsForUser(updated.Username)
		}
		s.auditLog.RecordActor(actor, "users", "update_user", updated.Username, "success", fmt.Sprintf("Role=%s • Enabled=%v • %d quyền", updated.Role, updated.Enabled, len(updated.Permissions)))
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"user":  updated,
			"users": s.cfg.ListUsers(),
		})

	case http.MethodDelete:
		target := strings.TrimSpace(r.URL.Query().Get("username"))
		if target == "" {
			writeErr(w, http.StatusBadRequest, "Thiếu username cần xóa")
			return
		}
		if err := s.cfg.DeleteUser(target, actor); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.authMgr.RevokeSessionsForUser(target)
		s.auditLog.RecordActor(actor, "users", "delete_user", target, "success", "Đã xóa tài khoản & thu hồi toàn bộ phiên")
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"users": s.cfg.ListUsers(),
		})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleUserPresets(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{
			"presets": s.cfg.ListPresets(),
		})

	case http.MethodPost, http.MethodPut:
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		var req config.PermissionPreset
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu mẫu quyền không hợp lệ")
			return
		}
		isCreate := r.Method == http.MethodPost
		saved, err := s.cfg.UpsertPreset(req, isCreate)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		action := "update_preset"
		if isCreate {
			action = "create_preset"
		}
		s.auditLog.RecordActor(actor, "users", action, saved.Name, "success", fmt.Sprintf("ID=%s • Role=%s • %d quyền", saved.ID, saved.Role, len(saved.Permissions)))
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"preset":  saved,
			"presets": s.cfg.ListPresets(),
		})

	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		if id == "" {
			writeErr(w, http.StatusBadRequest, "Thiếu id mẫu quyền cần xóa")
			return
		}
		if err := s.cfg.DeletePreset(id); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.RecordActor(actor, "users", "delete_preset", id, "success", "Đã xóa mẫu quyền nhanh")
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"presets": s.cfg.ListPresets(),
		})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleUserScopeOptions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	domByPort := tunnels.PortDomainMap(s.cfg.CloudflaredCfg)
	containers, _ := s.dockerCli.ListContainers(false)
	appList := s.appsMgr.Discover(domByPort, containers)
	appByPort := make(map[int]string)
	for _, a := range appList {
		for _, p := range a.Ports {
			appByPort[p.Port] = a.Name
		}
	}
	tunOv := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)
	svcList, _ := services.List("", true)

	type optItem struct {
		ID    string `json:"id"`
		Label string `json:"label"`
		Meta  string `json:"meta,omitempty"`
	}

	appOpts := make([]optItem, 0, len(appList))
	for _, a := range appList {
		appOpts = append(appOpts, optItem{ID: a.ID, Label: a.Name, Meta: a.Status})
	}

	// Build folder options: allowed roots + 1st-level subfolders inside SrcRoot & ContainerRoot
	folderSeen := make(map[string]struct{})
	folderOpts := make([]optItem, 0, 32)
	addFolder := func(p, label, meta string) {
		p = filepath.Clean(p)
		if _, ok := folderSeen[p]; ok {
			return
		}
		if _, err := s.storageEx.ResolvePath(p); err != nil {
			return
		}
		folderSeen[p] = struct{}{}
		folderOpts = append(folderOpts, optItem{ID: p, Label: label, Meta: meta})
	}
	for _, rPath := range s.cfg.AllowedRoots {
		if st, err := os.Stat(rPath); err == nil && st.IsDir() {
			addFolder(rPath, rPath, "Thư mục gốc")
		}
	}
	for _, parent := range []string{s.cfg.SrcRoot, s.cfg.ContainerRoot, s.cfg.StorageRoot} {
		entries, err := os.ReadDir(parent)
		if err != nil {
			continue
		}
		for _, ent := range entries {
			if !ent.IsDir() || strings.HasPrefix(ent.Name(), ".") {
				continue
			}
			full := filepath.Join(parent, ent.Name())
			addFolder(full, ent.Name()+" ("+full+")", filepath.Base(parent))
		}
	}

	tunOpts := make([]optItem, 0, len(tunOv.Cloudflared))
	for _, t := range tunOv.Cloudflared {
		if t.Hostname == "" {
			continue
		}
		tunOpts = append(tunOpts, optItem{ID: t.Hostname, Label: t.Hostname, Meta: t.Service})
	}

	ctrOpts := make([]optItem, 0, len(containers))
	for _, c := range containers {
		name := strings.TrimPrefix(c.Name, "/")
		ctrOpts = append(ctrOpts, optItem{ID: name, Label: name, Meta: c.State})
	}

	svcOpts := make([]optItem, 0, len(svcList))
	for _, sv := range svcList {
		svcOpts = append(svcOpts, optItem{ID: sv.Unit, Label: sv.Unit, Meta: sv.Active})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"apps":       appOpts,
		"folders":    folderOpts,
		"tunnels":    tunOpts,
		"containers": ctrOpts,
		"services":   svcOpts,
	})
}

func (s *Server) checkFolderScope(actor, targetPath string) error {
	sc := s.cfg.GetUserScopes(actor)
	if len(sc.Folders) == 0 {
		return nil
	}
	resolved, err := s.storageEx.ResolvePath(targetPath)
	if err != nil {
		return err
	}
	if !s.cfg.CanAccessFolder(actor, resolved) {
		return errors.New("tài khoản của bạn không được cấp quyền truy cập thư mục này")
	}
	return nil
}

func (s *Server) checkContainerScope(actor, idOrName string) error {
	sc := s.cfg.GetUserScopes(actor)
	if len(sc.Containers) == 0 {
		return nil
	}
	if s.cfg.CanAccessContainer(actor, idOrName) {
		return nil
	}
	list, _ := s.dockerCli.ListContainers(false)
	for _, c := range list {
		if c.ID == idOrName || c.ShortID == idOrName || strings.HasPrefix(c.ID, idOrName) || strings.EqualFold(strings.TrimPrefix(c.Name, "/"), strings.TrimPrefix(idOrName, "/")) {
			if s.cfg.CanAccessContainer(actor, c.Name) {
				return nil
			}
			break
		}
	}
	return errors.New("tài khoản của bạn không được cấp quyền truy cập container này")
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
	actor := s.actorName(r)
	snap := s.collector.Latest()
	hist := s.collector.History()
	hints, appByPort, rawApps, dStatus := s.buildPortHints()
	_, portSum := ports.Scan(hints)
	tunOv := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)

	appList := make([]apps.AppProject, 0, len(rawApps))
	runningApps := 0
	for _, a := range rawApps {
		if !s.cfg.CanAccessApp(actor, a.ID) {
			continue
		}
		appList = append(appList, a)
		if a.Status == "running" || a.Status == "partial" {
			runningApps++
		}
	}
	filteredTunnels := 0
	healthyTunnels := 0
	for _, t := range tunOv.Cloudflared {
		if !s.cfg.CanAccessTunnel(actor, t.Hostname) {
			continue
		}
		filteredTunnels++
		if t.Healthy {
			healthyTunnels++
		}
	}
	topProcs := s.procMgr.List("", "cpu", 8)
	topMemProcs := s.procMgr.List("", "mem", 6)

	writeJSON(w, http.StatusOK, map[string]any{
		"snapshot":        snap,
		"history":         hist,
		"dockerStatus":    dStatus,
		"portSummary":     portSum,
		"apps":            appList,
		"appsTotal":       len(appList),
		"appsRunning":     runningApps,
		"tunnelsTotal":    filteredTunnels,
		"tunnelsHealthy":  healthyTunnels,
		"agents":          tunOv.Agents,
		"topProcesses":    topProcs,
		"topMemProcesses": topMemProcs,
	})
}

// handleSystemHardware returns the collector's cached snapshot (hardware details and current
// metrics) without running the expensive port/tunnel/app scans used by the overview handler.
// Centers poll this endpoint occasionally to keep their hardware info cache fresh.
func (s *Server) handleSystemHardware(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"snapshot": s.collector.Latest(),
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
	actor := s.actorName(r)
	domByPort := tunnels.PortDomainMap(s.cfg.CloudflaredCfg)
	containers, dStatus := s.dockerCli.ListContainers(false)
	rawApps := s.appsMgr.Discover(domByPort, containers)
	appList := make([]apps.AppProject, 0, len(rawApps))
	for _, a := range rawApps {
		if s.cfg.CanAccessApp(actor, a.ID) {
			appList = append(appList, a)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"apps":         appList,
		"dockerStatus": dStatus,
	})
}

func (s *Server) handleAppFile(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	id := r.URL.Query().Get("id")
	if !s.cfg.CanAccessApp(actor, id) {
		writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền truy cập ứng dụng này")
		return
	}
	file := r.URL.Query().Get("file")
	mask := r.URL.Query().Get("mask") != "false"
	if !mask && !s.cfg.HasPermission(actor, config.PermAppsControl) {
		writeErr(w, http.StatusForbidden, "Cần quyền Điều khiển Ứng dụng (apps.control) để mở ẩn mật khẩu")
		return
	}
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
	actor := s.actorName(r)
	var req struct {
		ID          string `json:"id"`
		ComposeFile string `json:"composeFile"`
		Action      string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if !s.cfg.CanAccessApp(actor, req.ID) {
		writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền điều khiển ứng dụng này")
		return
	}
	out, err := s.appsMgr.RunComposeAction(req.ID, req.ComposeFile, req.Action)
	if err != nil {
		s.auditLog.RecordActor(actor, "compose", req.Action, req.ID, "failed", err.Error())
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":  err.Error(),
			"output": out,
		})
		return
	}
	if req.Action != "logs" && req.Action != "ps" {
		s.auditLog.RecordActor(actor, "compose", req.Action, req.ID, "success", "Thực thi docker compose "+req.Action)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func (s *Server) handleDockerContainers(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	withStats := r.URL.Query().Get("stats") == "true"
	rawList, status := s.dockerCli.ListContainers(withStats)
	list := make([]docker.ContainerSummary, 0, len(rawList))
	for _, c := range rawList {
		if s.cfg.CanAccessContainer(actor, c.Name) {
			list = append(list, c)
		}
	}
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
	actor := s.actorName(r)
	var req struct {
		ID     string `json:"id"`
		Action string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if err := s.checkContainerScope(actor, req.ID); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if req.Action == "rebuild" || req.Action == "rebuild-stack" {
		wholeStack := req.Action == "rebuild-stack"
		jobID := fmt.Sprintf("rb-%d", time.Now().UnixNano())
		job := &rebuildJob{
			ID:        jobID,
			Container: req.ID,
			Action:    req.Action,
			Status:    "running",
			Message:   "Đang khởi tạo build...",
			UpdatedAt: time.Now().UnixMilli(),
		}
		rebuildJobsMu.Lock()
		if rebuildJobs == nil {
			rebuildJobs = make(map[string]*rebuildJob)
		}
		rebuildJobs[jobID] = job
		rebuildJobsMu.Unlock()

		go func() {
			type buildVertex struct {
				stage string
				step  int
			}
			vertexStage := make(map[string]buildVertex)
			stageTotal := make(map[string]int)
			stageDone := make(map[string]map[int]bool)

			updateProgress := func() {
				var completed, totalSteps int
				for st, t := range stageTotal {
					totalSteps += t
					completed += len(stageDone[st])
				}
				if totalSteps > 0 {
					pct := (completed * 100) / totalSteps
					if pct >= 100 {
						pct = 99
					}
					job.Step = completed
					job.Total = totalSteps
					job.Percent = pct
					job.HasPct = true
				}
			}

			out, err := s.dockerCli.RebuildContainerStream(req.ID, wholeStack, func(line string) {
				trimmed := strings.TrimSpace(line)
				if trimmed == "" {
					return
				}
				rebuildJobsMu.Lock()
				defer rebuildJobsMu.Unlock()
				job.Message = trimmed
				if len(job.Message) > 120 {
					job.Message = job.Message[:120] + "…"
				}
				if m := buildStepStartRe.FindStringSubmatch(trimmed); len(m) == 6 {
					prefix, vid, stageRaw := m[1], m[2], m[3]
					step, e1 := strconv.Atoi(m[4])
					total, e2 := strconv.Atoi(m[5])
					if e1 == nil && e2 == nil && total > 0 && step >= 1 && step <= total {
						stageKey := strings.TrimSpace(prefix + " " + stageRaw)
						if stageKey == "" {
							stageKey = "default"
						}
						if total > stageTotal[stageKey] {
							stageTotal[stageKey] = total
						}
						if stageDone[stageKey] == nil {
							stageDone[stageKey] = make(map[int]bool)
						}
						vertexStage[prefix+"#"+vid] = buildVertex{stage: stageKey, step: step}
						updateProgress()
					}
				} else if m := buildStepDoneRe.FindStringSubmatch(trimmed); len(m) == 3 {
					vkey := m[1] + "#" + m[2]
					if v, ok := vertexStage[vkey]; ok {
						if stageDone[v.stage] == nil {
							stageDone[v.stage] = make(map[int]bool)
						}
						stageDone[v.stage][v.step] = true
						updateProgress()
					}
				}
				job.UpdatedAt = time.Now().UnixMilli()
			})

			rebuildJobsMu.Lock()
			defer rebuildJobsMu.Unlock()
			job.Output = out
			job.UpdatedAt = time.Now().UnixMilli()
			if err != nil {
				job.Status = "error"
				job.Error = err.Error()
				job.Message = "Build thất bại"
				s.auditLog.RecordActor(actor, "docker", req.Action, req.ID, "failed", err.Error())
				return
			}
			job.Status = "done"
			job.Percent = 100
			job.HasPct = true
			job.Message = "Hoàn tất"
			detail := "Container rebuild (--build --force-recreate)"
			if wholeStack {
				detail = "Compose stack rebuild (--build --force-recreate)"
			}
			s.auditLog.RecordActor(actor, "docker", req.Action, req.ID, "success", detail)
		}()

		writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "async": true, "jobId": jobID})
		return
	}
	if err := s.dockerCli.ContainerAction(req.ID, req.Action); err != nil {
		s.auditLog.RecordActor(actor, "docker", req.Action, req.ID, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(actor, "docker", req.Action, req.ID, "success", "Container "+req.Action)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type rebuildJob struct {
	ID        string `json:"id"`
	Container string `json:"container"`
	Action    string `json:"action"`
	Status    string `json:"status"`
	Step      int    `json:"step,omitempty"`
	Total     int    `json:"total,omitempty"`
	Percent   int    `json:"percent,omitempty"`
	HasPct    bool   `json:"hasPercent"`
	Message   string `json:"message,omitempty"`
	Error     string `json:"error,omitempty"`
	Output    string `json:"output,omitempty"`
	UpdatedAt int64  `json:"updatedAt"`
}

var (
	rebuildJobsMu    sync.Mutex
	rebuildJobs      map[string]*rebuildJob
	buildStepStartRe = regexp.MustCompile(`^(?:(\S+)\s+)?#(\d+)\s+\[(?:(.*?)\s+)?(\d+)/(\d+)\]`)
	buildStepDoneRe  = regexp.MustCompile(`^(?:(\S+)\s+)?#(\d+)\s+(?:DONE|CACHED)(?:\s|$)`)
)

func (s *Server) handleDockerRebuildStatus(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "Missing job id")
		return
	}
	rebuildJobsMu.Lock()
	job, ok := rebuildJobs[id]
	if !ok {
		rebuildJobsMu.Unlock()
		writeErr(w, http.StatusNotFound, "Rebuild job not found")
		return
	}
	snapshot := *job
	rebuildJobsMu.Unlock()
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) handleDockerContainerLogs(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if err := s.checkContainerScope(s.actorName(r), id); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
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
	if err := s.checkContainerScope(s.actorName(r), id); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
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
	if err := s.checkContainerScope(s.actorName(r), id); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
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
		s.auditLog.RecordActor(s.actorName(r), "docker", "prune_images", "dangling", "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "docker", "prune_images", "dangling", "success", "Reclaimed bytes: "+strconv.FormatUint(reclaimed, 10))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "spaceReclaimed": reclaimed})
}

func (s *Server) handleDockerDeleteImage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	id := r.URL.Query().Get("id")
	if err := s.dockerCli.RemoveImage(id); err != nil {
		s.auditLog.RecordActor(s.actorName(r), "docker", "remove_image", id, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "docker", "remove_image", id, "success", "Đã xóa Docker image")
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
	actor := s.actorName(r)
	_, appByPort, _, _ := s.buildPortHints()
	ov := tunnels.Inspect(s.cfg.CloudflaredCfg, s.cfg.FrpcCfg, s.cfg.FrpcLog, s.cfg.NginxSitesDir, appByPort)
	if len(s.cfg.GetUserScopes(actor).Tunnels) > 0 {
		filtered := make([]tunnels.CloudflaredRoute, 0, len(ov.Cloudflared))
		for _, rt := range ov.Cloudflared {
			if s.cfg.CanAccessTunnel(actor, rt.Hostname) {
				filtered = append(filtered, rt)
			}
		}
		ov.Cloudflared = filtered
	}
	writeJSON(w, http.StatusOK, ov)
}

func (s *Server) handleCloudflaredRoute(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	switch r.Method {
	case http.MethodPost:
		var req struct {
			Hostname      string                       `json:"hostname"`
			Port          int                          `json:"port"`
			Protocol      string                       `json:"protocol"`
			Host          string                       `json:"host"`
			OriginRequest *tunnels.OriginRequestConfig `json:"originRequest"`
			Restart       bool                         `json:"restart"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "Dữ liệu không hợp lệ")
			return
		}
		if !s.cfg.CanAccessTunnel(actor, req.Hostname) {
			writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền chỉnh sửa domain/tunnel này")
			return
		}
		svcURL, err := tunnels.UpsertCloudflaredRoute(s.cfg.CloudflaredCfg, s.cfg.DataDir, req.Hostname, req.Protocol, req.Port, req.Host, req.OriginRequest)
		if err != nil {
			s.auditLog.RecordActor(s.actorName(r), "cloudflared", "upsert_route", req.Hostname, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.RecordActor(s.actorName(r), "cloudflared", "upsert_route", req.Hostname, "success", "→ "+svcURL)

		var restarted, needsSudo bool
		var restartMsg string
		if req.Restart {
			restarted, needsSudo, restartMsg = tunnels.RestartCloudflared()
			status := "success"
			if !restarted {
				status = "failed"
			}
			s.auditLog.RecordActor(s.actorName(r), "cloudflared", "restart", "cloudflared.service", status, restartMsg)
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
		if !s.cfg.CanAccessTunnel(actor, hostname) {
			writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền xóa domain/tunnel này")
			return
		}
		wantRestart := r.URL.Query().Get("restart") == "true"
		if err := tunnels.DeleteCloudflaredRoute(s.cfg.CloudflaredCfg, s.cfg.DataDir, hostname); err != nil {
			s.auditLog.RecordActor(s.actorName(r), "cloudflared", "delete_route", hostname, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.RecordActor(s.actorName(r), "cloudflared", "delete_route", hostname, "success", "Đã xóa domain khỏi config.yml")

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
	s.auditLog.RecordActor(s.actorName(r), "cloudflared", "restart", "cloudflared.service", status, msg)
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
		s.auditLog.RecordActor(s.actorName(r), "process", req.Signal, strconv.Itoa(req.PID), "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "process", req.Signal, strconv.Itoa(req.PID), "success", "Gửi tín hiệu "+req.Signal+" tới PID "+strconv.Itoa(req.PID))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleServices(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	scope := r.URL.Query().Get("scope")
	search := r.URL.Query().Get("search")
	onlyFeatured := r.URL.Query().Get("featured") == "true"
	rawList, err := services.ListScope(scope, search, onlyFeatured)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	list := make([]services.ServiceUnit, 0, len(rawList))
	for _, sv := range rawList {
		if s.cfg.CanAccessService(actor, sv.Unit) {
			list = append(list, sv)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"services": list,
		"isRoot":   os.Geteuid() == 0,
		"scope":    scope,
	})
}

func (s *Server) handleServiceAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	actor := s.actorName(r)
	var req struct {
		Unit   string `json:"unit"`
		Action string `json:"action"`
		Scope  string `json:"scope"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	if !s.cfg.CanAccessService(actor, req.Unit) {
		writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền điều khiển dịch vụ này")
		return
	}
	if err := services.ControlScope(req.Scope, req.Unit, req.Action); err != nil {
		s.auditLog.RecordActor(actor, "systemd", req.Action, req.Unit, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(actor, "systemd", req.Action, req.Unit, "success", "systemctl "+req.Action+" "+req.Unit)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleServiceLogs(w http.ResponseWriter, r *http.Request) {
	unit := r.URL.Query().Get("unit")
	scope := r.URL.Query().Get("scope")
	if !s.cfg.CanAccessService(s.actorName(r), unit) {
		writeErr(w, http.StatusForbidden, "Tài khoản không được cấp quyền xem nhật ký dịch vụ này")
		return
	}
	lines, _ := strconv.Atoi(r.URL.Query().Get("lines"))
	logs, err := services.LogsScope(scope, unit, lines)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}

func (s *Server) handleCreateUserService(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	actor := s.actorName(r)
	var req services.CreateUserServiceRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON")
		return
	}
	unit, err := services.CreateUserService(req)
	if err != nil {
		s.auditLog.RecordActor(actor, "systemd", "create-user", req.Name, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(actor, "systemd", "create-user", unit, "success", "Created user service "+unit)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "unit": unit})
}

func (s *Server) handleStorageRoots(w http.ResponseWriter, r *http.Request) {
	sc := s.cfg.GetUserScopes(s.actorName(r))
	if len(sc.Folders) > 0 {
		writeJSON(w, http.StatusOK, map[string]any{"roots": s.storageEx.SummariesForPaths(sc.Folders)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"roots": s.storageEx.RootSummaries()})
}

func (s *Server) handleStorageBrowse(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	p := strings.TrimSpace(r.URL.Query().Get("path"))
	sc := s.cfg.GetUserScopes(actor)
	if p == "" && len(sc.Folders) > 0 {
		p = sc.Folders[0]
	}
	if err := s.checkFolderScope(actor, p); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	res, err := s.storageEx.Browse(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if res.ParentPath != "" && len(sc.Folders) > 0 && !s.cfg.CanAccessFolder(actor, res.ParentPath) {
		res.ParentPath = ""
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleStorageDirSizes(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if err := s.checkFolderScope(s.actorName(r), p); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	sizes, err := s.storageEx.DirSizes(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sizes": sizes})
}

func (s *Server) handleStoragePreview(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if err := s.checkFolderScope(s.actorName(r), p); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	res, err := s.storageEx.ReadTextPreview(p, storage.MaxPreviewBytes)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleStorageRaw(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if err := s.checkFolderScope(s.actorName(r), p); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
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
			if err := s.checkFolderScope(s.actorName(r), destDir); err != nil {
				_ = part.Close()
				writeErr(w, http.StatusForbidden, err.Error())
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
		s.auditLog.RecordActor(s.actorName(r), "storage", "upload", destDir, "failed", strings.Join(errs, "; "))
		writeErr(w, http.StatusBadRequest, strings.Join(errs, "; "))
		return
	}

	detail := fmt.Sprintf("Tải lên %d tệp (ghi đè %d)", len(uploaded), overwrittenCount)
	s.auditLog.RecordActor(s.actorName(r), "storage", "upload", destDir, "success", detail)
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
	if err := s.checkFolderScope(s.actorName(r), req.Dir); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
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
		if err := s.checkFolderScope(s.actorName(r), req.Dir); err != nil {
			writeErr(w, http.StatusForbidden, err.Error())
			return
		}
		id, resumeOffset, skipped, err := s.storageEx.InitChunkUpload(req.Dir, req.RelPath, req.TotalSize, req.QuickHash, req.ForceOverwrite)
		if err != nil {
			s.auditLog.RecordActor(s.actorName(r), "storage", "upload_init", req.Dir+"/"+req.RelPath, "failed", err.Error())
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
			s.auditLog.RecordActor(s.actorName(r), "storage", "upload_chunk", id, "failed", err.Error())
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditLog.RecordActor(s.actorName(r), "storage", "upload_chunk", res.Path, "success", fmt.Sprintf("Tải lên tệp (%d bytes)", res.Size))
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
	if err := s.checkFolderScope(s.actorName(r), req.Path); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	entry, err := s.storageEx.WriteTextFile(req.Path, req.Content)
	if err != nil {
		s.auditLog.RecordActor(s.actorName(r), "storage", "write_file", req.Path, "failed", err.Error())
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "storage", "write_file", entry.Path, "success", fmt.Sprintf("Lưu tệp (%d bytes)", entry.Size))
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
	actor := s.actorName(r)
	for _, p := range paths {
		if err := s.checkFolderScope(actor, p); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, err))
			s.auditLog.RecordActor(actor, "storage", "delete", p, "blocked", err.Error())
			continue
		}
		if err := s.storageEx.DeletePath(p); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, err))
			s.auditLog.RecordActor(actor, "storage", "delete", p, "failed", err.Error())
			continue
		}
		deleted++
		s.auditLog.RecordActor(actor, "storage", "delete", p, "success", "Đã xóa tệp/thư mục")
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
	if err := s.checkFolderScope(s.actorName(r), req.Dir); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	entry, err := s.storageEx.CreateDir(req.Dir, req.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "storage", "mkdir", entry.Path, "success", "Tạo thư mục mới")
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
	if err := s.checkFolderScope(s.actorName(r), req.Path); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	entry, err := s.storageEx.RenamePath(req.Path, req.NewName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditLog.RecordActor(s.actorName(r), "storage", "rename", req.Path, "success", "→ "+entry.Name)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entry": entry})
}

func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request) {
	actorFilter := strings.TrimSpace(r.URL.Query().Get("actor"))
	entries := s.auditLog.ListByActor(actorFilter)

	// Merge distinct actors from audit log + registered users for the UI filter dropdown
	seen := make(map[string]struct{})
	for _, a := range s.auditLog.Actors() {
		seen[a] = struct{}{}
	}
	for _, u := range s.cfg.ListUsers() {
		seen[u.Username] = struct{}{}
	}
	actors := make([]string, 0, len(seen))
	for a := range seen {
		actors = append(actors, a)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": entries,
		"actors":  actors,
	})
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	s.auditLog.RecordActor(s.actorName(r), "terminal", "open_pty", r.URL.Query().Get("cwd"), "success", "Mở phiên Web Terminal")
	terminal.ServeWS(w, r, s.cfg.SrcRoot)
}

func (s *Server) handleScreenWS(w http.ResponseWriter, r *http.Request) {
	actor := s.actorName(r)
	canControl := s.cfg.HasPermission(actor, config.PermScreenControl)
	clientIP, _ := auth.ClientIP(r)
	modeNote := "Chỉ xem"
	if canControl {
		modeNote = "Điều khiển trực tiếp"
	}
	s.auditLog.RecordActor(actor, "screen", "open_stream", clientIP, "success", "Mở phiên Stream Màn Hình ("+modeNote+")")
	s.screenMgr.ServeWS(w, r, canControl)
}

func (s *Server) handleScreenStatus(w http.ResponseWriter, r *http.Request) {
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
		s.auditLog.RecordActor(s.actorName(r), "terminal", "save_snippet", saved.Label, "success", saved.Command)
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
			s.auditLog.RecordActor(s.actorName(r), "terminal", "reset_snippets", "defaults", "success", "Khôi phục danh sách lệnh nhanh mặc định")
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
		s.auditLog.RecordActor(s.actorName(r), "terminal", "delete_snippet", id, "success", "Đã xóa lệnh nhanh")
		writeJSON(w, http.StatusOK, map[string]any{"snippets": s.snippets.List()})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (s *Server) handleTerminalSetupCommands(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	type setupCmd struct {
		ID          string `json:"id"`
		Label       string `json:"label"`
		Description string `json:"description"`
		Command     string `json:"command"`
		Done        bool   `json:"done"`
	}

	dStatus := s.dockerCli.Status()
	dockerOK := dStatus.Available && !dStatus.PermissionErr
	dmiOK := s.collector.RefreshMemoryHardware()

	cfNopasswdOK := os.Geteuid() == 0
	if !cfNopasswdOK {
		if _, err := os.Stat("/etc/sudoers.d/nexusops-cloudflared"); err == nil {
			cfNopasswdOK = true
		}
	}

	cmds := []setupCmd{
		{
			ID:          "setup-dmidecode",
			Label:       "Cấp quyền đọc RAM (BIOS)",
			Description: "Cho phép đọc loại RAM (DDR4/DDR5), số khe trống và RAM tối đa theo BIOS mà không cần chạy dashboard bằng root.",
			Command:     `printf '%s ALL=(root) NOPASSWD: /usr/sbin/dmidecode --type 16 --type 17\n' "$USER" | sudo tee /etc/sudoers.d/nexusops-dmidecode && sudo chmod 440 /etc/sudoers.d/nexusops-dmidecode && sudo visudo -cf /etc/sudoers.d/nexusops-dmidecode`,
			Done:        dmiOK,
		},
		{
			ID:          "setup-docker-acl",
			Label:       "Cấp quyền Docker Socket",
			Description: "Cho phép NexusOps đọc và điều khiển Docker Containers / Images qua /var/run/docker.sock.",
			Command:     `sudo setfacl -m u:$USER:rw /var/run/docker.sock`,
			Done:        dockerOK,
		},
		{
			ID:          "setup-cf-nopasswd",
			Label:       "Restart Cloudflared không cần mật khẩu",
			Description: "Cho phép nút Tự Restart Cloudflared trên NexusOps chạy trực tiếp không cần nhập mật khẩu sudo.",
			Command:     `echo "$USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart cloudflared.service" | sudo tee /etc/sudoers.d/nexusops-cloudflared && sudo chmod 440 /etc/sudoers.d/nexusops-cloudflared`,
			Done:        cfNopasswdOK,
		},
	}

	writeJSON(w, http.StatusOK, map[string]any{"commands": cmds})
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
