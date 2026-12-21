package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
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
}

var validUnitName = regexp.MustCompile(`^[A-Za-z0-9@_.:-]+\.service$`)

func List(search string, onlyFeatured bool) ([]ServiceUnit, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "systemctl", "list-units", "--type=service", "--all", "--no-pager", "--output=json")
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
				}
				units = append(units, u)
			}
		}
	}

	// Fallback text parser if JSON output wasn't supported
	if len(units) == 0 {
		cmdTxt := exec.CommandContext(ctx, "systemctl", "list-units", "--type=service", "--all", "--no-pager", "--no-legend")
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
	if !strings.HasSuffix(unit, ".service") {
		unit += ".service"
	}
	if !validUnitName.MatchString(unit) {
		return errors.New("tên systemd unit không hợp lệ")
	}
	switch action {
	case "start", "stop", "restart", "reload":
	default:
		return errors.New("hành động không hợp lệ: " + action)
	}

	if os.Geteuid() != 0 {
		return fmt.Errorf("cần quyền root để thực thi 'systemctl %s %s' (hãy cài Dashboard làm systemd service hoặc chạy với sudo)", action, unit)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", action, unit)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func Logs(unit string, lines int) (string, error) {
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
	cmd := exec.CommandContext(ctx, "journalctl", "-u", unit, "-n", fmt.Sprintf("%d", lines), "--no-pager")
	out, err := cmd.CombinedOutput()
	if err != nil && len(out) == 0 {
		return "", err
	}
	return string(out), nil
}
