package machines

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"server-dashboard/internal/auth"
)

type machine struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Key      []byte `json:"key"`
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
}

type Store struct {
	mu        sync.Mutex
	dir       string
	peers     map[string]*peer
	last      map[string]card
	hardware  map[string]hardwareEntry
	handler   http.Handler
	sample    func() Summary
	cancel    context.CancelFunc
	origin    string
	connected bool
}
type machineSession struct {
	mu       sync.Mutex
	token    string
	deviceID string
}

// A browser login owns its tokens. The link itself is shared across browsers.
type Browser struct {
	deviceID string
	sessions sync.Map
}

func NewBrowser(deviceID string) *Browser {
	return &Browser{deviceID: deviceID}
}

func (b *Browser) session(id string) *machineSession {
	key := sha256.Sum256([]byte(b.deviceID + ":" + id))
	value, _ := b.sessions.LoadOrStore(id, &machineSession{deviceID: "center-" + hex.EncodeToString(key[:16])})
	return value.(*machineSession)
}

func (session *machineSession) identify(dst, src *http.Request) {
	for _, key := range []string{"User-Agent", "Sec-CH-UA", "Sec-CH-UA-Mobile", "Sec-CH-UA-Model", "CF-IPCity", "CF-IPCountry"} {
		if value := src.Header.Get(key); value != "" {
			dst.Header.Set(key, value)
		}
	}
	ip, _ := auth.ClientIP(src)
	dst.Header.Set("X-Nexus-Client-IP", ip)
	dst.AddCookie(&http.Cookie{Name: auth.DeviceCookieName, Value: session.deviceID})
}

// The key is independent of the login signing key, which rotates on password changes.
func machineCipher(dir string) (cipher.AEAD, error) {
	path := filepath.Join(dir, "machines.key")
	key, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		key = make([]byte, 32)
		rand.Read(key)
		if err = os.WriteFile(path, key, 0600); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func machinePath(dir, user string) string {
	return filepath.Join(dir, fmt.Sprintf("machines-%x.enc", sha256.Sum256([]byte(user))))
}

func loadMachines(dir, user string) ([]machine, error) {
	data, err := os.ReadFile(machinePath(dir, user))
	if os.IsNotExist(err) {
		return []machine{}, nil
	}
	if err != nil {
		return nil, err
	}
	aead, err := machineCipher(dir)
	if err != nil {
		return nil, err
	}
	if len(data) < aead.Overhead() {
		return nil, errors.New("invalid machine store")
	}
	plain, err := aead.Open(nil, nil, data, []byte(user))
	if err != nil {
		return nil, err
	}
	var entries []machine
	err = json.Unmarshal(plain, &entries)
	return entries, err
}

func saveMachines(dir, user string, entries []machine) error {
	aead, err := machineCipher(dir)
	if err != nil {
		return err
	}
	data, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".machines-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(aead.Seal(nil, nil, data, []byte(user)))
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), machinePath(dir, user))
}

func machineOrigin(raw string) string {
	raw = strings.TrimSpace(raw)
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	return "https://" + strings.ToLower(u.Host)
}

// Check resolved addresses at connection time, including after DNS changes.
var machineTransport = &http.Transport{
	DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		dialer := net.Dialer{Timeout: 5 * time.Second}
		for _, ip := range ips {
			if !ip.IP.IsGlobalUnicast() || ip.IP.IsPrivate() {
				continue
			}
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, errors.New("unreachable public host")
	},
	TLSHandshakeTimeout: 8 * time.Second, ResponseHeaderTimeout: 60 * time.Second, IdleConnTimeout: 60 * time.Second,
}

var machineClient = &http.Client{Transport: machineTransport, Timeout: 12 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (m machine) login(source *http.Request, transport *http.Transport, session *machineSession) (string, error) {
	data, _ := json.Marshal(map[string]string{"username": m.Username, "password": m.Password})
	req, err := http.NewRequestWithContext(source.Context(), "POST", "http://node/api/auth/login", bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	session.identify(req, source)
	resp, err := (&http.Client{Transport: transport, Timeout: 12 * time.Second, CheckRedirect: machineClient.CheckRedirect}).Do(req)
	if err != nil {
		return "", errors.New("Không kết nối được máy con.")
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 {
		return "", errors.New("Sai tài khoản hoặc mật khẩu trên máy đích.")
	}
	if resp.StatusCode == 429 {
		return "", errors.New("Máy đích đang giới hạn đăng nhập. Hãy thử lại sau.")
	}
	var result struct {
		Token string
		OK    bool
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&result) != nil || !result.OK || result.Token == "" {
		return "", errors.New("Domain chưa trả về phiên NexusOps hợp lệ.")
	}
	return result.Token, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeErr(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (store *Store) Serve(w http.ResponseWriter, r *http.Request, actor string, browser *Browser) {
	w.Header().Set("Cache-Control", "no-store")
	id, endpoint, _ := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/api/machines"), "/"), "/")
	if id == "watch" {
		store.watch(w, r, actor)
		return
	}
	if id == "" && r.Method == "GET" {
		cards, err := store.cards(actor)
		if err != nil {
			writeErr(w, 500, "Không thể đọc danh sách.")
			return
		}
		writeJSON(w, 200, cards)
		return
	}
	var input machine
	var secret string
	if id == "" && r.Method == "POST" {
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&input) != nil || input.Username == "" || input.Password == "" {
			writeErr(w, 400, "Nhập tài khoản và mật khẩu NexusOps trên máy con.")
			return
		}
		input.Name = strings.TrimSpace(input.Name)
		var randomID [16]byte
		rand.Read(randomID[:])
		secret = rand.Text()
		hash := sha256.Sum256([]byte(secret))
		input.Key = hash[:]
		input.ID = hex.EncodeToString(randomID[:])
	}
	store.mu.Lock()
	entries, err := loadMachines(store.dir, actor)
	if err != nil {
		store.mu.Unlock()
		writeErr(w, 500, "Không đọc được danh sách.")
		return
	}
	index := -1
	for i, m := range entries {
		if m.ID == id {
			index = i
		}
	}
	if id != "" && index < 0 {
		store.mu.Unlock()
		writeErr(w, 404, "Máy đã bị gỡ.")
		return
	}
	if endpoint != "" && index >= 0 {
		if endpoint == "hardware" {
			if r.Method != http.MethodGet {
				store.mu.Unlock()
				writeErr(w, http.StatusMethodNotAllowed, "Yêu cầu không hợp lệ.")
				return
			}
			store.mu.Unlock()
			entry, ok := store.cachedHardware(id)
			payload := map[string]any{"pending": !ok}
			if ok {
				payload["snapshot"] = entry.Snapshot
				payload["updatedAt"] = entry.UpdatedAt
			}
			writeJSON(w, http.StatusOK, payload)
			return
		}
		peer := store.peers[id]
		if peer == nil || peer.transport == nil {
			store.mu.Unlock()
			writeErr(w, 503, "Máy đang ngoại tuyến.")
			return
		}
		transport := peer.transport
		store.mu.Unlock()
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		stop := context.AfterFunc(peer.lifetime, cancel)
		defer stop()
		entries[index].forward(w, r.WithContext(ctx), endpoint, browser.session(id), transport)
		return
	}
	defer store.mu.Unlock()
	switch {
	case r.Method == "DELETE" && index >= 0:
		entries = append(entries[:index], entries[index+1:]...)
	case secret != "":
		entries = append(entries, input)
	default:
		writeErr(w, 405, "Yêu cầu không hợp lệ.")
		return
	}
	if saveMachines(store.dir, actor, entries) != nil {
		writeErr(w, 500, "Không lưu được danh sách máy.")
		return
	}
	if id != "" {
		if p := store.peers[id]; p != nil {
			p.stop()
			delete(store.peers, id)
		}
		delete(store.last, id)
		delete(store.hardware, id)
		os.Remove(filepath.Join(store.dir, id+".last"))
		os.Remove(filepath.Join(store.dir, id+".hardware.json"))
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	code := base64.RawURLEncoding.EncodeToString([]byte(actor)) + "." + input.ID + "." + secret
	writeJSON(w, 201, map[string]string{"code": code})
}

func (m machine) forward(w http.ResponseWriter, r *http.Request, endpoint string, session *machineSession, transport *http.Transport) {
	if !strings.HasPrefix(endpoint, "api/") || strings.ContainsAny(endpoint, "%\\") || strings.Contains(endpoint, "..") || strings.Contains(endpoint, "//") ||
		strings.HasPrefix(endpoint, "api/machines") || endpoint == "api/auth/login" || endpoint == "api/auth/local-desktop" {
		writeErr(w, 404, "Đường dẫn không hợp lệ.")
		return
	}
	ws := websocket.IsWebSocketUpgrade(r)
	if ws && (!strings.HasPrefix(endpoint, "api/ws/") || !auth.CheckSameOrigin(r)) {
		writeErr(w, 403, "Origin không hợp lệ.")
		return
	}
	target, _ := url.Parse("http://node")
	token, err := m.bearer(r, session, transport)
	if err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	proxy := httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			p.Out.URL.Path = "/" + endpoint
			p.Out.URL.RawPath = ""
			p.Out.Header = make(http.Header)
			session.identify(p.Out, r)
			for _, key := range []string{"Content-Type", "Accept", "Range", "Content-Range", "Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol"} {
				if v := r.Header.Get(key); v != "" {
					p.Out.Header.Set(key, v)
				}
			}
			if ws {
				p.Out.Header.Set("Connection", "Upgrade")
				p.Out.Header.Set("Upgrade", "websocket")
			}
			p.Out.Header.Set("Authorization", "Bearer "+token)
			p.Out.Header.Set("Origin", "http://node")
		},
		ModifyResponse: func(resp *http.Response) error {
			if resp.StatusCode == 401 || endpoint == "api/auth/logout" {
				session.mu.Lock()
				if session.token == token {
					session.token = ""
				}
				session.mu.Unlock()
			}
			if resp.StatusCode >= 300 && resp.StatusCode < 400 {
				return errors.New("redirect refused")
			}
			h := resp.Header
			resp.Header = make(http.Header)
			for _, key := range []string{"Content-Type", "Content-Length", "Content-Encoding", "Content-Disposition", "Content-Range", "Accept-Ranges", "Retry-After", "Connection", "Upgrade", "Sec-WebSocket-Accept", "Sec-WebSocket-Protocol"} {
				if v := h.Get(key); v != "" {
					resp.Header.Set(key, v)
				}
			}
			if resp.StatusCode != 101 {
				w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'")
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			writeErr(w, 502, "Không thể kết nối máy đích.")
		},
	}
	proxy.ServeHTTP(w, r)
}
