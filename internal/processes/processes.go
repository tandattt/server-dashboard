package processes

import (
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type ProcessInfo struct {
	PID        int     `json:"pid"`
	PPID       int     `json:"ppid"`
	User       string  `json:"user"`
	Name       string  `json:"name"`
	State      string  `json:"state"`
	CPUPercent float64 `json:"cpuPercent"`
	MemPercent float64 `json:"memPercent"`
	RSSBytes   uint64  `json:"rssBytes"`
	Threads    int     `json:"threads"`
	UptimeSec  int64   `json:"uptimeSec"`
	Command    string  `json:"command"`
}

type procSample struct {
	cpuTicks uint64
	at       time.Time
}

type Manager struct {
	mu          sync.Mutex
	prevSamples map[int]procSample
	uidCache    map[uint32]string
	pageSize    uint64
	clockTicks  float64
}

func NewManager() *Manager {
	return &Manager{
		prevSamples: make(map[int]procSample),
		uidCache:    make(map[uint32]string),
		pageSize:    uint64(os.Getpagesize()),
		clockTicks:  100.0, // Standard USER_HZ on Linux x86_64
	}
}

func (m *Manager) List(search, sortBy string, limit int) []ProcessInfo {
	m.mu.Lock()
	defer m.mu.Unlock()

	memTotal := readMemTotalBytes()
	sysUptime := readSystemUptimeSec()
	now := time.Now()

	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}

	nextSamples := make(map[int]procSample, len(entries))
	var out []ProcessInfo
	searchLower := strings.ToLower(strings.TrimSpace(search))

	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 0 {
			continue
		}

		procDir := filepath.Join("/proc", e.Name())
		statRaw, err := os.ReadFile(filepath.Join(procDir, "stat"))
		if err != nil {
			continue
		}

		name, state, ppid, utime, stime, threads, startTicks, rssPages, ok := parseProcStat(string(statRaw))
		if !ok {
			continue
		}

		totalTicks := utime + stime
		nextSamples[pid] = procSample{cpuTicks: totalTicks, at: now}

		var cpuPct float64
		if prev, exists := m.prevSamples[pid]; exists {
			dt := now.Sub(prev.at).Seconds()
			if dt > 0.05 && totalTicks >= prev.cpuTicks {
				deltaSec := float64(totalTicks-prev.cpuTicks) / m.clockTicks
				cpuPct = (deltaSec / dt) * 100.0
			}
		}

		rssBytes := rssPages * m.pageSize
		var memPct float64
		if memTotal > 0 {
			memPct = (float64(rssBytes) / float64(memTotal)) * 100.0
		}

		var uid uint32
		if info, err := os.Stat(procDir); err == nil {
			if st, ok := info.Sys().(*syscall.Stat_t); ok {
				uid = st.Uid
			}
		}
		username := m.resolveUID(uid)

		cmdRaw, _ := os.ReadFile(filepath.Join(procDir, "cmdline"))
		cmd := strings.TrimSpace(strings.ReplaceAll(string(cmdRaw), "\x00", " "))
		if cmd == "" {
			cmd = "[" + name + "]"
		}

		if searchLower != "" {
			if !strings.Contains(strings.ToLower(name), searchLower) &&
				!strings.Contains(strings.ToLower(cmd), searchLower) &&
				!strings.Contains(strings.ToLower(username), searchLower) &&
				strconv.Itoa(pid) != searchLower {
				continue
			}
		}

		procStartSec := float64(startTicks) / m.clockTicks
		uptime := int64(sysUptime - procStartSec)
		if uptime < 0 {
			uptime = 0
		}

		if len(cmd) > 300 {
			cmd = cmd[:300] + "..."
		}

		out = append(out, ProcessInfo{
			PID:        pid,
			PPID:       ppid,
			User:       username,
			Name:       name,
			State:      humanProcState(state),
			CPUPercent: float64(int(cpuPct*10+0.5)) / 10.0,
			MemPercent: float64(int(memPct*10+0.5)) / 10.0,
			RSSBytes:   rssBytes,
			Threads:    threads,
			UptimeSec:  uptime,
			Command:    cmd,
		})
	}

	m.prevSamples = nextSamples

	switch sortBy {
	case "mem":
		sort.Slice(out, func(i, j int) bool { return out[i].RSSBytes > out[j].RSSBytes })
	case "pid":
		sort.Slice(out, func(i, j int) bool { return out[i].PID < out[j].PID })
	case "uptime":
		sort.Slice(out, func(i, j int) bool { return out[i].UptimeSec > out[j].UptimeSec })
	default: // cpu
		sort.Slice(out, func(i, j int) bool {
			if out[i].CPUPercent != out[j].CPUPercent {
				return out[i].CPUPercent > out[j].CPUPercent
			}
			return out[i].RSSBytes > out[j].RSSBytes
		})
	}

	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

func (m *Manager) SendSignal(pid int, sigName string) error {
	if pid <= 1 {
		return errors.New("không được phép gửi tín hiệu tới PID 1 (init/systemd)")
	}
	if pid == os.Getpid() {
		return errors.New("không thể tự tắt tiến trình Server Dashboard")
	}

	var sig syscall.Signal
	switch strings.ToUpper(strings.TrimSpace(sigName)) {
	case "SIGTERM", "TERM", "":
		sig = syscall.SIGTERM
	case "SIGKILL", "KILL":
		sig = syscall.SIGKILL
	case "SIGHUP", "HUP":
		sig = syscall.SIGHUP
	case "SIGSTOP", "STOP":
		sig = syscall.SIGSTOP
	case "SIGCONT", "CONT":
		sig = syscall.SIGCONT
	default:
		return fmt.Errorf("tín hiệu không hợp lệ: %s", sigName)
	}

	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Signal(sig)
}

func (m *Manager) resolveUID(uid uint32) string {
	if name, ok := m.uidCache[uid]; ok {
		return name
	}
	u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		name := strconv.FormatUint(uint64(uid), 10)
		m.uidCache[uid] = name
		return name
	}
	m.uidCache[uid] = u.Username
	return u.Username
}

func parseProcStat(line string) (name, state string, ppid int, utime, stime uint64, threads int, startTicks, rssPages uint64, ok bool) {
	lParen := strings.IndexByte(line, '(')
	rParen := strings.LastIndexByte(line, ')')
	if lParen < 0 || rParen <= lParen || rParen+2 >= len(line) {
		return
	}
	name = line[lParen+1 : rParen]
	rest := strings.Fields(line[rParen+2:])
	if len(rest) < 22 {
		return
	}
	state = rest[0]
	ppid, _ = strconv.Atoi(rest[1])
	utime, _ = strconv.ParseUint(rest[11], 10, 64)
	stime, _ = strconv.ParseUint(rest[12], 10, 64)
	threads, _ = strconv.Atoi(rest[17])
	startTicks, _ = strconv.ParseUint(rest[19], 10, 64)
	rssSigned, _ := strconv.ParseInt(rest[21], 10, 64)
	if rssSigned > 0 {
		rssPages = uint64(rssSigned)
	}
	ok = true
	return
}

func humanProcState(s string) string {
	switch s {
	case "R":
		return "Running"
	case "S":
		return "Sleeping"
	case "D":
		return "Disk Wait"
	case "Z":
		return "Zombie"
	case "T", "t":
		return "Stopped"
	case "I":
		return "Idle"
	default:
		return s
	}
}

func readMemTotalBytes() uint64 {
	raw, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "MemTotal:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				kb, _ := strconv.ParseUint(fields[1], 10, 64)
				return kb * 1024
			}
		}
	}
	return 0
}

func readSystemUptimeSec() float64 {
	raw, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(raw))
	if len(fields) > 0 {
		v, _ := strconv.ParseFloat(fields[0], 64)
		return v
	}
	return 0
}
