package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"server-dashboard/internal/config"
)

type Claims struct {
	Username string `json:"sub"`
	Expires  int64  `json:"exp"`
}

type Manager struct {
	cfg *config.Config
}

func New(cfg *config.Config) *Manager {
	return &Manager{cfg: cfg}
}

func (m *Manager) IssueToken(username string, ttl time.Duration) (string, error) {
	claims := Claims{
		Username: username,
		Expires:  time.Now().Add(ttl).Unix(),
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	b64Payload := base64.RawURLEncoding.EncodeToString(payload)
	sig := m.sign(b64Payload)
	return b64Payload + "." + sig, nil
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
	return &claims, nil
}

func (m *Manager) sign(data string) string {
	mac := hmac.New(sha256.New, []byte(m.cfg.Secret()))
	mac.Write([]byte(data))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *Manager) ExtractRequestClaims(r *http.Request) (*Claims, error) {
	authHeader := r.Header.Get("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		return m.VerifyToken(strings.TrimPrefix(authHeader, "Bearer "))
	}
	if qToken := r.URL.Query().Get("token"); qToken != "" {
		return m.VerifyToken(qToken)
	}
	if cookie, err := r.Cookie("nexus_token"); err == nil && cookie.Value != "" {
		return m.VerifyToken(cookie.Value)
	}
	return nil, errors.New("missing authentication token")
}

func (m *Manager) Middleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, err := m.ExtractRequestClaims(r); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Unauthorized: " + err.Error()})
			return
		}
		next(w, r)
	}
}
