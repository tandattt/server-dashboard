package config

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

type PersistedSettings struct {
	Username            string `json:"username"`
	Password            string `json:"password"`
	JWTSecret           string `json:"jwtSecret"`
	ListenAddr          string `json:"listenAddr"`
	ScreenStreamEnabled *bool  `json:"screenStreamEnabled,omitempty"`
}

type Config struct {
	mu                  sync.RWMutex
	DataDir             string
	SettingsFile        string
	ListenAddr          string
	Username            string
	Password            string
	JWTSecret           string
	ScreenStreamEnabled bool
	SrcRoot             string
	ContainerRoot    string
	StorageRoot      string
	CloudflaredCfg   string
	FrpcCfg          string
	FrpcLog          string
	NginxSitesDir    string
	DockerSocketPath string
	AllowedRoots     []string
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
		Username:   "admin",
		Password:   "tdat1234",
		ListenAddr: ":9090",
	}

	if raw, err := os.ReadFile(settingsFile); err == nil {
		_ = json.Unmarshal(raw, &ps)
	}
	if ps.JWTSecret == "" {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		ps.JWTSecret = hex.EncodeToString(b)
		saveSettings(settingsFile, ps)
	} else if _, err := os.Stat(settingsFile); os.IsNotExist(err) {
		saveSettings(settingsFile, ps)
	}

	if envUser := os.Getenv("DASHBOARD_USER"); envUser != "" {
		ps.Username = envUser
	}
	if envPass := os.Getenv("DASHBOARD_PASS"); envPass != "" {
		ps.Password = envPass
	}
	if envAddr := os.Getenv("DASHBOARD_ADDR"); envAddr != "" {
		ps.ListenAddr = envAddr
	}

	screenEnabled := false
	if ps.ScreenStreamEnabled != nil {
		screenEnabled = *ps.ScreenStreamEnabled
	}

	return &Config{
		DataDir:             dataDir,
		SettingsFile:        settingsFile,
		ListenAddr:          ps.ListenAddr,
		Username:            ps.Username,
		Password:            ps.Password,
		JWTSecret:           ps.JWTSecret,
		ScreenStreamEnabled: screenEnabled,
		SrcRoot:             "/home/tdat/src",
		ContainerRoot:    "/home/tdat/container",
		StorageRoot:      "/home/tdat/storage",
		CloudflaredCfg:   "/etc/cloudflared/config.yml",
		FrpcCfg:          "/home/tdat/frp_0.61.1_linux_amd64/frpc.toml",
		FrpcLog:          "/home/tdat/frp_0.61.1_linux_amd64/frpc.log",
		NginxSitesDir:    "/etc/nginx/sites-enabled",
		DockerSocketPath: "/var/run/docker.sock",
		AllowedRoots: []string{
			"/home/tdat/src",
			"/home/tdat/container",
			"/home/tdat/storage",
			"/etc/cloudflared",
			"/etc/nginx",
			"/home/tdat/frp_0.61.1_linux_amd64",
			"/var/log",
		},
	}
}

func saveSettings(path string, ps PersistedSettings) {
	raw, err := json.MarshalIndent(ps, "", "  ")
	if err == nil {
		_ = os.WriteFile(path, raw, 0600)
	}
}

func (c *Config) CheckCredentials(user, pass string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	userOK := subtle.ConstantTimeCompare([]byte(user), []byte(c.Username)) == 1
	passOK := subtle.ConstantTimeCompare([]byte(pass), []byte(c.Password)) == 1
	return userOK && passOK
}

func (c *Config) UpdatePassword(newUser, newPass string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if newUser != "" {
		c.Username = newUser
	}
	c.Password = newPass
	en := c.ScreenStreamEnabled
	ps := PersistedSettings{
		Username:            c.Username,
		Password:            c.Password,
		JWTSecret:           c.JWTSecret,
		ListenAddr:          c.ListenAddr,
		ScreenStreamEnabled: &en,
	}
	raw, err := json.MarshalIndent(ps, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.SettingsFile, raw, 0600)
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
	en := c.ScreenStreamEnabled
	ps := PersistedSettings{
		Username:            c.Username,
		Password:            c.Password,
		JWTSecret:           c.JWTSecret,
		ListenAddr:          c.ListenAddr,
		ScreenStreamEnabled: &en,
	}
	raw, err := json.MarshalIndent(ps, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.SettingsFile, raw, 0600)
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
