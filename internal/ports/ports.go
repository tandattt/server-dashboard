package ports

import (
	"bufio"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type PortEntry struct {
	Protocol     string `json:"protocol"` // tcp, tcp6, udp, udp6
	LocalAddr    string `json:"localAddr"`
	Port         int    `json:"port"`
	Scope        string `json:"scope"` // "public", "local", "link"
	State        string `json:"state"`
	PID          int    `json:"pid"`
	Process      string `json:"process"`
	Command      string `json:"command"`
	AppName      string `json:"appName"`
	PublicDomain string `json:"publicDomain"`
}

type ConnectionSummary struct {
	ListeningTCP   int            `json:"listeningTcp"`
	ListeningUDP   int            `json:"listeningUdp"`
	PublicPorts    int            `json:"publicPorts"`
	LocalOnlyPorts int            `json:"localOnlyPorts"`
	TCPStates      map[string]int `json:"tcpStates"`
}

type PortHint struct {
	AppName      string
	PublicDomain string
}

type ProbeResult struct {
	Target     string `json:"target"`
	Reachable  bool   `json:"reachable"`
	LatencyMs  int64  `json:"latencyMs"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	ServerHdr  string `json:"serverHeader,omitempty"`
	Error      string `json:"error,omitempty"`
}

var wellKnownServices = map[int]string{
	22:    "OpenSSH Server",
	53:    "systemd-resolved DNS",
	80:    "Nginx HTTP Reverse Proxy",
	443:   "Nginx HTTPS Reverse Proxy",
	631:   "CUPS Print Server",
	3306:  "MySQL Database",
	3350:  "xrdp-sesman",
	3389:  "XRDP Remote Desktop",
	5353:  "Avahi mDNS",
	5432:  "PostgreSQL Database",
	21119: "RustDesk Remote Access",
	41641: "Tailscale WireGuard Mesh",
}

type inodeOwner struct {
	PID     int
	Process string
	Command string
}

func Scan(hints map[int]PortHint) ([]PortEntry, ConnectionSummary) {
	inodes := buildSocketInodeMap()
	summary := ConnectionSummary{
		TCPStates: make(map[string]int),
	}

	type dedupKey struct {
		proto string
		port  int
		addr  string
	}
	seen := make(map[dedupKey]bool)
	var list []PortEntry

	files := []struct {
		proto string
		path  string
		isTCP bool
		ipv6  bool
	}{
		{"tcp", "/proc/net/tcp", true, false},
		{"tcp6", "/proc/net/tcp6", true, true},
		{"udp", "/proc/net/udp", false, false},
		{"udp6", "/proc/net/udp6", false, true},
	}

	for _, src := range files {
		entries, states := parseProcNetFile(src.path, src.proto, src.isTCP, src.ipv6, inodes, hints)
		if src.isTCP {
			for st, cnt := range states {
				summary.TCPStates[st] += cnt
			}
		}
		for _, e := range entries {
			baseProto := "tcp"
			if !src.isTCP {
				baseProto = "udp"
			}
			k := dedupKey{proto: baseProto, port: e.Port, addr: normalizeBindKey(e.LocalAddr)}
			if seen[k] {
				continue
			}
			seen[k] = true
			list = append(list, e)
			if src.isTCP {
				summary.ListeningTCP++
			} else {
				summary.ListeningUDP++
			}
			if e.Scope == "public" {
				summary.PublicPorts++
			} else {
				summary.LocalOnlyPorts++
			}
		}
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].Port != list[j].Port {
			return list[i].Port < list[j].Port
		}
		return list[i].Protocol < list[j].Protocol
	})

	return list, summary
}

func normalizeBindKey(addr string) string {
	if addr == "0.0.0.0" || addr == "::" || addr == "*" {
		return "0.0.0.0"
	}
	if addr == "127.0.0.1" || addr == "::1" {
		return "127.0.0.1"
	}
	return addr
}

var tcpStateNames = map[string]string{
	"01": "ESTABLISHED",
	"02": "SYN_SENT",
	"03": "SYN_RECV",
	"04": "FIN_WAIT1",
	"05": "FIN_WAIT2",
	"06": "TIME_WAIT",
	"07": "CLOSE",
	"08": "CLOSE_WAIT",
	"09": "LAST_ACK",
	"0A": "LISTEN",
	"0B": "CLOSING",
}

func parseProcNetFile(path, proto string, isTCP, ipv6 bool, inodes map[string]inodeOwner, hints map[int]PortHint) ([]PortEntry, map[string]int) {
	states := make(map[string]int)
	f, err := os.Open(path)
	if err != nil {
		return nil, states
	}
	defer f.Close()

	var results []PortEntry
	scanner := bufio.NewScanner(f)
	lineNo := 0
	for scanner.Scan() {
		lineNo++
		if lineNo == 1 {
			continue
		}
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 {
			continue
		}
		stateHex := strings.ToUpper(fields[3])
		stateName := tcpStateNames[stateHex]
		if stateName == "" {
			stateName = "OTHER"
		}
		if isTCP {
			states[stateName]++
			if stateHex != "0A" { // Only LISTEN for listening ports list
				continue
			}
		} else {
			// For UDP, 07 is UNCONN (listening/bound datagram socket)
			if stateHex != "07" {
				continue
			}
			stateName = "UNCONN"
		}

		ipStr, port := parseHexAddrPort(fields[1], ipv6)
		if port == 0 {
			continue
		}
		inode := fields[9]
		owner := inodes[inode]

		scope := "local"
		if ipStr == "0.0.0.0" || ipStr == "::" {
			scope = "public"
		} else if !strings.HasPrefix(ipStr, "127.") && ipStr != "::1" {
			scope = "interface"
		}

		hint := hints[port]
		appName := hint.AppName
		if appName == "" {
			appName = wellKnownServices[port]
		}
		if appName == "" && owner.Process != "" {
			appName = owner.Process
		}

		results = append(results, PortEntry{
			Protocol:     proto,
			LocalAddr:    ipStr,
			Port:         port,
			Scope:        scope,
			State:        stateName,
			PID:          owner.PID,
			Process:      owner.Process,
			Command:      owner.Command,
			AppName:      appName,
			PublicDomain: hint.PublicDomain,
		})
	}
	return results, states
}

func parseHexAddrPort(raw string, ipv6 bool) (string, int) {
	parts := strings.Split(raw, ":")
	if len(parts) != 2 {
		return "", 0
	}
	port64, err := strconv.ParseInt(parts[1], 16, 32)
	if err != nil {
		return "", 0
	}
	b, err := hex.DecodeString(parts[0])
	if err != nil {
		return "", int(port64)
	}
	if !ipv6 && len(b) == 4 {
		ip := net.IPv4(b[3], b[2], b[1], b[0])
		return ip.String(), int(port64)
	}
	if ipv6 && len(b) == 16 {
		ip := make(net.IP, 16)
		for word := 0; word < 4; word++ {
			off := word * 4
			ip[off] = b[off+3]
			ip[off+1] = b[off+2]
			ip[off+2] = b[off+1]
			ip[off+3] = b[off]
		}
		// Check IPv4-mapped IPv6 (::ffff:a.b.c.d)
		if ip4 := ip.To4(); ip4 != nil && b[10] == 0xff && b[11] == 0xff {
			return ip4.String(), int(port64)
		}
		return ip.String(), int(port64)
	}
	return parts[0], int(port64)
}

func buildSocketInodeMap() map[string]inodeOwner {
	res := make(map[string]inodeOwner)
	procDirs, err := os.ReadDir("/proc")
	if err != nil {
		return res
	}
	for _, d := range procDirs {
		if !d.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(d.Name())
		if err != nil || pid <= 0 {
			continue
		}
		fdDir := filepath.Join("/proc", d.Name(), "fd")
		fds, err := os.ReadDir(fdDir)
		if err != nil {
			continue
		}
		var procLoaded bool
		var owner inodeOwner
		for _, fd := range fds {
			target, err := os.Readlink(filepath.Join(fdDir, fd.Name()))
			if err != nil {
				continue
			}
			var inode string
			if strings.HasPrefix(target, "socket:[") && strings.HasSuffix(target, "]") {
				inode = target[8 : len(target)-1]
			} else {
				continue
			}
			if !procLoaded {
				procLoaded = true
				commRaw, _ := os.ReadFile(filepath.Join("/proc", d.Name(), "comm"))
				cmdRaw, _ := os.ReadFile(filepath.Join("/proc", d.Name(), "cmdline"))
				cmdline := strings.TrimSpace(strings.ReplaceAll(string(cmdRaw), "\x00", " "))
				if len(cmdline) > 160 {
					cmdline = cmdline[:160] + "..."
				}
				owner = inodeOwner{
					PID:     pid,
					Process: strings.TrimSpace(string(commRaw)),
					Command: cmdline,
				}
			}
			if _, exists := res[inode]; !exists {
				res[inode] = owner
			}
		}
	}
	return res
}

func ProbeTarget(target string) ProbeResult {
	target = strings.TrimSpace(target)
	if target == "" {
		return ProbeResult{Target: target, Error: "empty target"}
	}

	// If full HTTP/HTTPS URL
	if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
		start := time.Now()
		client := &http.Client{Timeout: 3 * time.Second}
		resp, err := client.Get(target)
		lat := time.Since(start).Milliseconds()
		if err != nil {
			return ProbeResult{Target: target, Reachable: false, LatencyMs: lat, Error: err.Error()}
		}
		defer resp.Body.Close()
		return ProbeResult{
			Target:     target,
			Reachable:  true,
			LatencyMs:  lat,
			HTTPStatus: resp.StatusCode,
			ServerHdr:  resp.Header.Get("Server"),
		}
	}

	// If numeric port only, default to 127.0.0.1:<port>
	if _, err := strconv.Atoi(target); err == nil {
		target = "127.0.0.1:" + target
	} else if !strings.Contains(target, ":") {
		target = target + ":80"
	}

	start := time.Now()
	conn, err := net.DialTimeout("tcp", target, 2*time.Second)
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return ProbeResult{Target: target, Reachable: false, LatencyMs: lat, Error: err.Error()}
	}
	_ = conn.Close()

	res := ProbeResult{
		Target:    target,
		Reachable: true,
		LatencyMs: lat,
	}

	// Best-effort quick HTTP probe if local web port
	client := &http.Client{
		Timeout: 1500 * time.Millisecond,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	if resp, err := client.Get(fmt.Sprintf("http://%s/", target)); err == nil {
		res.HTTPStatus = resp.StatusCode
		res.ServerHdr = resp.Header.Get("Server")
		_ = resp.Body.Close()
	}
	return res
}
