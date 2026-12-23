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
)

func TestMachineConnection(t *testing.T) {
	var calls atomic.Int32
	remote := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Cookie") != "" {
			t.Error("forwarded local cookie")
		}
		if r.URL.Path == "/api/auth/login" {
			var login machine
			if json.NewDecoder(r.Body).Decode(&login) != nil || login.Password != "test-secret" {
				t.Error("wrong credentials")
			}
			writeJSON(w, 200, map[string]any{"ok": true, "token": "remote-session"})
			return
		}
		if r.Header.Get("Authorization") != "Bearer remote-session" {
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
		w := httptest.NewRecorder()
		store.Serve(w, req, user)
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
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { store.Serve(w, r, "alice") }))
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
