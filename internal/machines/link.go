package machines

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"

	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	ws "github.com/coder/websocket"
	"github.com/gorilla/websocket"
	"github.com/hashicorp/yamux"
	"server-dashboard/internal/auth"
)

type Summary struct {
	Hostname string  `json:"hostname"`
	Platform string  `json:"platform"`
	CPU      float64 `json:"cpu"`
	RAM      float64 `json:"ram"`
}

type card struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username"`
	Summary
	Online    bool  `json:"online"`
	OfflineAt int64 `json:"offlineAt,omitempty"`
}

type peer struct {
	mux       *yamux.Session
	transport *http.Transport
	lifetime  context.Context
	stop      context.CancelFunc
	summary   Summary
}

type linkConfig struct {
	Origin string `json:"origin"`
	Code   string `json:"code"`
}

func NewCenter(dir string) *Store {
	return &Store{dir: dir, peers: make(map[string]*peer), last: make(map[string]card), hardware: make(map[string]hardwareEntry)}
}

func (store *Store) Start(dir string, handler http.Handler, sample func() Summary) {
	store.dir = dir
	store.handler = handler
	store.sample = sample
	var link linkConfig
	if data, err := os.ReadFile(filepath.Join(dir, "center.json")); err == nil && json.Unmarshal(data, &link) == nil && link.Code != "" && machineOrigin(link.Origin) == link.Origin {
		store.connect(link)
	}
}

func (store *Store) Configure(w http.ResponseWriter, r *http.Request) {
	store.mu.Lock()
	defer store.mu.Unlock()
	path := filepath.Join(store.dir, "center.json")
	switch r.Method {
	case "GET":
	case "POST":
		var link linkConfig
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&link) != nil {
			writeErr(w, 400, "Thông tin không hợp lệ.")
			return
		}
		link.Origin = machineOrigin(link.Origin)
		link.Code = strings.TrimSpace(link.Code)
		if link.Origin == "" || len(strings.Split(link.Code, ".")) != 3 {
			writeErr(w, 400, "Kiểm tra domain HTTPS và mã kết nối.")
			return
		}
		data, _ := json.Marshal(link)
		if os.WriteFile(path+".tmp", data, 0600) != nil || os.Rename(path+".tmp", path) != nil {
			writeErr(w, 500, "Không lưu được kết nối.")
			return
		}
		store.connect(link)
	case "DELETE":
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			writeErr(w, 500, "Không gỡ được kết nối.")
			return
		}
		store.connect(linkConfig{})
	default:
		writeErr(w, 405, "Phương thức không hợp lệ.")
		return
	}
	writeJSON(w, 200, map[string]any{"origin": store.origin, "connected": store.connected})
}

func (store *Store) connect(link linkConfig) {
	if store.cancel != nil {
		store.cancel()
	}
	store.origin, store.connected = link.Origin, false
	if link.Origin == "" {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	store.cancel = cancel
	go func() {
		for ctx.Err() == nil {
			store.runLink(ctx, link)
			store.mu.Lock()
			if ctx.Err() == nil {
				store.connected = false
			}
			store.mu.Unlock()
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Second):
			}
		}
	}()
}

func muxConfig() *yamux.Config {
	cfg := yamux.DefaultConfig()
	cfg.LogOutput = io.Discard
	cfg.KeepAliveInterval = 15 * time.Second
	cfg.ConnectionWriteTimeout = 15 * time.Second
	cfg.MaxStreamWindowSize = 512 * 1024
	return cfg
}

// The child sends a single summary stream. Only dashboard requests open streams back.
func (store *Store) runLink(ctx context.Context, link linkConfig) {
	conn, _, err := ws.Dial(ctx, "wss"+strings.TrimPrefix(link.Origin, "https")+"/api/fleet/link", &ws.DialOptions{
		HTTPClient: machineClient, HTTPHeader: http.Header{"Authorization": {"Bearer " + link.Code}},
	})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(16 * 1024 * 1024)
	mux, err := yamux.Client(ws.NetConn(ctx, conn, ws.MessageBinary), muxConfig())
	if err != nil {
		return
	}
	defer mux.Close()
	stream, err := mux.Open()
	if err != nil {
		return
	}
	defer stream.Close()
	store.mu.Lock()
	if ctx.Err() == nil {
		store.connected = true
	}
	store.mu.Unlock()
	server := http.Server{ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 20 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/api/center") || strings.HasPrefix(r.URL.Path, "/api/fleet") || strings.HasPrefix(r.URL.Path, "/api/machines") || r.URL.Path == "/api/auth/local-desktop" || strings.Contains(r.URL.Path, "..") || strings.Contains(r.URL.Path, "//") {
			http.NotFound(w, r)
			return
		}
		r.RemoteAddr = "remote-node:0"
		r.Header.Del("X-Forwarded-For")
		r.Header.Del("X-Real-IP")
		store.handler.ServeHTTP(w, r)
	})}
	go server.Serve(mux)
	defer server.Close()
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	encoder := json.NewEncoder(stream)
	for {
		stream.SetWriteDeadline(time.Now().Add(8 * time.Second))
		if encoder.Encode(store.sample()) != nil {
			return
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		case <-mux.CloseChan():
			return
		}
	}
}

func (store *Store) Accept(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), ".")
	if len(parts) != 3 || len(parts[0]) > 512 || len(parts[1]) != 32 || r.Header.Get("Origin") != "" {
		http.Error(w, "Unauthorized", 401)
		return
	}
	owner, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		http.Error(w, "Unauthorized", 401)
		return
	}
	id := parts[1]
	hash := sha256.Sum256([]byte(parts[2]))
	store.mu.Lock()
	entries, err := loadMachines(store.dir, string(owner))
	valid := false
	var matched machine
	for _, m := range entries {
		if m.ID == id && subtle.ConstantTimeCompare(m.Key, hash[:]) == 1 {
			valid = true
			matched = m
		}
	}
	if err != nil || !valid || store.peers[id] != nil {
		store.mu.Unlock()
		http.Error(w, "Unauthorized", 401)
		return
	}
	lifetime, cancel := context.WithCancel(context.Background())
	defer cancel()
	p := &peer{lifetime: lifetime, stop: cancel}
	store.peers[id] = p
	store.mu.Unlock()
	linkCtx, cancelLink := context.WithCancel(p.lifetime)
	defer cancelLink()
	defer func() {
		store.mu.Lock()
		defer store.mu.Unlock()
		if store.peers[id] != p {
			return
		}
		delete(store.peers, id)
		if p.mux != nil {
			last := card{Summary: p.summary, OfflineAt: time.Now().UnixMilli()}
			store.last[id] = last
			data, _ := json.Marshal(last)
			_ = os.WriteFile(filepath.Join(store.dir, id+".last"), data, 0600)
		}
	}()
	conn, err := ws.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(16 * 1024 * 1024)
	mux, err := yamux.Server(ws.NetConn(p.lifetime, conn, ws.MessageBinary), muxConfig())
	if err != nil {
		return
	}
	defer mux.Close()
	deadline := time.AfterFunc(15*time.Second, func() { mux.Close() })
	stream, err := mux.Accept()
	deadline.Stop()
	if err != nil {
		return
	}
	defer stream.Close()
	scanner := bufio.NewScanner(stream)
	scanner.Buffer(make([]byte, 2048), 4096)
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return mux.Open()
	}, IdleConnTimeout: 10 * time.Second, ResponseHeaderTimeout: 60 * time.Second}
	defer transport.CloseIdleConnections()
	for {
		stream.SetReadDeadline(time.Now().Add(18 * time.Second))
		if !scanner.Scan() {
			return
		}
		var sample Summary
		if json.Unmarshal(scanner.Bytes(), &sample) != nil || len(sample.Hostname) > 256 || len(sample.Platform) > 256 {
			return
		}
		store.mu.Lock()
		if p.mux == nil {
			p.mux = mux
			p.transport = transport
			go store.refreshHardware(linkCtx, id, matched, hardwareSession(id), transport)
		}
		p.summary = sample
		store.mu.Unlock()
	}
}

func (store *Store) cards(actor string) ([]card, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	entries, err := loadMachines(store.dir, actor)
	if err != nil {
		return nil, err
	}
	cards := []card{}
	for _, m := range entries {
		c, found := store.last[m.ID]
		if !found {
			if data, err := os.ReadFile(filepath.Join(store.dir, m.ID+".last")); err == nil {
				_ = json.Unmarshal(data, &c)
			}
			store.last[m.ID] = c
		}
		if p := store.peers[m.ID]; p != nil && p.mux != nil {
			c = card{Summary: p.summary, Online: true}
		}
		name := strings.TrimSpace(m.Name)
		if name == "" {
			// The machine name is optional: use the hostname reported by the child once connected
			// (or its cached summary while offline).
			name = strings.TrimSpace(c.Hostname)
		}
		c.ID, c.Name, c.Username = m.ID, name, m.Username
		cards = append(cards, c)
	}
	return cards, nil
}

func (store *Store) watch(w http.ResponseWriter, r *http.Request, actor string) {
	upgrader := websocket.Upgrader{CheckOrigin: auth.CheckSameOrigin}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(128)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		list, err := store.cards(actor)
		conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if err != nil || conn.WriteJSON(list) != nil {
			return
		}
		select {
		case <-done:
			return
		case <-ticker.C:
		}
	}
}
