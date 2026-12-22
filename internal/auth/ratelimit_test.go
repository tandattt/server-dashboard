package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLoginLimiterPerIPLockoutAndEscalation(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	l := NewLoginLimiter()
	l.nowFn = func() time.Time { return now }

	ip := "203.0.113.10"

	// 4 failures allowed, decrementing remaining attempts
	for i := 1; i <= 4; i++ {
		if ok, _, _ := l.Check(ip, false); !ok {
			t.Fatalf("attempt %d should be allowed", i)
		}
		rem, locked := l.RecordFailure(ip, false)
		if locked != 0 {
			t.Fatalf("attempt %d should not lock yet", i)
		}
		if rem != 5-i {
			t.Fatalf("expected %d remaining, got %d", 5-i, rem)
		}
	}

	// 5th failure triggers 15m lockout
	rem, locked := l.RecordFailure(ip, false)
	if rem != 0 || locked != 15*time.Minute {
		t.Fatalf("expected 15m lockout, got rem=%d locked=%v", rem, locked)
	}

	if ok, retryAfter, _ := l.Check(ip, false); ok || retryAfter != 15*time.Minute {
		t.Fatalf("expected blocked for 15m, got ok=%v retry=%v", ok, retryAfter)
	}

	// Advance past 15m lockout -> allowed again
	now = now.Add(15*time.Minute + time.Second)
	if ok, _, _ := l.Check(ip, false); !ok {
		t.Fatalf("should be allowed after lockout expires")
	}

	// 5 more failures within 1h -> escalates to 30m
	for i := 0; i < 4; i++ {
		l.RecordFailure(ip, false)
	}
	_, locked = l.RecordFailure(ip, false)
	if locked != 30*time.Minute {
		t.Fatalf("expected escalated 30m lockout, got %v", locked)
	}

	// Success clears state
	now = now.Add(31 * time.Minute)
	l.RecordSuccess(ip)
	rem, locked = l.RecordFailure(ip, false)
	if rem != 4 || locked != 0 {
		t.Fatalf("expected reset after success, got rem=%d locked=%v", rem, locked)
	}
}

func TestLoginLimiterGlobalExternalCircuitBreaker(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	l := NewLoginLimiter()
	l.nowFn = func() time.Time { return now }

	// Simulate 20 failed logins from 20 different external IPs
	for i := 0; i < 20; i++ {
		ip := "198.51.100." + string(rune('1'+i%9)) + "." + string(rune('a'+i))
		l.RecordFailure(ip, false)
	}

	// New external IP is blocked globally
	if ok, retry, _ := l.Check("192.0.2.99", false); ok || retry != 5*time.Minute {
		t.Fatalf("expected external IP blocked globally for 5m, got ok=%v retry=%v", ok, retry)
	}

	// Direct localhost is NOT locked out by external distributed attack
	if ok, _, _ := l.Check("127.0.0.1", true); !ok {
		t.Fatalf("direct localhost should not be locked by external global breaker")
	}
}

func TestClientIPExtraction(t *testing.T) {
	// Direct localhost
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	req.RemoteAddr = "127.0.0.1:54321"
	ip, local := ClientIP(req)
	if ip != "127.0.0.1" || !local {
		t.Fatalf("expected direct local 127.0.0.1, got %s local=%v", ip, local)
	}

	// Cloudflare Tunnel via loopback
	req2 := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	req2.RemoteAddr = "127.0.0.1:54321"
	req2.Header.Set("CF-Connecting-IP", "203.0.113.55")
	ip2, local2 := ClientIP(req2)
	if ip2 != "203.0.113.55" || local2 {
		t.Fatalf("expected CF IP 203.0.113.55 external, got %s local=%v", ip2, local2)
	}

	// Direct remote client trying to spoof CF-Connecting-IP -> ignored
	req3 := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	req3.RemoteAddr = "198.51.100.7:44444"
	req3.Header.Set("CF-Connecting-IP", "1.2.3.4")
	ip3, local3 := ClientIP(req3)
	if ip3 != "198.51.100.7" || local3 {
		t.Fatalf("expected remote IP 198.51.100.7, got %s local=%v", ip3, local3)
	}
}
