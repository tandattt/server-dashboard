package machines

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"server-dashboard/internal/auth"
	"server-dashboard/internal/config"
)

func TestMachineConnection(t *testing.T) {
	var calls atomic.Int32
	manager := auth.New(&config.Config{DataDir: t.TempDir()})
	browser := NewBrowser("windows")
	remote := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		did, err := r.Cookie(auth.DeviceCookieName)
		if err != nil || len(r.Cookies()) != 1 || !strings.HasPrefix(did.Value, "center-") {
			t.Error("expected only the scoped device cookie")
			return
		}
		if r.URL.Path == "/api/auth/login" {
			var login machine
			if json.NewDecoder(r.Body).Decode(&login) != nil || login.Password != "test-secret" {
				t.Error("wrong credentials")
			}
			manager.RegisterSession(r, &auth.Claims{Username: "admin", JTI: did.Value, Expires: time.Now().Add(time.Hour).Unix()}, "remote-node", false)
			writeJSON(w, 200, map[string]any{"ok": true, "token": did.Value})
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+did.Value {
			t.Error("wrong remote session")
		}
		if r.URL.Path == "/api/ws/metrics" {
			up := websocket.Upgrader{}
			c, err := up.Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer c.Close()
			c.WriteMessage(websocket.TextMessage, []byte("metrics"))
			return
		}
		if r.URL.RequestURI() != "/api/auth/me?view=1" {
			t.Error(r.URL)
		}
		w.Header().Set("Set-Cookie", "nexus_token=remote")
		writeJSON(w, 200, map[string]string{"hostname": "test-server"})
	})
	dir := t.TempDir()
	store := NewCenter(dir)
	call := func(method, path, user, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/machines"+path, strings.NewReader(body))
		req.Header.Set("Cookie", "nexus_token=local")
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0")
		req.Header.Set("Sec-CH-UA", `"Brave";v="135"`)
		w := httptest.NewRecorder()
		store.Serve(w, req, user, browser)
		return w
	}
	body := `{"name":"Laptop","username":"admin","password":"test-secret"}`
	created := call("POST", "", "alice", body)
	var pairing struct{ Code string }
	if created.Code != 201 || json.NewDecoder(created.Body).Decode(&pairing) != nil {
		t.Fatal(created.Body)
	}
	data, err := os.ReadFile(machinePath(dir, "alice"))
	if err != nil || bytes.Contains(data, []byte("test-secret")) {
		t.Fatal("credentials not protected")
	}
	store = NewCenter(dir)
	list := call("GET", "", "alice", "")
	var entries []machine
	if strings.Contains(list.Body.String(), "password") || json.Unmarshal(list.Body.Bytes(), &entries) != nil || len(entries) != 1 {
		t.Fatal(list.Body)
	}
	path := "/" + entries[0].ID
	if w := call("GET", path+"/api/auth/me", "bob", ""); w.Code != 404 {
		t.Fatal("other account gained access")
	}
	relay := httptest.NewTLSServer(http.HandlerFunc(store.Accept))
	defer relay.Close()
	old := machineClient
	machineClient = relay.Client()
	defer func() { machineClient = old }()
	child := Store{handler: remote, sample: func() Summary { return Summary{Hostname: "test-server", Platform: "Ubuntu", CPU: 12, RAM: 43} }}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); child.runLink(ctx, linkConfig{Origin: relay.URL, Code: pairing.Code}) }()
	waitOnline := func(online bool) {
		t.Helper()
		for i := 0; i < 200; i++ {
			cards, err := store.cards("alice")
			if err == nil && len(cards) == 1 && cards[0].Online == online && cards[0].CPU == 12 && (online || cards[0].OfflineAt > 0) {
				return
			}
			time.Sleep(15 * time.Millisecond)
		}
		t.Fatalf("online state did not change to %v", online)
	}
	waitOnline(true)
	if calls.Load() != 0 {
		t.Fatal("idle connection fetched dashboard")
	}
	if w := call("GET", path+"/api/auth/me?view=1", "alice", ""); w.Code != 200 || w.Header().Get("Set-Cookie") != "" || !strings.Contains(w.Body.String(), "test-server") {
		t.Fatal(w.Body)
	}
	phone := httptest.NewRequest("GET", "/api/machines"+path+"/api/auth/me?view=1", nil)
	phone.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 14; K) Chrome/135.0 Mobile")
	phone.Header.Set("Sec-CH-UA-Model", `"Pixel 8"`)
	store.Serve(httptest.NewRecorder(), phone, "alice", NewBrowser("phone"))
	sessions := manager.ListSessions(browser.session(entries[0].ID).deviceID, "admin")
	if len(sessions) != 2 || !sessions[0].IsCurrent || sessions[0].Browser != "Brave" || sessions[0].OS != "Windows" || sessions[0].IP != "192.0.2.1" || sessions[1].DeviceName != "Pixel 8" || sessions[1].Browser != "Chrome" {
		t.Fatalf("unexpected devices: %+v", sessions)
	}
	other := httptest.NewRequest("GET", "/api/machines"+path+"/api/auth/me?view=1", nil)
	other.Header = phone.Header.Clone()
	store.Serve(httptest.NewRecorder(), other, "alice", NewBrowser("second-phone"))
	if got := len(manager.ListSessions("", "admin")); got != 3 {
		t.Fatalf("expected distinct sessions for identical phones behind the same IP, got %d", got)
	}
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { store.Serve(w, r, "alice", browser) }))
	defer hub.Close()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(hub.URL, "http")+"/api/machines"+path+"/api/ws/metrics", http.Header{"Origin": {hub.URL}})
	if err != nil {
		t.Fatal(err)
	}
	_, msg, err := c.ReadMessage()
	c.Close()
	if err != nil || string(msg) != "metrics" {
		t.Fatal(err, string(msg))
	}
	cancel()
	select {
	case <-done:
	case <-time.After(4 * time.Second):
		t.Fatal("child stuck")
	}
	waitOnline(false)
	if w := call("DELETE", path, "alice", ""); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := call("GET", path+"/api/auth/me", "alice", ""); w.Code != 404 {
		t.Fatal("deleted connection still active")
	}
}

func TestMachineOrigin(t *testing.T) {
	for _, raw := range []string{"http://example.org", "https://name@example.org", "https://example.org/other", "https://example.org?q=x"} {
		if machineOrigin(raw) != "" {
			t.Errorf("accepted %s", raw)
		}
	}
	if machineOrigin("machine.example.org/") != "https://machine.example.org" {
		t.Fatal("bare hostname")
	}
}
