package config

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

const pbkdf2Iterations = 150000

type PersistedSettings struct {
	Username            string `json:"username"`
	Password            string `json:"password,omitempty"` // Legacy plaintext field (auto-migrated to PasswordHash)
	PasswordHash        string `json:"passwordHash,omitempty"`
	JWTSecret           string `json:"jwtSecret"`
	TokenVersion        int    `json:"tokenVersion"`
	ListenAddr          string `json:"listenAddr"`
	ScreenStreamEnabled *bool  `json:"screenStreamEnabled,omitempty"`
}

type Config struct {
	mu                  sync.RWMutex
	DataDir             string
	SettingsFile        string
	UsersFile           string
	PresetsFile         string
	DesktopKeyFile      string
	DesktopKey          string
	ListenAddr          string
	Username            string
	PasswordHash        string
	JWTSecret           string
	TokenVersion        int
	ScreenStreamEnabled bool
	Users               map[string]*UserAccount
	Presets             []PermissionPreset
	SrcRoot             string
	ContainerRoot       string
	StorageRoot         string
	CloudflaredCfg      string
	FrpcCfg             string
	FrpcLog             string
	NginxSitesDir       string
	DockerSocketPath    string
	AllowedRoots        []string
	BlockedPaths        []string
}

func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	hashLen := sha256.Size
	numBlocks := (keyLen + hashLen - 1) / hashLen
	dk := make([]byte, 0, numBlocks*hashLen)
	var blockIdx [4]byte

	for block := 1; block <= numBlocks; block++ {
		blockIdx[0] = byte(block >> 24)
		blockIdx[1] = byte(block >> 16)
		blockIdx[2] = byte(block >> 8)
		blockIdx[3] = byte(block)

		mac := hmac.New(sha256.New, password)
		mac.Write(salt)
		mac.Write(blockIdx[:])
		u := mac.Sum(nil)
		t := make([]byte, len(u))
		copy(t, u)

		for i := 1; i < iter; i++ {
			mac.Reset()
			mac.Write(u)
			u = mac.Sum(u[:0])
			for j := range t {
				t[j] ^= u[j]
			}
		}
		dk = append(dk, t...)
	}
	return dk[:keyLen]
}

func HashPassword(plain string) string {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	dk := pbkdf2SHA256([]byte(plain), salt, pbkdf2Iterations, 32)
	return fmt.Sprintf("pbkdf2_sha256$%d$%s$%s", pbkdf2Iterations, hex.EncodeToString(salt), hex.EncodeToString(dk))
}

func VerifyPasswordHash(plain, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2_sha256" {
		return false
	}
	iters, err := strconv.Atoi(parts[1])
	if err != nil || iters < 10000 || iters > 2000000 {
		return false
	}
	salt, err := hex.DecodeString(parts[2])
	if err != nil || len(salt) < 8 {
		return false
	}
	expected, err := hex.DecodeString(parts[3])
	if err != nil || len(expected) == 0 {
		return false
	}
	actual := pbkdf2SHA256([]byte(plain), salt, iters, len(expected))
	return subtle.ConstantTimeCompare(actual, expected) == 1
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func Load() *Config {
	cwd, _ := os.Getwd()
	dataDir := os.Getenv("DASHBOARD_DATA_DIR")
	if dataDir == "" {
		dataDir = filepath.Join(cwd, "data")
	}
	_ = os.MkdirAll(dataDir, 0750)

	settingsFile := filepath.Join(dataDir, "settings.json")
	ps := PersistedSettings{
		Username:     "admin",
		Password:     "tdat1234",
		ListenAddr:   ":9090",
		TokenVersion: 1,
	}

	dirty := false
	if raw, err := os.ReadFile(settingsFile); err == nil {
		_ = json.Unmarshal(raw, &ps)
	} else if os.IsNotExist(err) {
		dirty = true
	}

	if ps.JWTSecret == "" {
		ps.JWTSecret = randomHex(32)
		dirty = true
	}
	if ps.TokenVersion < 1 {
		ps.TokenVersion = 1
		dirty = true
	}

	// Auto-migrate legacy plaintext password into PBKDF2-HMAC-SHA256 hash and wipe plaintext from disk
	if ps.PasswordHash == "" {
		plain := ps.Password
		if plain == "" {
			plain = "tdat1234"
		}
		ps.PasswordHash = HashPassword(plain)
		ps.Password = ""
		dirty = true
	} else if ps.Password != "" {
		ps.Password = ""
		dirty = true
	}

	if envUser := os.Getenv("DASHBOARD_USER"); envUser != "" {
		ps.Username = envUser
	}
	if envPass := os.Getenv("DASHBOARD_PASS"); envPass != "" {
		ps.PasswordHash = HashPassword(envPass)
	}
	if envAddr := os.Getenv("DASHBOARD_ADDR"); envAddr != "" {
		ps.ListenAddr = envAddr
	}

	if dirty {
		saveSettings(settingsFile, ps)
	}

	// Local-only key for Native GTK Desktop auto-login (never accepted from non-loopback or proxy traffic)
	desktopKeyFile := filepath.Join(dataDir, ".local-desktop-key")
	desktopKey := ""
	if raw, err := os.ReadFile(desktopKeyFile); err == nil && len(strings.TrimSpace(string(raw))) >= 32 {
		desktopKey = strings.TrimSpace(string(raw))
	} else {
		desktopKey = randomHex(32)
		_ = os.WriteFile(desktopKeyFile, []byte(desktopKey+"\n"), 0600)
	}

	screenEnabled := false
	if ps.ScreenStreamEnabled != nil {
		screenEnabled = *ps.ScreenStreamEnabled
	}

	cfg := &Config{
		DataDir:             dataDir,
		SettingsFile:        settingsFile,
		DesktopKeyFile:      desktopKeyFile,
		DesktopKey:          desktopKey,
		ListenAddr:          ps.ListenAddr,
		Username:            ps.Username,
		PasswordHash:        ps.PasswordHash,
		JWTSecret:           ps.JWTSecret,
		TokenVersion:        ps.TokenVersion,
		ScreenStreamEnabled: screenEnabled,
		SrcRoot:             "/home/tdat/src",
		ContainerRoot:       "/home/tdat/container",
		StorageRoot:         "/home/tdat/storage",
		CloudflaredCfg:      "/etc/cloudflared/config.yml",
		FrpcCfg:             "/home/tdat/frp_0.61.1_linux_amd64/frpc.toml",
		FrpcLog:             "/home/tdat/frp_0.61.1_linux_amd64/frpc.log",
		NginxSitesDir:       "/etc/nginx/sites-enabled",
		DockerSocketPath:    "/var/run/docker.sock",
		AllowedRoots: []string{
			"/home/tdat/src",
			"/home/tdat/container",
			"/home/tdat/storage",
			"/etc/cloudflared",
			"/etc/nginx",
			"/home/tdat/frp_0.61.1_linux_amd64",
			"/var/log",
		},
		// Block File Explorer from reading or modifying NexusOps's own secret/auth/audit data directory!
		BlockedPaths: []string{
			dataDir,
		},
	}
	cfg.loadOrSeedUsersLocked()
	cfg.loadOrSeedPresetsLocked()
	return cfg
}

func saveSettings(path string, ps PersistedSettings) {
	ps.Password = "" // Never persist plaintext passwords
	raw, err := json.MarshalIndent(ps, "", "  ")
	if err == nil {
		_ = os.WriteFile(path, raw, 0600)
	}
}

func (c *Config) saveLocked() error {
	en := c.ScreenStreamEnabled
	ps := PersistedSettings{
		Username:            c.Username,
		PasswordHash:        c.PasswordHash,
		JWTSecret:           c.JWTSecret,
		TokenVersion:        c.TokenVersion,
		ListenAddr:          c.ListenAddr,
		ScreenStreamEnabled: &en,
	}
	raw, err := json.MarshalIndent(ps, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.SettingsFile, raw, 0600)
}

func (c *Config) CheckCredentials(user, pass string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	userOK := subtle.ConstantTimeCompare([]byte(user), []byte(c.Username)) == 1
	passOK := VerifyPasswordHash(pass, c.PasswordHash)
	return userOK && passOK
}

func (c *Config) CheckDesktopKey(key string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.DesktopKey == "" || len(key) < 32 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(strings.TrimSpace(key)), []byte(c.DesktopKey)) == 1
}

func (c *Config) IsDefaultPassword() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return VerifyPasswordHash("tdat1234", c.PasswordHash)
}

func (c *Config) UpdatePassword(newUser, newPass string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if newUser != "" {
		c.Username = newUser
	}
	c.PasswordHash = HashPassword(newPass)
	// Rotate signing secret and bump token version so all prior sessions are revoked immediately
	c.JWTSecret = randomHex(32)
	c.TokenVersion++
	return c.saveLocked()
}

func (c *Config) RevokeAllTokens() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.JWTSecret = randomHex(32)
	c.TokenVersion++
	return c.saveLocked()
}

func (c *Config) GetScreenStreamEnabled() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.ScreenStreamEnabled
}

func (c *Config) SetScreenStreamEnabled(enabled bool) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ScreenStreamEnabled = enabled
	return c.saveLocked()
}

func (c *Config) GetUsername() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.Username
}

func (c *Config) Secret() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.JWTSecret
}

func (c *Config) GetTokenVersion() int {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.TokenVersion
}
