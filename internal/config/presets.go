package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type PermissionPreset struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Role        string         `json:"role"` // "admin" or "custom"
	Permissions []string       `json:"permissions"`
	Scopes      ResourceScopes `json:"scopes"`
	BuiltIn     bool           `json:"builtIn,omitempty"`
	UpdatedAt   int64          `json:"updatedAt"`
}

var validPresetIDRe = regexp.MustCompile(`^[a-z0-9_-]{2,40}$`)

func slugifyPresetID(name string) string {
	s := strings.ToLower(strings.TrimSpace(name))
	var b strings.Builder
	lastDash := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 32 {
			break
		}
	}
	res := strings.Trim(b.String(), "-")
	if len(res) < 2 {
		return "preset-" + randomHex(4)
	}
	return res
}

func defaultPresets() []PermissionPreset {
	now := time.Now().Unix()
	viewerPerms := []string{
		PermOverviewView,
		PermAppsView,
		PermDockerView,
		PermPortsView,
		PermTunnelsView,
		PermProcessesView,
		PermStorageView,
		PermScreenView,
	}
	operatorPerms := append(append([]string{}, viewerPerms...),
		PermAppsControl,
		PermDockerControl,
		PermStorageWrite,
		PermAuditView,
	)
	return []PermissionPreset{
		{
			ID:          "viewer",
			Name:        "Chỉ xem (Viewer)",
			Description: "Xem tổng quan, ứng dụng, Docker, ports, tunnels, tiến trình, tệp và xem màn hình (không thao tác).",
			Role:        "custom",
			Permissions: sanitizePermissions(viewerPerms),
			Scopes:      ResourceScopes{},
			BuiltIn:     true,
			UpdatedAt:   now,
		},
		{
			ID:          "operator",
			Name:        "Vận hành App (Operator)",
			Description: "Xem hệ thống, điều khiển Docker/Compose, quản lý tệp và xem Audit Log (không mở Terminal/Tài khoản).",
			Role:        "custom",
			Permissions: sanitizePermissions(operatorPerms),
			Scopes:      ResourceScopes{},
			BuiltIn:     true,
			UpdatedAt:   now,
		},
		{
			ID:          "admin",
			Name:        "Toàn quyền Admin",
			Description: "Toàn bộ 17 quyền quản trị và truy cập không giới hạn mọi tài nguyên trên máy chủ.",
			Role:        "admin",
			Permissions: AllPermissions(),
			Scopes:      ResourceScopes{},
			BuiltIn:     true,
			UpdatedAt:   now,
		},
	}
}

func (c *Config) loadOrSeedPresetsLocked() {
	c.PresetsFile = filepath.Join(c.DataDir, "presets.json")
	if raw, err := os.ReadFile(c.PresetsFile); err == nil {
		var saved []PermissionPreset
		if json.Unmarshal(raw, &saved) == nil && len(saved) > 0 {
			cleaned := make([]PermissionPreset, 0, len(saved))
			for _, p := range saved {
				if strings.TrimSpace(p.ID) == "" || strings.TrimSpace(p.Name) == "" {
					continue
				}
				if p.Role != "admin" {
					p.Role = "custom"
					p.Permissions = sanitizePermissions(p.Permissions)
					p.Scopes = sanitizeScopes(p.Scopes)
				} else {
					p.Permissions = AllPermissions()
					p.Scopes = ResourceScopes{}
				}
				cleaned = append(cleaned, p)
			}
			if len(cleaned) > 0 {
				c.Presets = cleaned
				return
			}
		}
	}
	c.Presets = defaultPresets()
	_ = c.savePresetsLocked()
}

func (c *Config) savePresetsLocked() error {
	raw, err := json.MarshalIndent(c.Presets, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.PresetsFile, raw, 0600)
}

func (c *Config) ListPresets() []PermissionPreset {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]PermissionPreset, len(c.Presets))
	copy(out, c.Presets)
	return out
}

func (c *Config) UpsertPreset(p PermissionPreset, isCreate bool) (PermissionPreset, error) {
	p.Name = strings.TrimSpace(p.Name)
	p.Description = strings.TrimSpace(p.Description)
	if p.Name == "" || len(p.Name) > 64 {
		return PermissionPreset{}, errors.New("tên mẫu quyền phải từ 1–64 ký tự")
	}
	if p.Role != "admin" {
		p.Role = "custom"
		p.Permissions = sanitizePermissions(p.Permissions)
		p.Scopes = sanitizeScopes(p.Scopes)
	} else {
		p.Permissions = AllPermissions()
		p.Scopes = ResourceScopes{}
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	p.UpdatedAt = time.Now().Unix()

	if isCreate {
		id := strings.ToLower(strings.TrimSpace(p.ID))
		if id == "" {
			id = slugifyPresetID(p.Name)
		}
		if !validPresetIDRe.MatchString(id) {
			id = slugifyPresetID(p.Name)
		}
		// Ensure uniqueness
		base := id
		for i := 2; ; i++ {
			exists := false
			for _, cur := range c.Presets {
				if cur.ID == id {
					exists = true
					break
				}
			}
			if !exists {
				break
			}
			id = base + "-" + randomHex(2)
			if i > 20 {
				return PermissionPreset{}, errors.New("không thể tạo mã mẫu quyền duy nhất")
			}
		}
		p.ID = id
		p.BuiltIn = false
		c.Presets = append(c.Presets, p)
		if err := c.savePresetsLocked(); err != nil {
			return PermissionPreset{}, err
		}
		return p, nil
	}

	id := strings.TrimSpace(p.ID)
	for i := range c.Presets {
		if c.Presets[i].ID == id {
			p.BuiltIn = c.Presets[i].BuiltIn
			c.Presets[i] = p
			if err := c.savePresetsLocked(); err != nil {
				return PermissionPreset{}, err
			}
			return p, nil
		}
	}
	return PermissionPreset{}, errors.New("không tìm thấy mẫu quyền cần cập nhật")
}

func (c *Config) DeletePreset(id string) error {
	id = strings.TrimSpace(id)
	c.mu.Lock()
	defer c.mu.Unlock()

	if len(c.Presets) <= 1 {
		return errors.New("cần giữ lại ít nhất 1 mẫu quyền")
	}
	idx := -1
	for i, p := range c.Presets {
		if p.ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return errors.New("không tìm thấy mẫu quyền")
	}
	c.Presets = append(c.Presets[:idx], c.Presets[idx+1:]...)
	return c.savePresetsLocked()
}
