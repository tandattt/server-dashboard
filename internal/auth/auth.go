package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"server-dashboard/internal/config"
)

const SessionCookieName = "nexus_token"

type Claims struct {
	Username string `json:"sub"`
	Expires  int64  `json:"exp"`
	Version  int    `json:"ver"`
	UserVer  int    `json:"uver"`
	JTI      string `json:"jti"`
}

type Manager struct {
	cfg      *config.Config
	mu       sync.RWMutex
	revoked  map[string]int64        // jti -> expiry unix timestamp
	sessions map[string]*SessionInfo // jti -> active session metadata
}

func New(cfg *config.Config) *Manager {
	m := &Manager{
		cfg:      cfg,
		revoked:  make(map[string]int64),
		sessions: make(map[string]*SessionInfo),
	}
	m.mu.Lock()
	m.loadSessionsLocked()
	m.mu.Unlock()
	return m
}

func (m *Manager) IssueTokenWithClaims(username string, ttl time.Duration) (string, *Claims, error) {
	jtiBytes := make([]byte, 12)
	_, _ = rand.Read(jtiBytes)
	claims := Claims{
		Username: username,
		Expires:  time.Now().Add(ttl).Unix(),
		Version:  m.cfg.GetTokenVersion(),
		UserVer:  m.cfg.GetUserTokenVersion(username),
		JTI:      hex.EncodeToString(jtiBytes),
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", nil, err
	}
	b64Payload := base64.RawURLEncoding.EncodeToString(payload)
	sig := m.sign(b64Payload)
	return b64Payload + "." + sig, &claims, nil
}

func (m *Manager) IssueToken(username string, ttl time.Duration) (string, error) {
	tok, _, err := m.IssueTokenWithClaims(username, ttl)
	return tok, err
}

func (m *Manager) VerifyToken(token string) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return nil, errors.New("invalid token format")
	}
	expected := m.sign(parts[0])
	if !hmac.Equal([]byte(parts[1]), []byte(expected)) {
		return nil, errors.New("invalid token signature")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, err
	}
	var claims Claims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return nil, err
	}
	if time.Now().Unix() > claims.Expires {
		return nil, errors.New("token expired")
	}
	if claims.Version != m.cfg.GetTokenVersion() {
		return nil, errors.New("session revoked")
	}
	if !m.cfg.IsUserActiveWithVersion(claims.Username, claims.UserVer) {
		return nil, errors.New("account disabled or permissions updated")
	}
	if claims.JTI != "" {
		m.mu.RLock()
		_, isRevoked := m.revoked[claims.JTI]
		m.mu.RUnlock()
		if isRevoked {
			return nil, errors.New("session logged out")
		}
	}
	return &claims, nil
}

func (m *Manager) RevokeToken(token string) {
	claims, err := m.VerifyToken(token)
	if err != nil || claims == nil || claims.JTI == "" {
		return
	}
	now := time.Now().Unix()
	m.mu.Lock()
	m.revoked[claims.JTI] = claims.Expires
	delete(m.sessions, claims.JTI)
	m.saveSessionsLocked()
	if len(m.revoked) > 256 {
		for k, exp := range m.revoked {
			if exp < now {
				delete(m.revoked, k)
			}
		}
	}
	m.mu.Unlock()
}

func (m *Manager) sign(data string) string {
	mac := hmac.New(sha256.New, []byte(m.cfg.Secret()))
	mac.Write([]byte(data))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *Manager) ExtractRawToken(r *http.Request) string {
	authHeader := r.Header.Get("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	}
	if cookie, err := r.Cookie(SessionCookieName); err == nil && cookie.Value != "" {
		return strings.TrimSpace(cookie.Value)
	}
	return ""
}

func (m *Manager) ExtractRequestClaims(r *http.Request) (*Claims, error) {
	tok := m.ExtractRawToken(r)
	if tok == "" {
		return nil, errors.New("missing authentication token")
	}
	return m.VerifyToken(tok)
}

func IsSecureRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		return true
	}
	if strings.Contains(strings.ToLower(r.Header.Get("CF-Visitor")), `"https"`) {
		return true
	}
	return false
}

func SetSessionCookie(w http.ResponseWriter, r *http.Request, token string, ttl time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   int(ttl.Seconds()),
		HttpOnly: true,
		Secure:   IsSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	})
}

func ClearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   IsSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	})
}

// CheckSameOrigin strictly enforces same-origin WebSocket upgrades to prevent
// Cross-Site WebSocket Hijacking (CSWSH) on /api/ws/terminal, /api/ws/screen, etc.
func CheckSameOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		// Non-browser clients (e.g. native CLI/desktop) omit Origin; require explicit Bearer header
		return strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	// If arriving via local reverse proxy / Cloudflare Tunnel, allow matching X-Forwarded-Host
	remoteHost := r.RemoteAddr
	if h, _, err := net.SplitHostPort(remoteHost); err == nil {
		remoteHost = h
	}
	if ip := net.ParseIP(remoteHost); ip != nil && ip.IsLoopback() {
		if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			if strings.EqualFold(u.Host, xfh) {
				return true
			}
		}
	}
	return false
}

func (m *Manager) Middleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, err := m.ExtractRequestClaims(r)
		if err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Unauthorized: " + err.Error()})
			return
		}
		clientIP, _ := ClientIP(r)
		m.TouchSession(claims.JTI, sessionIP(r, clientIP))
		next(w, r)
	}
}

func (m *Manager) RequirePerm(perm string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, err := m.ExtractRequestClaims(r)
		if err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Unauthorized: " + err.Error()})
			return
		}
		clientIP, _ := ClientIP(r)
		m.TouchSession(claims.JTI, sessionIP(r, clientIP))
		if !m.cfg.HasPermission(claims.Username, perm) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Tài khoản của bạn không có quyền thực hiện chức năng này (" + perm + ")"})
			return
		}
		next(w, r)
	}
}
