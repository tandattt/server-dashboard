package auth

import (
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	DefaultMaxAttemptsPerIP = 5
	DefaultIPWindow         = 15 * time.Minute
	DefaultBaseLockout      = 15 * time.Minute
	DefaultMaxLockout       = 60 * time.Minute

	DefaultGlobalMaxFails = 20
	DefaultGlobalWindow   = 5 * time.Minute
	DefaultGlobalLockout  = 5 * time.Minute
)

type ipRecord struct {
	failures    int
	windowStart time.Time
	lockedUntil time.Time
	lockouts    int
	lastLockout time.Time
	lastSeen    time.Time
}

// LoginLimiter protects the login endpoint against password brute-force attacks
// using per-IP progressive lockouts and a global external failure circuit breaker.
type LoginLimiter struct {
	mu               sync.Mutex
	maxAttemptsPerIP int
	ipWindow         time.Duration
	baseLockout      time.Duration
	maxLockout       time.Duration
	globalMaxFails   int
	globalWindow     time.Duration
	globalLockout    time.Duration
	nowFn            func() time.Time

	records           map[string]*ipRecord
	globalFails       []time.Time
	globalLockedUntil time.Time
}

func NewLoginLimiter() *LoginLimiter {
	return &LoginLimiter{
		maxAttemptsPerIP: DefaultMaxAttemptsPerIP,
		ipWindow:         DefaultIPWindow,
		baseLockout:      DefaultBaseLockout,
		maxLockout:       DefaultMaxLockout,
		globalMaxFails:   DefaultGlobalMaxFails,
		globalWindow:     DefaultGlobalWindow,
		globalLockout:    DefaultGlobalLockout,
		nowFn:            time.Now,
		records:          make(map[string]*ipRecord),
	}
}

// ClientIP determines the effective client IP and whether the request came directly
// from localhost (without proxy/tunnel forwarding headers).
func ClientIP(r *http.Request) (string, bool) {
	remoteHost := strings.TrimSpace(r.RemoteAddr)
	if host, _, err := net.SplitHostPort(remoteHost); err == nil {
		remoteHost = host
	}

	parsedRemote := net.ParseIP(remoteHost)
	if parsedRemote != nil && parsedRemote.IsLoopback() {
		// Requests through Cloudflare Tunnel or local reverse proxy arrive from loopback
		// with client IP headers set by the proxy.
		if cfIP := parseFirstIP(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
			return cfIP, false
		}
		if xff := parseFirstIP(r.Header.Get("X-Forwarded-For")); xff != "" {
			return xff, false
		}
		if xri := parseFirstIP(r.Header.Get("X-Real-IP")); xri != "" {
			return xri, false
		}
		return remoteHost, true
	}

	if remoteHost == "" {
		return "unknown", false
	}
	return remoteHost, false
}

func parseFirstIP(headerVal string) string {
	if headerVal == "" {
		return ""
	}
	for _, part := range strings.Split(headerVal, ",") {
		cand := strings.TrimSpace(part)
		if ip := net.ParseIP(cand); ip != nil {
			return ip.String()
		}
	}
	return ""
}

// Check returns whether a login attempt from the client IP is currently allowed.
func (l *LoginLimiter) Check(ip string, isDirectLocal bool) (allowed bool, retryAfter time.Duration, reason string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFn()
	if rec, ok := l.records[ip]; ok {
		if now.Before(rec.lockedUntil) {
			rem := rec.lockedUntil.Sub(now)
			return false, rem, fmt.Sprintf("IP %s bị tạm khóa do đăng nhập sai nhiều lần", ip)
		}
	}

	if !isDirectLocal && now.Before(l.globalLockedUntil) {
		rem := l.globalLockedUntil.Sub(now)
		return false, rem, "Hệ thống đang tạm khóa đăng nhập từ bên ngoài do phát hiện quá nhiều lần thử sai"
	}

	return true, 0, ""
}

// RecordFailure records a failed login attempt and returns remaining attempts before lockout
// and the lockout duration if this attempt triggered a lockout.
func (l *LoginLimiter) RecordFailure(ip string, isDirectLocal bool) (remaining int, lockedFor time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFn()
	l.cleanupLocked(now)

	rec, ok := l.records[ip]
	if !ok {
		rec = &ipRecord{windowStart: now}
		l.records[ip] = rec
	}
	rec.lastSeen = now

	// Reset IP failure counter if window expired and not currently locked
	if now.Sub(rec.windowStart) > l.ipWindow && !now.Before(rec.lockedUntil) {
		rec.failures = 0
		rec.windowStart = now
	}
	// Reset lockout escalation counter after 1 hour of good behavior
	if !rec.lastLockout.IsZero() && now.Sub(rec.lastLockout) > time.Hour {
		rec.lockouts = 0
	}

	rec.failures++

	// Global external brute-force circuit breaker
	if !isDirectLocal {
		cutoff := now.Add(-l.globalWindow)
		kept := l.globalFails[:0]
		for _, ts := range l.globalFails {
			if ts.After(cutoff) {
				kept = append(kept, ts)
			}
		}
		l.globalFails = append(kept, now)
		if len(l.globalFails) >= l.globalMaxFails {
			l.globalLockedUntil = now.Add(l.globalLockout)
			l.globalFails = nil
		}
	}

	if rec.failures >= l.maxAttemptsPerIP {
		rec.lockouts++
		rec.lastLockout = now
		rec.failures = 0
		rec.windowStart = now

		dur := l.baseLockout
		for i := 1; i < rec.lockouts; i++ {
			dur *= 2
			if dur >= l.maxLockout {
				dur = l.maxLockout
				break
			}
		}
		rec.lockedUntil = now.Add(dur)
		return 0, dur
	}

	if !isDirectLocal && now.Before(l.globalLockedUntil) {
		return 0, l.globalLockedUntil.Sub(now)
	}

	return l.maxAttemptsPerIP - rec.failures, 0
}

// RecordSuccess clears failure history for an IP upon successful login.
func (l *LoginLimiter) RecordSuccess(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.records, ip)
}

func (l *LoginLimiter) cleanupLocked(now time.Time) {
	if len(l.records) < 100 {
		return
	}
	for k, rec := range l.records {
		if now.After(rec.lockedUntil) && now.Sub(rec.lastSeen) > 2*time.Hour {
			delete(l.records, k)
		}
	}
}

// FormatRetryDuration formats a duration into a human-friendly Vietnamese string.
func FormatRetryDuration(d time.Duration) string {
	secs := int(d.Seconds())
	if d > time.Duration(secs)*time.Second {
		secs++
	}
	if secs < 1 {
		secs = 1
	}
	mins := secs / 60
	remSecs := secs % 60
	if mins > 0 && remSecs > 0 {
		return fmt.Sprintf("%d phút %d giây", mins, remSecs)
	}
	if mins > 0 {
		return fmt.Sprintf("%d phút", mins)
	}
	return fmt.Sprintf("%d giây", remSecs)
}
