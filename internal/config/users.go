package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	PermOverviewView     = "overview.view"
	PermAppsView         = "apps.view"
	PermAppsControl      = "apps.control"
	PermDockerView       = "docker.view"
	PermDockerControl    = "docker.control"
	PermPortsView        = "ports.view"
	PermTunnelsView      = "tunnels.view"
	PermTunnelsControl   = "tunnels.control"
	PermProcessesView    = "processes.view"
	PermProcessesControl = "processes.control"
	PermStorageView      = "storage.view"
	PermStorageWrite     = "storage.write"
	PermTerminalAccess   = "terminal.access"
	PermScreenView       = "screen.view"
	PermScreenControl    = "screen.control"
	PermAuditView        = "audit.view"
	PermUsersManage      = "users.manage"
)

type PermissionDef struct {
	ID          string `json:"id"`
	Group       string `json:"group"`
	Label       string `json:"label"`
	Description string `json:"description"`
	HighRisk    bool   `json:"highRisk,omitempty"`
}

var permissionCatalog = []PermissionDef{
	{ID: PermOverviewView, Group: "Giám sát hệ thống", Label: "Xem Tổng quan Server", Description: "Xem CPU, RAM, nhiệt độ, mạng, dung lượng đĩa và biểu đồ thời gian thực"},
	{ID: PermAppsView, Group: "Ứng dụng & Docker", Label: "Xem Hệ sinh thái Ứng dụng", Description: "Xem danh sách dự án và đọc tệp cấu hình (đã ẩn mật khẩu)"},
	{ID: PermAppsControl, Group: "Ứng dụng & Docker", Label: "Điều khiển Docker Compose & Xem mật khẩu", Description: "Chạy Up / Restart / Stop / Down ứng dụng và mở ẩn mật khẩu file .env"},
	{ID: PermDockerView, Group: "Ứng dụng & Docker", Label: "Xem Docker & Live Logs", Description: "Xem Containers, Images, Volumes, Networks, Inspect và Live Logs realtime"},
	{ID: PermDockerControl, Group: "Ứng dụng & Docker", Label: "Điều khiển Docker Containers & Images", Description: "Start / Stop / Restart / Pause / Xóa container và dọn dẹp Docker Images", HighRisk: true},
	{ID: PermPortsView, Group: "Mạng & Gateways", Label: "Xem Ports & Kiểm tra kết nối", Description: "Xem danh sách cổng TCP/UDP đang mở và dùng công cụ Port Prober"},
	{ID: PermTunnelsView, Group: "Mạng & Gateways", Label: "Xem Cloudflare, FRP & Nginx", Description: "Xem cấu hình đường dẫn domain public, FRP proxies và Nginx sites"},
	{ID: PermTunnelsControl, Group: "Mạng & Gateways", Label: "Chỉnh sửa Cloudflare Tunnel", Description: "Thêm / sửa / xóa domain route trên config.yml và khởi động lại cloudflared", HighRisk: true},
	{ID: PermProcessesView, Group: "Tiến trình & Dịch vụ", Label: "Xem Tiến trình & Systemd", Description: "Xem danh sách tiến trình (htop) và trạng thái/nhật ký dịch vụ systemd"},
	{ID: PermProcessesControl, Group: "Tiến trình & Dịch vụ", Label: "Dừng Tiến trình & Điều khiển Systemd", Description: "Gửi tín hiệu SIGTERM/SIGKILL tiến trình và Start/Stop/Restart dịch vụ hệ thống", HighRisk: true},
	{ID: PermStorageView, Group: "Tệp & Lưu trữ", Label: "Xem & Tải tệp về máy", Description: "Duyệt thư mục, xem dung lượng, xem ảnh/mã nguồn và tải tệp xuống"},
	{ID: PermStorageWrite, Group: "Tệp & Lưu trữ", Label: "Tải tệp lên, Sửa, Đổi tên & Xóa tệp", Description: "Upload tệp/thư mục, tạo mới, chỉnh sửa nội dung, đổi tên và xóa tệp trên server", HighRisk: true},
	{ID: PermTerminalAccess, Group: "Điều khiển trực tiếp", Label: "Truy cập Web Terminal (Bash PTY)", Description: "Mở cửa sổ dòng lệnh Bash tương tác trực tiếp trên máy chủ & quản lý lệnh nhanh", HighRisk: true},
	{ID: PermScreenView, Group: "Điều khiển trực tiếp", Label: "Xem Stream Màn Hình (Chỉ xem)", Description: "Xem trực tiếp màn hình máy chủ thời gian thực (không điều khiển chuột/phím)"},
	{ID: PermScreenControl, Group: "Điều khiển trực tiếp", Label: "Điều khiển Chuột/Phím & Bật/Tắt Stream", Description: "Click chuột, gõ bàn phím trực tiếp lên màn hình máy chủ và bật/tắt công tắc Stream", HighRisk: true},
	{ID: PermAuditView, Group: "Quản trị & Bảo mật", Label: "Xem Nhật ký Quản trị (Audit Log)", Description: "Xem lịch sử thao tác quản trị của các tài khoản"},
	{ID: PermUsersManage, Group: "Quản trị & Bảo mật", Label: "Quản lý Tài khoản & Phân quyền", Description: "Tạo, sửa, khóa, xóa tài khoản, cấp quyền chi tiết và thu hồi phiên của người dùng khác", HighRisk: true},
}

func PermissionCatalog() []PermissionDef {
	out := make([]PermissionDef, len(permissionCatalog))
	copy(out, permissionCatalog)
	return out
}

func AllPermissions() []string {
	out := make([]string, len(permissionCatalog))
	for i, p := range permissionCatalog {
		out[i] = p.ID
	}
	return out
}

func isValidPermission(id string) bool {
	for _, p := range permissionCatalog {
		if p.ID == id {
			return true
		}
	}
	return false
}

func sanitizePermissions(perms []string) []string {
	seen := make(map[string]struct{})
	var out []string
	for _, p := range perms {
		p = strings.TrimSpace(p)
		if isValidPermission(p) {
			if _, ok := seen[p]; !ok {
				seen[p] = struct{}{}
				out = append(out, p)
			}
		}
	}
	sort.Strings(out)
	return out
}

// ResourceScopes restricts which specific resources a non-admin user can access.
// An empty slice for any category means FULL (unrestricted) access to that category.
type ResourceScopes struct {
	Apps       []string `json:"apps,omitempty"`
	Folders    []string `json:"folders,omitempty"`
	Tunnels    []string `json:"tunnels,omitempty"`
	Containers []string `json:"containers,omitempty"`
	Services   []string `json:"services,omitempty"`
}

func sanitizeStringList(in []string, isPath bool) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(in))
	var out []string
	for _, raw := range in {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if isPath {
			s = filepath.Clean(s)
		}
		key := strings.ToLower(s)
		if isPath {
			key = s
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

func sanitizeScopes(sc ResourceScopes) ResourceScopes {
	return ResourceScopes{
		Apps:       sanitizeStringList(sc.Apps, false),
		Folders:    sanitizeStringList(sc.Folders, true),
		Tunnels:    sanitizeStringList(sc.Tunnels, false),
		Containers: sanitizeStringList(sc.Containers, false),
		Services:   sanitizeStringList(sc.Services, false),
	}
}

func (sc ResourceScopes) HasRestrictions() bool {
	return len(sc.Apps) > 0 || len(sc.Folders) > 0 || len(sc.Tunnels) > 0 || len(sc.Containers) > 0 || len(sc.Services) > 0
}

type UserAccount struct {
	Username     string         `json:"username"`
	DisplayName  string         `json:"displayName"`
	PasswordHash string         `json:"passwordHash"`
	Role         string         `json:"role"` // "admin" or "custom"
	Permissions  []string       `json:"permissions"`
	Scopes       ResourceScopes `json:"scopes,omitempty"`
	Enabled      bool           `json:"enabled"`
	TokenVersion int            `json:"tokenVersion"`
	CreatedAt    int64          `json:"createdAt"`
	UpdatedAt    int64          `json:"updatedAt"`
}

type UserView struct {
	Username    string         `json:"username"`
	DisplayName string         `json:"displayName"`
	Role        string         `json:"role"`
	Permissions []string       `json:"permissions"`
	Scopes      ResourceScopes `json:"scopes"`
	Enabled     bool           `json:"enabled"`
	CreatedAt   int64          `json:"createdAt"`
	UpdatedAt   int64          `json:"updatedAt"`
}

func (u *UserAccount) EffectivePermissions() []string {
	if u.Role == "admin" {
		return AllPermissions()
	}
	return sanitizePermissions(u.Permissions)
}

func (u *UserAccount) HasPerm(perm string) bool {
	if !u.Enabled {
		return false
	}
	if u.Role == "admin" {
		return true
	}
	for _, p := range u.Permissions {
		if p == perm {
			return true
		}
	}
	return false
}

func (u *UserAccount) EffectiveScopes() ResourceScopes {
	if u.Role == "admin" {
		return ResourceScopes{}
	}
	return sanitizeScopes(u.Scopes)
}

func (u *UserAccount) ToView() UserView {
	return UserView{
		Username:    u.Username,
		DisplayName: u.DisplayName,
		Role:        u.Role,
		Permissions: u.EffectivePermissions(),
		Scopes:      u.EffectiveScopes(),
		Enabled:     u.Enabled,
		CreatedAt:   u.CreatedAt,
		UpdatedAt:   u.UpdatedAt,
	}
}

var validUsernameRe = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,32}$`)

func (c *Config) loadOrSeedUsersLocked() {
	c.UsersFile = filepath.Join(c.DataDir, "users.json")
	c.Users = make(map[string]*UserAccount)

	if raw, err := os.ReadFile(c.UsersFile); err == nil {
		var saved []UserAccount
		if json.Unmarshal(raw, &saved) == nil {
			for _, u := range saved {
				if u.Username == "" {
					continue
				}
				cp := u
				if cp.TokenVersion < 1 {
					cp.TokenVersion = 1
				}
				if cp.Role != "admin" && cp.Role != "custom" {
					cp.Role = "custom"
				}
				cp.Permissions = sanitizePermissions(cp.Permissions)
				cp.Scopes = sanitizeScopes(cp.Scopes)
				c.Users[strings.ToLower(cp.Username)] = &cp
			}
		}
	}

	// Ensure at least the primary admin account exists (migrated from settings.json)
	if len(c.Users) == 0 {
		now := time.Now().Unix()
		u := &UserAccount{
			Username:     c.Username,
			DisplayName:  "Quản trị viên chính",
			PasswordHash: c.PasswordHash,
			Role:         "admin",
			Permissions:  AllPermissions(),
			Enabled:      true,
			TokenVersion: 1,
			CreatedAt:    now,
			UpdatedAt:    now,
		}
		c.Users[strings.ToLower(u.Username)] = u
		_ = c.saveUsersLocked()
	}
}

func (c *Config) saveUsersLocked() error {
	list := make([]UserAccount, 0, len(c.Users))
	for _, u := range c.Users {
		list = append(list, *u)
	}
	sort.Slice(list, func(i, j int) bool {
		if (list[i].Role == "admin") != (list[j].Role == "admin") {
			return list[i].Role == "admin"
		}
		return strings.ToLower(list[i].Username) < strings.ToLower(list[j].Username)
	})
	raw, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.UsersFile, raw, 0600)
}

func (c *Config) countEnabledAdminsLocked(excludeKey string) int {
	cnt := 0
	for k, u := range c.Users {
		if k == excludeKey {
			continue
		}
		if u.Enabled && u.Role == "admin" {
			cnt++
		}
	}
	return cnt
}

func (c *Config) AuthenticateUser(username, password string) (*UserView, bool) {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	u, ok := c.Users[key]
	if !ok || !u.Enabled {
		// Constant-time dummy check to prevent username enumeration timing leaks
		_ = VerifyPasswordHash(password, c.PasswordHash)
		return nil, false
	}
	if !VerifyPasswordHash(password, u.PasswordHash) {
		return nil, false
	}
	v := u.ToView()
	return &v, true
}

func (c *Config) GetUserView(username string) (UserView, bool) {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	u, ok := c.Users[key]
	if !ok {
		return UserView{}, false
	}
	return u.ToView(), true
}

func (c *Config) IsUserActiveWithVersion(username string, userVer int) bool {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	u, ok := c.Users[key]
	if !ok || !u.Enabled {
		return false
	}
	if userVer > 0 && u.TokenVersion != userVer {
		return false
	}
	return true
}

func (c *Config) GetUserTokenVersion(username string) int {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	if u, ok := c.Users[key]; ok {
		return u.TokenVersion
	}
	return 1
}

func (c *Config) HasPermission(username, perm string) bool {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	u, ok := c.Users[key]
	if !ok {
		return false
	}
	return u.HasPerm(perm)
}

func (c *Config) GetUserScopes(username string) ResourceScopes {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.RLock()
	defer c.mu.RUnlock()
	u, ok := c.Users[key]
	if !ok || !u.Enabled || u.Role == "admin" {
		return ResourceScopes{}
	}
	return u.EffectiveScopes()
}

func (c *Config) CanAccessApp(username, appID string) bool {
	sc := c.GetUserScopes(username)
	if len(sc.Apps) == 0 {
		return true
	}
	for _, a := range sc.Apps {
		if strings.EqualFold(a, appID) {
			return true
		}
	}
	return false
}

func (c *Config) CanAccessTunnel(username, hostname string) bool {
	sc := c.GetUserScopes(username)
	if len(sc.Tunnels) == 0 {
		return true
	}
	h := strings.ToLower(strings.TrimSpace(hostname))
	for _, t := range sc.Tunnels {
		if strings.ToLower(t) == h {
			return true
		}
	}
	return false
}

func (c *Config) CanAccessContainer(username, containerName string) bool {
	sc := c.GetUserScopes(username)
	if len(sc.Containers) == 0 {
		return true
	}
	name := strings.TrimPrefix(strings.TrimSpace(containerName), "/")
	for _, allowed := range sc.Containers {
		if strings.EqualFold(strings.TrimPrefix(allowed, "/"), name) {
			return true
		}
	}
	return false
}

func (c *Config) CanAccessService(username, unit string) bool {
	sc := c.GetUserScopes(username)
	if len(sc.Services) == 0 {
		return true
	}
	norm := func(s string) string {
		s = strings.ToLower(strings.TrimSpace(s))
		return strings.TrimSuffix(s, ".service")
	}
	target := norm(unit)
	for _, allowed := range sc.Services {
		if norm(allowed) == target {
			return true
		}
	}
	return false
}

func (c *Config) CanAccessFolder(username, resolvedPath string) bool {
	sc := c.GetUserScopes(username)
	if len(sc.Folders) == 0 {
		return true
	}
	target := filepath.Clean(resolvedPath)
	sep := string(os.PathSeparator)
	for _, allowed := range sc.Folders {
		a := filepath.Clean(allowed)
		if r, err := filepath.EvalSymlinks(a); err == nil {
			a = r
		}
		if target == a || strings.HasPrefix(target, a+sep) {
			return true
		}
	}
	return false
}

func (c *Config) ListUsers() []UserView {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]UserView, 0, len(c.Users))
	for _, u := range c.Users {
		out = append(out, u.ToView())
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Role == "admin") != (out[j].Role == "admin") {
			return out[i].Role == "admin"
		}
		return strings.ToLower(out[i].Username) < strings.ToLower(out[j].Username)
	})
	return out
}

func (c *Config) CreateUser(username, displayName, password, role string, perms []string, scopes ResourceScopes, enabled bool) (UserView, error) {
	username = strings.TrimSpace(username)
	if !validUsernameRe.MatchString(username) {
		return UserView{}, errors.New("tên tài khoản phải từ 2–32 ký tự (chỉ gồm chữ, số, dấu ., _, -)")
	}
	if len(password) < 8 {
		return UserView{}, errors.New("mật khẩu phải có ít nhất 8 ký tự")
	}
	if role != "admin" {
		role = "custom"
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = username
	}
	cleanPerms := sanitizePermissions(perms)
	cleanScopes := sanitizeScopes(scopes)
	if role == "admin" {
		cleanPerms = AllPermissions()
		cleanScopes = ResourceScopes{}
	}

	key := strings.ToLower(username)
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.Users[key]; exists {
		return UserView{}, errors.New("tên tài khoản đã tồn tại")
	}

	now := time.Now().Unix()
	u := &UserAccount{
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: HashPassword(password),
		Role:         role,
		Permissions:  cleanPerms,
		Scopes:       cleanScopes,
		Enabled:      enabled,
		TokenVersion: 1,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	c.Users[key] = u
	if err := c.saveUsersLocked(); err != nil {
		delete(c.Users, key)
		return UserView{}, err
	}
	return u.ToView(), nil
}

func (c *Config) UpdateUser(username, displayName, role string, perms []string, scopes ResourceScopes, enabled bool, newPassword string) (UserView, bool, error) {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.Lock()
	defer c.mu.Unlock()

	u, ok := c.Users[key]
	if !ok {
		return UserView{}, false, errors.New("không tìm thấy tài khoản")
	}
	if role != "admin" {
		role = "custom"
	}
	// Never allow locking or demoting the last active admin
	if u.Role == "admin" && (!enabled || role != "admin") && c.countEnabledAdminsLocked(key) == 0 {
		return UserView{}, false, errors.New("không thể khóa hoặc hạ quyền tài khoản Quản trị viên duy nhất")
	}

	needRevoke := false
	if strings.TrimSpace(displayName) != "" {
		u.DisplayName = strings.TrimSpace(displayName)
	}
	if u.Enabled && !enabled {
		needRevoke = true
	}
	u.Enabled = enabled

	if u.Role != role {
		u.Role = role
		needRevoke = true
	}
	if role == "admin" {
		u.Permissions = AllPermissions()
		u.Scopes = ResourceScopes{}
	} else {
		u.Permissions = sanitizePermissions(perms)
		u.Scopes = sanitizeScopes(scopes)
	}

	if newPassword != "" {
		if len(newPassword) < 8 {
			return UserView{}, false, errors.New("mật khẩu mới phải có ít nhất 8 ký tự")
		}
		u.PasswordHash = HashPassword(newPassword)
		needRevoke = true
		if strings.EqualFold(u.Username, c.Username) {
			c.PasswordHash = u.PasswordHash
			_ = c.saveLocked()
		}
	}

	if needRevoke {
		u.TokenVersion++
	}
	u.UpdatedAt = time.Now().Unix()

	if err := c.saveUsersLocked(); err != nil {
		return UserView{}, false, err
	}
	return u.ToView(), needRevoke, nil
}

func (c *Config) DeleteUser(username, actingUser string) error {
	key := strings.ToLower(strings.TrimSpace(username))
	if strings.EqualFold(username, actingUser) {
		return errors.New("không thể tự xóa tài khoản đang đăng nhập")
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	u, ok := c.Users[key]
	if !ok {
		return errors.New("không tìm thấy tài khoản")
	}
	if u.Role == "admin" && c.countEnabledAdminsLocked(key) == 0 {
		return errors.New("không thể xóa tài khoản Quản trị viên duy nhất")
	}
	delete(c.Users, key)
	return c.saveUsersLocked()
}

func (c *Config) ChangeOwnPassword(currentUsername, newUsername, currentPassword, newPassword string) (string, error) {
	if len(newPassword) < 8 {
		return "", errors.New("mật khẩu mới phải có ít nhất 8 ký tự để đảm bảo an toàn khi mở domain public")
	}
	curKey := strings.ToLower(strings.TrimSpace(currentUsername))

	c.mu.Lock()
	defer c.mu.Unlock()

	u, ok := c.Users[curKey]
	if !ok || !u.Enabled {
		return "", errors.New("tài khoản không tồn tại")
	}
	if !VerifyPasswordHash(currentPassword, u.PasswordHash) {
		return "", errors.New("mật khẩu hiện tại không đúng")
	}

	targetName := u.Username
	newUsername = strings.TrimSpace(newUsername)
	if newUsername != "" && !strings.EqualFold(newUsername, u.Username) {
		if !validUsernameRe.MatchString(newUsername) {
			return "", errors.New("tên đăng nhập mới phải từ 2–32 ký tự (chỉ gồm chữ, số, ., _, -)")
		}
		newKey := strings.ToLower(newUsername)
		if _, exists := c.Users[newKey]; exists {
			return "", errors.New("tên đăng nhập mới đã tồn tại")
		}
		delete(c.Users, curKey)
		u.Username = newUsername
		c.Users[newKey] = u
		targetName = newUsername
	}

	u.PasswordHash = HashPassword(newPassword)
	u.TokenVersion++
	u.UpdatedAt = time.Now().Unix()

	if strings.EqualFold(currentUsername, c.Username) {
		c.Username = u.Username
		c.PasswordHash = u.PasswordHash
		_ = c.saveLocked()
	}

	if err := c.saveUsersLocked(); err != nil {
		return "", err
	}
	return targetName, nil
}
