package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type ServiceUnit struct {
	Unit        string `json:"unit"`
	Load        string `json:"load"`
	Active      string `json:"active"`
	Sub         string `json:"sub"`
	Description string `json:"description"`
	Featured    bool   `json:"featured"`
	Scope       string `json:"scope,omitempty"`
}

var featuredUnits = map[string]bool{
	"cloudflared.service":         true,
	"nginx.service":               true,
	"snap.docker.dockerd.service": true,
	"frpc.service":                true,
	"ssh.service":                 true,
	"tailscaled.service":          true,
	"rustdesk.service":            true,
	"xrdp.service":                true,
	"cron.service":                true,
	"systemd-oomd.service":        true,
	"server-dashboard.service":    true,
	"dsh-web.service":             true,
}

var validUnitName = regexp.MustCompile(`^[A-Za-z0-9@_.:-]+\.service$`)

func normalizeScope(scope string) string {
	if strings.ToLower(strings.TrimSpace(scope)) == "user" {
		return "user"
	}
	return "system"
}

func systemctlArgs(scope string, args ...string) []string {
	if normalizeScope(scope) == "user" {
		return append([]string{"--user"}, args...)
	}
	return args
}

func List(search string, onlyFeatured bool) ([]ServiceUnit, error) {
	return ListScope("system", search, onlyFeatured)
}

func ListScope(scope, search string, onlyFeatured bool) ([]ServiceUnit, error) {
	scope = normalizeScope(scope)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "systemctl", systemctlArgs(scope, "list-units", "--type=service", "--all", "--no-pager", "--output=json")...)
	raw, err := cmd.Output()
	var units []ServiceUnit

	if err == nil {
		var parsed []struct {
			Unit        string `json:"unit"`
			Load        string `json:"load"`
			Active      string `json:"active"`
			Sub         string `json:"sub"`
			Description string `json:"description"`
		}
		if json.Unmarshal(raw, &parsed) == nil {
			for _, p := range parsed {
				u := ServiceUnit{
					Unit:        p.Unit,
					Load:        p.Load,
					Active:      p.Active,
					Sub:         p.Sub,
					Description: p.Description,
					Featured:    featuredUnits[p.Unit],
					Scope:       scope,
				}
				units = append(units, u)
			}
		}
	}

	// Fallback text parser if JSON output wasn't supported
	if len(units) == 0 {
		cmdTxt := exec.CommandContext(ctx, "systemctl", systemctlArgs(scope, "list-units", "--type=service", "--all", "--no-pager", "--no-legend")...)
		txtRaw, errTxt := cmdTxt.Output()
		if errTxt != nil {
			return nil, errTxt
		}
		for _, ln := range strings.Split(string(txtRaw), "\n") {
			ln = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(ln), "●"))
			fields := strings.Fields(ln)
			if len(fields) < 4 {
				continue
			}
			desc := ""
			if len(fields) > 4 {
				desc = strings.Join(fields[4:], " ")
			}
			units = append(units, ServiceUnit{
				Unit:        fields[0],
				Load:        fields[1],
				Active:      fields[2],
				Sub:         fields[3],
				Description: desc,
				Featured:    featuredUnits[fields[0]],
				Scope:       scope,
			})
		}
	}

	q := strings.ToLower(strings.TrimSpace(search))
	var filtered []ServiceUnit
	for _, u := range units {
		if onlyFeatured && !u.Featured {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(u.Unit), q) && !strings.Contains(strings.ToLower(u.Description), q) {
			continue
		}
		filtered = append(filtered, u)
	}

	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].Featured != filtered[j].Featured {
			return filtered[i].Featured
		}
		if (filtered[i].Active == "active") != (filtered[j].Active == "active") {
			return filtered[i].Active == "active"
		}
		return filtered[i].Unit < filtered[j].Unit
	})

	return filtered, nil
}

func Control(unit, action string) error {
	return ControlScope("system", unit, action)
}

func ControlScope(scope, unit, action string) error {
	scope = normalizeScope(scope)
	if !strings.HasSuffix(unit, ".service") {
		unit += ".service"
	}
	if !validUnitName.MatchString(unit) {
		return errors.New("tên systemd unit không hợp lệ")
	}
	switch action {
	case "start", "stop", "restart", "reload", "enable", "disable":
	default:
		return errors.New("hành động không hợp lệ: " + action)
	}

	if scope == "system" && os.Geteuid() != 0 {
		return fmt.Errorf("cần quyền root để thực thi 'systemctl %s %s' (hãy cài Dashboard làm systemd service hoặc chạy với sudo)", action, unit)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", systemctlArgs(scope, action, unit)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func Logs(unit string, lines int) (string, error) {
	return LogsScope("system", unit, lines)
}

func LogsScope(scope, unit string, lines int) (string, error) {
	scope = normalizeScope(scope)
	if !strings.HasSuffix(unit, ".service") {
		unit += ".service"
	}
	if !validUnitName.MatchString(unit) {
		return "", errors.New("tên systemd unit không hợp lệ")
	}
	if lines <= 0 || lines > 1000 {
		lines = 150
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	args := []string{"-u", unit, "-n", fmt.Sprintf("%d", lines), "--no-pager"}
	if scope == "user" {
		args = append([]string{"--user"}, args...)
	}
	cmd := exec.CommandContext(ctx, "journalctl", args...)
	out, err := cmd.CombinedOutput()
	if err != nil && len(out) == 0 {
		return "", err
	}
	return string(out), nil
}

type CreateUserServiceRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	ExecStart   string `json:"execStart"`
	WorkingDir  string `json:"workingDir"`
	Environment string `json:"environment"`
	EnableNow   bool   `json:"enableNow"`
}

func CreateUserService(req CreateUserServiceRequest) (string, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return "", errors.New("tên dịch vụ không được để trống")
	}
	if !strings.HasSuffix(name, ".service") {
		name += ".service"
	}
	if !validUnitName.MatchString(name) {
		return "", errors.New("tên dịch vụ không hợp lệ (chỉ dùng chữ, số, -, _, .)")
	}
	execStart := strings.TrimSpace(req.ExecStart)
	if execStart == "" {
		return "", errors.New("lệnh chạy (ExecStart) không được để trống")
	}
	desc := strings.TrimSpace(req.Description)
	if desc == "" {
		desc = strings.TrimSuffix(name, ".service")
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, ".config", "systemd", "user")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}

	var b strings.Builder
	b.WriteString("[Unit]\n")
	b.WriteString("Description=" + desc + "\n")
	b.WriteString("After=network.target\n\n")
	b.WriteString("[Service]\n")
	b.WriteString("ExecStart=" + execStart + "\n")
	if wd := strings.TrimSpace(req.WorkingDir); wd != "" {
		b.WriteString("WorkingDirectory=" + wd + "\n")
	}
	b.WriteString("Restart=always\n")
	b.WriteString("RestartSec=5\n")
	for _, ln := range strings.Split(req.Environment, "\n") {
		ln = strings.TrimSpace(ln)
		if ln != "" && strings.Contains(ln, "=") {
			b.WriteString("Environment=" + ln + "\n")
		}
	}
	b.WriteString("\n[Install]\n")
	b.WriteString("WantedBy=default.target\n")

	unitPath := filepath.Join(dir, name)
	if err := os.WriteFile(unitPath, []byte(b.String()), 0644); err != nil {
		return "", err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, "systemctl", "--user", "daemon-reload").CombinedOutput(); err != nil {
		return name, fmt.Errorf("daemon-reload thất bại: %v: %s", err, strings.TrimSpace(string(out)))
	}
	if req.EnableNow {
		if out, err := exec.CommandContext(ctx, "systemctl", "--user", "enable", "--now", name).CombinedOutput(); err != nil {
			return name, fmt.Errorf("enable --now thất bại: %v: %s", err, strings.TrimSpace(string(out)))
		}
	}
	return name, nil
}
