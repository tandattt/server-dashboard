package main

import (
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"server-dashboard/internal/auth"
	"server-dashboard/internal/machines"
)

//go:embed dist
var assets embed.FS

func main() {
	password := os.Getenv("CENTER_PASSWORD")
	if len(password) < 12 {
		log.Fatal("Đặt CENTER_PASSWORD dài ít nhất 12 ký tự.")
	}
	dir := os.Getenv("CENTER_DATA_DIR")
	if dir == "" {
		dir = "data"
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		log.Fatal(err)
	}
	addr := os.Getenv("CENTER_ADDR")
	if addr == "" {
		addr = ":9091"
	}
	handler := centerHandler(dir, password)
	log.Printf("NexusOps Center %s", addr)
	server := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(server.ListenAndServe())
}

func centerHandler(dir, password string) http.Handler {
	hub := machines.NewCenter(dir)
	files, _ := fs.Sub(assets, "dist")
	static := http.FileServer(http.FS(files))
	var sessions sync.Map
	limiter := auth.NewLoginLimiter()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'self'; base-uri 'self'")
		path := r.URL.Path
		if path == "/api/fleet/link" {
			hub.Accept(w, r)
			return
		}
		if !strings.HasPrefix(path, "/api/") {
			if strings.HasPrefix(path, "/node/") {
				r.URL.Path = "/dashboard.html"
			}
			static.ServeHTTP(w, r)
			return
		}
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" || (r.Header.Get("Origin") != "" && !auth.CheckSameOrigin(r)) {
			http.Error(w, "Forbidden", 403)
			return
		}
		const cookieName = "nexus_center"
		if path == "/api/login" && r.Method == "POST" {
			ip, _ := auth.ClientIP(r)
			if ok, _, _ := limiter.Check(ip, false); !ok {
				http.Error(w, "Quá nhiều lần đăng nhập. Hãy thử lại sau.", 429)
				return
			}
			var input struct{ Password string }
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input) != nil || subtle.ConstantTimeCompare([]byte(input.Password), []byte(password)) != 1 {
				limiter.RecordFailure(ip, false)
				http.Error(w, "Mật khẩu không đúng.", 401)
				return
			}
			limiter.RecordSuccess(ip)
			token := rand.Text()
			lifetime := 12 * time.Hour
			sessions.Store(token, machines.NewBrowser(auth.EnsureDeviceCookie(w, r)))
			time.AfterFunc(lifetime, func() { sessions.Delete(token) })
			http.SetCookie(w, &http.Cookie{Name: cookieName, Value: token, Path: "/api", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: auth.IsSecureRequest(r), MaxAge: int(lifetime.Seconds())})
			w.WriteHeader(204)
			return
		}
		cookie, err := r.Cookie(cookieName)
		if err != nil {
			http.Error(w, "Unauthorized", 401)
			return
		}
		browser, ok := sessions.Load(cookie.Value)
		if !ok {
			http.Error(w, "Unauthorized", 401)
			return
		}
		switch path {
		case "/api/logout":
			if r.Method != "POST" {
				http.Error(w, "Method", 405)
				return
			}
			sessions.Delete(cookie.Value)
			http.SetCookie(w, &http.Cookie{Name: cookieName, Path: "/api", MaxAge: -1, HttpOnly: true})
			w.WriteHeader(204)
		default:
			if path != "/api/machines" && !strings.HasPrefix(path, "/api/machines/") {
				http.NotFound(w, r)
				return
			}
			hub.Serve(w, r, "center", browser.(*machines.Browser))
		}
	})
}
