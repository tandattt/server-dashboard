package auth

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const DeviceCookieName = "nexus_did"

type SessionInfo struct {
	ID         string `json:"id"`
	Username   string `json:"username"`
	DeviceKey  string `json:"deviceKey,omitempty"`
	DeviceType string `json:"deviceType"` // "mobile", "tablet", "desktop", "laptop", "native"
	DeviceName string `json:"deviceName"`
	OS         string `json:"os"`
	Browser    string `json:"browser"`
	IP         string `json:"ip"`
	Location   string `json:"location"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
	ExpiresAt  int64  `json:"expiresAt"`
	IsCurrent  bool   `json:"isCurrent"`
}

// EnsureDeviceCookie returns a stable per-browser device ID cookie (creating one if missing).
// It is NOT cleared on logout so repeated login/logout on the same device maps to 1 session entry.
func EnsureDeviceCookie(w http.ResponseWriter, r *http.Request) string {
	if c, err := r.Cookie(DeviceCookieName); err == nil {
		v := strings.TrimSpace(c.Value)
		if len(v) >= 16 && len(v) <= 64 {
			return v
		}
	}
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	id := hex.EncodeToString(b)
	cookie := &http.Cookie{
		Name:     DeviceCookieName,
		Value:    id,
		Path:     "/",
		MaxAge:   365 * 24 * 3600,
		HttpOnly: true,
		Secure:   IsSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	}
	http.SetCookie(w, cookie)
	r.AddCookie(cookie)
	return id
}

func computeDeviceKey(r *http.Request, devType, devName, osName, browser, clientIP string, isNativeDesktop bool) string {
	if isNativeDesktop {
		return "native:gtk-local"
	}
	if r != nil {
		if c, err := r.Cookie(DeviceCookieName); err == nil {
			v := strings.TrimSpace(c.Value)
			if len(v) >= 16 && len(v) <= 64 {
				return "did:" + v
			}
		}
	}
	return strings.ToLower(devType + "|" + devName + "|" + osName + "|" + browser + "|" + clientIP)
}

func sameDeviceSession(a, b *SessionInfo) bool {
	if !strings.EqualFold(a.Username, b.Username) {
		return false
	}
	if a.DeviceKey != "" && b.DeviceKey != "" && a.DeviceKey == b.DeviceKey {
		return true
	}
	if strings.HasPrefix(a.DeviceKey, "did:center-") || strings.HasPrefix(b.DeviceKey, "did:center-") {
		return false
	}
	if a.DeviceType == "native" && b.DeviceType == "native" {
		return true
	}
	return strings.EqualFold(a.DeviceType, b.DeviceType) &&
		strings.EqualFold(a.DeviceName, b.DeviceName) &&
		strings.EqualFold(a.OS, b.OS) &&
		strings.EqualFold(a.Browser, b.Browser) &&
		strings.EqualFold(a.IP, b.IP)
}

var reAndroidModel = regexp.MustCompile(`Android[^;]*;\s*([^;\)]+?)(?:\s+Build/|\))`)

func parseDeviceFromRequest(r *http.Request, clientIP string, isNativeDesktop bool) (devType, devName, osName, browser, location string) {
	if isNativeDesktop {
		return "native", "NexusOps Desktop (GTK)", "Linux", "Native App", "Máy chủ nội bộ (Localhost)"
	}

	ua := strings.TrimSpace(r.Header.Get("User-Agent"))
	uaLow := strings.ToLower(ua)
	chModel := strings.Trim(strings.TrimSpace(r.Header.Get("Sec-CH-UA-Model")), `"`)
	chMobile := strings.TrimSpace(r.Header.Get("Sec-CH-UA-Mobile"))

	// Detect Browser
	switch {
	case strings.Contains(strings.ToLower(r.Header.Get("Sec-CH-UA")), `"brave"`):
		browser = "Brave"
	case strings.Contains(uaLow, "edg/") || strings.Contains(uaLow, "edga/") || strings.Contains(uaLow, "edgios/"):
		browser = "Edge"
	case strings.Contains(uaLow, "opr/") || strings.Contains(uaLow, "opera"):
		browser = "Opera"
	case strings.Contains(uaLow, "firefox/") || strings.Contains(uaLow, "fxios/"):
		browser = "Firefox"
	case strings.Contains(uaLow, "crios/") || strings.Contains(uaLow, "chrome/"):
		browser = "Chrome"
	case strings.Contains(uaLow, "safari/"):
		browser = "Safari"
	default:
		browser = "Trình duyệt"
	}

	// Detect OS & Device Type / Name
	switch {
	case strings.Contains(uaLow, "iphone"):
		devType = "mobile"
		osName = "iOS"
		devName = "iPhone"
	case strings.Contains(uaLow, "ipad"):
		devType = "tablet"
		osName = "iPadOS"
		devName = "iPad"
	case strings.Contains(uaLow, "android"):
		osName = "Android"
		if strings.Contains(uaLow, "mobile") || chMobile == "?1" {
			devType = "mobile"
		} else {
			devType = "tablet"
		}
		if chModel != "" {
			devName = chModel
		} else if m := reAndroidModel.FindStringSubmatch(ua); len(m) >= 2 {
			cand := strings.TrimSpace(m[1])
			if cand != "" && !strings.EqualFold(cand, "K") && !strings.EqualFold(cand, "Linux") {
				devName = cand
			}
		}
		if devName == "" {
			if devType == "tablet" {
				devName = "Máy tính bảng Android"
			} else {
				devName = "Điện thoại Android"
			}
		}
	case strings.Contains(uaLow, "windows"):
		devType = "desktop"
		osName = "Windows"
		devName = "Máy tính Windows"
	case strings.Contains(uaLow, "macintosh") || strings.Contains(uaLow, "mac os x"):
		devType = "laptop"
		osName = "macOS"
		devName = "MacBook / macOS"
	case strings.Contains(uaLow, "linux") || strings.Contains(uaLow, "x11"):
		devType = "laptop"
		osName = "Linux"
		devName = "Máy tính Linux"
	default:
		devType = "desktop"
		osName = "Unknown OS"
		devName = "Thiết bị không xác định"
	}

	// Build location from Cloudflare Geo headers (if behind Cloudflare Tunnel) or LAN/Localhost
	cfCity := strings.TrimSpace(r.Header.Get("CF-IPCity"))
	cfCountry := strings.TrimSpace(r.Header.Get("CF-IPCountry"))
	if cfCity != "" && cfCountry != "" {
		location = cfCity + ", " + countryDisplayName(cfCountry)
	} else if cfCountry != "" && cfCountry != "XX" && cfCountry != "T1" {
		location = countryDisplayName(cfCountry)
	} else {
		ip := net.ParseIP(clientIP)
		if ip != nil && ip.IsLoopback() {
			location = "Localhost (Nội bộ)"
		} else if ip != nil && ip.IsPrivate() {
			location = "Mạng nội bộ (LAN)"
		} else {
			location = "Internet"
		}
	}

	return devType, devName, osName, browser, location
}

func countryDisplayName(code string) string {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case "VN":
		return "Việt Nam"
	case "SG":
		return "Singapore"
	case "US":
		return "Hoa Kỳ"
	case "JP":
		return "Nhật Bản"
	case "KR":
		return "Hàn Quốc"
	case "GB":
		return "Anh"
	case "DE":
		return "Đức"
	case "AU":
		return "Úc"
	default:
		return strings.ToUpper(code)
	}
}

func (m *Manager) sessionsFilePath() string {
	return filepath.Join(m.cfg.DataDir, "sessions.json")
}

func (m *Manager) loadSessionsLocked() {
	raw, err := os.ReadFile(m.sessionsFilePath())
	if err != nil {
		return
	}
	var list []SessionInfo
	if json.Unmarshal(raw, &list) != nil {
		return
	}
	now := time.Now().Unix()
	dirty := false
	for _, s := range list {
		if s.ID == "" || s.ExpiresAt <= now {
			dirty = true
			continue
		}
		cp := s
		if cp.DeviceKey == "" {
			cp.DeviceKey = computeDeviceKey(nil, cp.DeviceType, cp.DeviceName, cp.OS, cp.Browser, cp.IP, cp.DeviceType == "native")
		}
		// Deduplicate older entries from the exact same user+device
		replaced := false
		for oldID, old := range m.sessions {
			if sameDeviceSession(old, &cp) {
				if cp.LastSeenAt >= old.LastSeenAt {
					delete(m.sessions, oldID)
				} else {
					replaced = true
				}
				dirty = true
			}
		}
		if !replaced {
			m.sessions[cp.ID] = &cp
		}
	}
	if dirty {
		m.saveSessionsLocked()
	}
}

func (m *Manager) saveSessionsLocked() {
	now := time.Now().Unix()
	list := make([]SessionInfo, 0, len(m.sessions))
	for id, s := range m.sessions {
		if s.ExpiresAt <= now {
			delete(m.sessions, id)
			continue
		}
		list = append(list, *s)
	}
	raw, err := json.MarshalIndent(list, "", "  ")
	if err == nil {
		_ = os.WriteFile(m.sessionsFilePath(), raw, 0600)
	}
}

// Only the paired transport sets this synthetic address. Keep client metadata
// separate from the network identity used for authorization and rate limits.
func sessionIP(r *http.Request, fallback string) string {
	if r != nil && r.RemoteAddr == "remote-node:0" {
		if ip := net.ParseIP(r.Header.Get("X-Nexus-Client-IP")); ip != nil {
			return ip.String()
		}
	}
	return fallback
}

func (m *Manager) RegisterSession(r *http.Request, claims *Claims, clientIP string, isNativeDesktop bool) {
	if claims == nil || claims.JTI == "" {
		return
	}
	clientIP = sessionIP(r, clientIP)
	devType, devName, osName, browser, location := parseDeviceFromRequest(r, clientIP, isNativeDesktop)
	if r.RemoteAddr == "remote-node:0" {
		location += " · NexusOps Center"
	}
	devKey := computeDeviceKey(r, devType, devName, osName, browser, clientIP, isNativeDesktop)
	now := time.Now().Unix()
	info := &SessionInfo{
		ID:         claims.JTI,
		Username:   claims.Username,
		DeviceKey:  devKey,
		DeviceType: devType,
		DeviceName: devName,
		OS:         osName,
		Browser:    browser,
		IP:         clientIP,
		Location:   location,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  claims.Expires,
	}

	m.mu.Lock()
	// Replace & revoke any previous session from the exact same user + device so
	// repeated logins from 1 device never spam duplicate entries.
	for oldID, old := range m.sessions {
		if oldID == claims.JTI {
			continue
		}
		if sameDeviceSession(old, info) {
			m.revoked[oldID] = old.ExpiresAt
			delete(m.sessions, oldID)
		}
	}
	m.sessions[claims.JTI] = info
	m.saveSessionsLocked()
	m.mu.Unlock()
}

func (m *Manager) TouchSession(jti string, clientIP string) {
	if jti == "" {
		return
	}
	now := time.Now().Unix()
	m.mu.Lock()
	if s, ok := m.sessions[jti]; ok {
		if now-s.LastSeenAt >= 60 {
			s.LastSeenAt = now
			if clientIP != "" && clientIP != "unknown" {
				s.IP = clientIP
			}
			m.saveSessionsLocked()
		}
	}
	m.mu.Unlock()
}

func (m *Manager) ListSessions(currentJTI, filterUser string) []SessionInfo {
	now := time.Now().Unix()
	m.mu.Lock()
	defer m.mu.Unlock()

	dirty := false
	out := make([]SessionInfo, 0, len(m.sessions))
	for id, s := range m.sessions {
		if s.ExpiresAt <= now {
			delete(m.sessions, id)
			dirty = true
			continue
		}
		if filterUser != "" && !strings.EqualFold(s.Username, filterUser) {
			continue
		}
		item := *s
		item.IsCurrent = (id == currentJTI)
		out = append(out, item)
	}
	if dirty {
		m.saveSessionsLocked()
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].IsCurrent != out[j].IsCurrent {
			return out[i].IsCurrent
		}
		return out[i].LastSeenAt > out[j].LastSeenAt
	})
	return out
}

func (m *Manager) GetSessionOwner(jti string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if s, ok := m.sessions[jti]; ok {
		return s.Username
	}
	return ""
}

func (m *Manager) RevokeSessionsForUser(username string) {
	if username == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for id, s := range m.sessions {
		if strings.EqualFold(s.Username, username) {
			m.revoked[id] = s.ExpiresAt
			delete(m.sessions, id)
			changed = true
		}
	}
	if changed {
		m.saveSessionsLocked()
	}
}

func (m *Manager) RevokeSessionByID(jti string) bool {
	if jti == "" {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	exp := time.Now().Add(24 * time.Hour).Unix()
	existed := false
	if s, ok := m.sessions[jti]; ok {
		exp = s.ExpiresAt
		delete(m.sessions, jti)
		existed = true
	}
	m.revoked[jti] = exp
	m.saveSessionsLocked()
	return existed
}

func (m *Manager) ClearAllSessions() {
	m.mu.Lock()
	m.sessions = make(map[string]*SessionInfo)
	m.revoked = make(map[string]int64)
	m.saveSessionsLocked()
	m.mu.Unlock()
}
