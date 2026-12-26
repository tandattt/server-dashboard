package screen

import (
	"bufio"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"

	"server-dashboard/internal/auth"
)

//go:embed helper.py
var embeddedHelperPy string

const (
	pktFrame = 1
	pktMeta  = 2
	pktError = 3
)

type MonitorInfo struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	RefreshHz float64 `json:"refreshHz"`
	X         int     `json:"x"`
	Y         int     `json:"y"`
	Scale     float64 `json:"scale"`
	Primary   bool    `json:"primary"`
}

type StreamMeta struct {
	Type          string        `json:"type"`
	Backend       string        `json:"backend"`
	Monitors      []MonitorInfo `json:"monitors"`
	ActiveMonitor string        `json:"activeMonitor"`
	LogicalWidth  int           `json:"logicalWidth"`
	LogicalHeight int           `json:"logicalHeight"`
	StreamWidth   int           `json:"streamWidth"`
	StreamHeight  int           `json:"streamHeight"`
	FPS           int           `json:"fps"`
	Quality       int           `json:"quality"`
	Scale         float64       `json:"scale"`
	Cursor        bool          `json:"cursor"`
	CanControl    bool          `json:"canControl"`
	Viewers       int           `json:"viewers"`
}

type subscriber struct {
	frameCh chan []byte
	eventCh chan []byte
}

type Manager struct {
	mu          sync.RWMutex
	writeMu     sync.Mutex
	cmd         *exec.Cmd
	stdin       io.WriteCloser
	running     bool
	stopTimer   *time.Timer
	httpLeaseTo time.Time

	subs        map[*subscriber]struct{}
	latestFrame []byte
	latestMeta  *StreamMeta
	lastErr     string
	frameReady  chan struct{}

	prefFPS     int
	prefQuality int
	prefScale   float64
	prefCursor  bool
	prefMonitor string
}

func NewManager() *Manager {
	return &Manager{
		subs:        make(map[*subscriber]struct{}),
		frameReady:  make(chan struct{}),
		prefFPS:     20,
		prefQuality: 70,
		prefScale:   0.75,
		prefCursor:  true,
	}
}

var wsUpgrader = websocket.Upgrader{
	ReadBufferSize:  8192,
	WriteBufferSize: 256 * 1024,
	CheckOrigin:     auth.CheckSameOrigin,
}

type desktopEnv struct {
	uid     uint32
	gid     uint32
	switchU bool
	env     []string
}

// resolveDesktopEnv finds the active graphical user session (Wayland/D-Bus/X11)
// so screen capture works both when NexusOps runs as the desktop user and when it runs as root.
func resolveDesktopEnv() desktopEnv {
	baseEnv := os.Environ()
	euid := os.Geteuid()

	if euid != 0 {
		runtimeDir := os.Getenv("XDG_RUNTIME_DIR")
		if runtimeDir == "" {
			runtimeDir = fmt.Sprintf("/run/user/%d", euid)
		}
		busAddr := os.Getenv("DBUS_SESSION_BUS_ADDRESS")
		if busAddr == "" {
			busAddr = fmt.Sprintf("unix:path=%s/bus", runtimeDir)
		}
		waylandDisp := os.Getenv("WAYLAND_DISPLAY")
		if waylandDisp == "" {
			if matches, _ := filepath.Glob(filepath.Join(runtimeDir, "wayland-*")); len(matches) > 0 {
				for _, m := range matches {
					if !strings.HasSuffix(m, ".lock") {
						waylandDisp = filepath.Base(m)
						break
					}
				}
			}
		}
		disp := os.Getenv("DISPLAY")
		if disp == "" {
			disp = ":0"
		}
		extra := append(baseEnv,
			"XDG_RUNTIME_DIR="+runtimeDir,
			"DBUS_SESSION_BUS_ADDRESS="+busAddr,
			"DISPLAY="+disp,
		)
		if waylandDisp != "" {
			extra = append(extra, "WAYLAND_DISPLAY="+waylandDisp)
		}
		return desktopEnv{env: extra}
	}

	// Running as root: locate active non-root user session under /run/user/<uid>
	entries, _ := os.ReadDir("/run/user")
	targetUID := -1
	for _, ent := range entries {
		if !ent.IsDir() {
			continue
		}
		id, err := strconv.Atoi(ent.Name())
		if err != nil || id < 1000 {
			continue
		}
		busSock := filepath.Join("/run/user", ent.Name(), "bus")
		if _, err := os.Stat(busSock); err == nil {
			targetUID = id
			break
		}
	}

	if targetUID < 1000 {
		return desktopEnv{env: append(baseEnv, "DISPLAY=:0")}
	}

	u, err := user.LookupId(strconv.Itoa(targetUID))
	if err != nil {
		return desktopEnv{env: append(baseEnv, "DISPLAY=:0")}
	}
	gid, _ := strconv.Atoi(u.Gid)
	runtimeDir := fmt.Sprintf("/run/user/%d", targetUID)
	waylandDisp := ""
	if matches, _ := filepath.Glob(filepath.Join(runtimeDir, "wayland-*")); len(matches) > 0 {
		for _, m := range matches {
			if !strings.HasSuffix(m, ".lock") {
				waylandDisp = filepath.Base(m)
				break
			}
		}
	}

	cleanEnv := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin",
		"HOME=" + u.HomeDir,
		"USER=" + u.Username,
		"LOGNAME=" + u.Username,
		"XDG_RUNTIME_DIR=" + runtimeDir,
		"DBUS_SESSION_BUS_ADDRESS=unix:path=" + runtimeDir + "/bus",
		"DISPLAY=:0",
	}
	if waylandDisp != "" {
		cleanEnv = append(cleanEnv,
			"WAYLAND_DISPLAY="+waylandDisp,
			"XDG_SESSION_TYPE=wayland",
		)
	}
	return desktopEnv{
		uid:     uint32(targetUID),
		gid:     uint32(gid),
		switchU: true,
		env:     cleanEnv,
	}
}

func (m *Manager) ensureStartedLocked() error {
	if m.stopTimer != nil {
		m.stopTimer.Stop()
		m.stopTimer = nil
	}
	if m.running && m.cmd != nil {
		return nil
	}

	pyBin, err := exec.LookPath("python3")
	if err != nil {
		return errors.New("không tìm thấy python3 để chạy bộ xử lý stream màn hình")
	}

	denv := resolveDesktopEnv()
	curVal := "0"
	if m.prefCursor {
		curVal = "1"
	}
	cmd := exec.Command(pyBin, "-u", "-c", embeddedHelperPy)
	cmd.Env = append(denv.env,
		fmt.Sprintf("NEXUS_SCREEN_FPS=%d", m.prefFPS),
		fmt.Sprintf("NEXUS_SCREEN_QUALITY=%d", m.prefQuality),
		fmt.Sprintf("NEXUS_SCREEN_SCALE=%.2f", m.prefScale),
		"NEXUS_SCREEN_CURSOR="+curVal,
		"NEXUS_SCREEN_MONITOR="+m.prefMonitor,
	)
	if denv.switchU {
		cmd.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{
				Uid: denv.uid,
				Gid: denv.gid,
			},
		}
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("không thể khởi chạy screen helper: %w", err)
	}

	m.cmd = cmd
	m.stdin = stdin
	m.running = true
	m.lastErr = ""
	m.frameReady = make(chan struct{})

	go m.readStdoutLoop(cmd, stdout)
	go m.drainStderrLoop(stderr)
	return nil
}

func (m *Manager) drainStderrLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		// Drain stderr quietly so pipe never blocks
		_ = sc.Text()
	}
}

func (m *Manager) readStdoutLoop(cmd *exec.Cmd, r io.Reader) {
	br := bufio.NewReaderSize(r, 256*1024)
	hdr := make([]byte, 7)
	firstFrameSignaled := false

	defer func() {
		_ = cmd.Wait()
		m.mu.Lock()
		if m.cmd == cmd {
			m.running = false
			m.cmd = nil
			m.stdin = nil
			if !firstFrameSignaled {
				close(m.frameReady)
				firstFrameSignaled = true
			}
			hasActive := len(m.subs) > 0 || time.Now().Before(m.httpLeaseTo)
			if hasActive {
				// Auto-recover after brief delay if viewers are still connected
				go func() {
					time.Sleep(800 * time.Millisecond)
					m.mu.Lock()
					defer m.mu.Unlock()
					if len(m.subs) > 0 || time.Now().Before(m.httpLeaseTo) {
						_ = m.ensureStartedLocked()
					}
				}()
			}
		}
		m.mu.Unlock()
	}()

	for {
		// Resync to magic bytes 'N', 'X'
		b0, err := br.ReadByte()
		if err != nil {
			return
		}
		if b0 != 'N' {
			continue
		}
		b1, err := br.ReadByte()
		if err != nil {
			return
		}
		if b1 != 'X' {
			continue
		}
		if _, err := io.ReadFull(br, hdr[2:7]); err != nil {
			return
		}

		pktType := hdr[2]
		length := binary.BigEndian.Uint32(hdr[3:7])
		if length == 0 || length > 16*1024*1024 {
			continue
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(br, payload); err != nil {
			return
		}

		switch pktType {
		case pktFrame:
			m.mu.Lock()
			m.latestFrame = payload
			if !firstFrameSignaled {
				close(m.frameReady)
				firstFrameSignaled = true
			}
			for sub := range m.subs {
				// Non-blocking latest-frame ring of size 1: drop stale queued frame on slow WAN links
				select {
				case sub.frameCh <- payload:
				default:
					select {
					case <-sub.frameCh:
					default:
					}
					select {
					case sub.frameCh <- payload:
					default:
					}
				}
			}
			m.mu.Unlock()

		case pktMeta:
			var meta StreamMeta
			if json.Unmarshal(payload, &meta) == nil {
				m.mu.Lock()
				meta.Viewers = len(m.subs)
				m.latestMeta = &meta
				outRaw, _ := json.Marshal(meta)
				for sub := range m.subs {
					select {
					case sub.eventCh <- outRaw:
					default:
					}
				}
				m.mu.Unlock()
			}

		case pktError:
			var errObj struct {
				Message string `json:"message"`
			}
			if json.Unmarshal(payload, &errObj) == nil && errObj.Message != "" {
				m.mu.Lock()
				m.lastErr = errObj.Message
				for sub := range m.subs {
					select {
					case sub.eventCh <- payload:
					default:
					}
				}
				m.mu.Unlock()
			}
		}
	}
}

func (m *Manager) stopNowLocked() (io.WriteCloser, *exec.Cmd) {
	if m.stopTimer != nil {
		m.stopTimer.Stop()
		m.stopTimer = nil
	}
	stdin := m.stdin
	cmd := m.cmd
	m.running = false
	m.stdin = nil
	m.cmd = nil
	m.latestFrame = nil
	m.httpLeaseTo = time.Time{}
	return stdin, cmd
}

func (m *Manager) terminateProcess(stdin io.WriteCloser, cmd *exec.Cmd) {
	if stdin != nil {
		m.writeMu.Lock()
		_, _ = stdin.Write([]byte(`{"type":"quit"}` + "\n"))
		_ = stdin.Close()
		m.writeMu.Unlock()
	}
	if cmd != nil && cmd.Process != nil {
		go func(p *os.Process) {
			time.Sleep(800 * time.Millisecond)
			_ = p.Kill()
		}(cmd.Process)
	}
}

func (m *Manager) scheduleIdleStopLocked() {
	if len(m.subs) > 0 || time.Now().Before(m.httpLeaseTo) {
		return
	}
	if m.stopTimer != nil {
		m.stopTimer.Stop()
	}
	m.stopTimer = time.AfterFunc(1500*time.Millisecond, func() {
		m.mu.Lock()
		if len(m.subs) > 0 || time.Now().Before(m.httpLeaseTo) || !m.running {
			m.mu.Unlock()
			return
		}
		stdin, cmd := m.stopNowLocked()
		m.mu.Unlock()
		m.terminateProcess(stdin, cmd)
	})
}

func (m *Manager) broadcastViewerCountLocked() {
	if m.latestMeta == nil {
		return
	}
	m.latestMeta.Viewers = len(m.subs)
	raw, err := json.Marshal(m.latestMeta)
	if err != nil {
		return
	}
	for sub := range m.subs {
		select {
		case sub.eventCh <- raw:
		default:
		}
	}
}

func (m *Manager) SendCommand(rawJSON []byte) error {
	// Update persisted preferences if this is a config command
	var cfgCheck struct {
		Type    string   `json:"type"`
		FPS     int      `json:"fps"`
		Quality int      `json:"quality"`
		Scale   float64  `json:"scale"`
		Cursor  *bool    `json:"cursor"`
		Monitor string   `json:"monitor"`
	}
	if json.Unmarshal(rawJSON, &cfgCheck) == nil && cfgCheck.Type == "config" {
		m.mu.Lock()
		if cfgCheck.FPS >= 5 && cfgCheck.FPS <= 60 {
			m.prefFPS = cfgCheck.FPS
		}
		if cfgCheck.Quality >= 20 && cfgCheck.Quality <= 95 {
			m.prefQuality = cfgCheck.Quality
		}
		if cfgCheck.Scale >= 0.35 && cfgCheck.Scale <= 1.0 {
			m.prefScale = cfgCheck.Scale
		}
		if cfgCheck.Cursor != nil {
			m.prefCursor = *cfgCheck.Cursor
		}
		if cfgCheck.Monitor != "" {
			m.prefMonitor = cfgCheck.Monitor
		}
		m.mu.Unlock()
	}

	m.mu.RLock()
	stdin := m.stdin
	running := m.running
	m.mu.RUnlock()

	if !running || stdin == nil {
		return errors.New("stream màn hình hiện chưa kích hoạt")
	}

	// Ensure single-line JSON command
	line := strings.TrimSpace(string(rawJSON))
	if strings.ContainsAny(line, "\r\n") {
		var generic map[string]any
		if err := json.Unmarshal(rawJSON, &generic); err != nil {
			return err
		}
		clean, err := json.Marshal(generic)
		if err != nil {
			return err
		}
		line = string(clean)
	}

	m.writeMu.Lock()
	_, err := stdin.Write([]byte(line + "\n"))
	m.writeMu.Unlock()
	return err
}

// CheckDisplayAvailability checks whether the host has an active graphical display
// (Wayland/X11 session and, if DRM connectors exist, at least one connected monitor).
func CheckDisplayAvailability() (bool, string) {
	hasWayland := false
	if euid := os.Geteuid(); euid != 0 {
		runtimeDir := os.Getenv("XDG_RUNTIME_DIR")
		if runtimeDir == "" {
			runtimeDir = fmt.Sprintf("/run/user/%d", euid)
		}
		if matches, _ := filepath.Glob(filepath.Join(runtimeDir, "wayland-*")); len(matches) > 0 {
			for _, m := range matches {
				if !strings.HasSuffix(m, ".lock") {
					hasWayland = true
					break
				}
			}
		}
	} else {
		if matches, _ := filepath.Glob("/run/user/*/wayland-*"); len(matches) > 0 {
			for _, m := range matches {
				if !strings.HasSuffix(m, ".lock") {
					hasWayland = true
					break
				}
			}
		}
	}

	hasX11 := false
	if matches, _ := filepath.Glob("/tmp/.X11-unix/X*"); len(matches) > 0 {
		hasX11 = true
	}

	if !hasWayland && !hasX11 {
		return false, "Máy chủ không có giao diện đồ họa (Headless — không phát hiện phiên Wayland hay X11)"
	}

	// If physical DRM connectors exist on the host, ensure at least one display is connected.
	drmStatuses, _ := filepath.Glob("/sys/class/drm/card*-*/status")
	if len(drmStatuses) > 0 {
		anyConnected := false
		for _, p := range drmStatuses {
			if raw, err := os.ReadFile(p); err == nil {
				if strings.EqualFold(strings.TrimSpace(string(raw)), "connected") {
					anyConnected = true
					break
				}
			}
		}
		if !anyConnected {
			return false, "Không phát hiện màn hình nào đang kết nối (tất cả cổng HDMI / DP / eDP đều đang ngắt)"
		}
	}

	return true, ""
}

func (m *Manager) Status() map[string]any {
	avail, reason := CheckDisplayAvailability()
	m.mu.RLock()
	defer m.mu.RUnlock()
	return map[string]any{
		"running":          m.running,
		"viewers":          len(m.subs),
		"meta":             m.latestMeta,
		"lastError":        m.lastErr,
		"displayAvailable": avail,
		"displayReason":    reason,
	}
}

// GetSnapshotFrame ensures the stream is active (extending a 5s HTTP lease for polling/desktop clients)
// and returns the latest JPEG frame + metadata.
func (m *Manager) GetSnapshotFrame(timeout time.Duration) ([]byte, *StreamMeta, error) {
	m.mu.Lock()
	m.httpLeaseTo = time.Now().Add(5 * time.Second)
	if err := m.ensureStartedLocked(); err != nil {
		m.mu.Unlock()
		return nil, nil, err
	}
	frame := m.latestFrame
	meta := m.latestMeta
	readyCh := m.frameReady
	m.scheduleHttpLeaseCheckLocked()
	m.mu.Unlock()

	if len(frame) > 0 {
		return frame, meta, nil
	}

	select {
	case <-readyCh:
	case <-time.After(timeout):
		return nil, nil, errors.New("quá thời gian chờ khung hình đầu tiên từ màn hình")
	}

	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.latestFrame) == 0 {
		if m.lastErr != "" {
			return nil, nil, errors.New(m.lastErr)
		}
		return nil, nil, errors.New("chưa nhận được dữ liệu hình ảnh từ màn hình")
	}
	return m.latestFrame, m.latestMeta, nil
}

func (m *Manager) scheduleHttpLeaseCheckLocked() {
	time.AfterFunc(5500*time.Millisecond, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if len(m.subs) == 0 && time.Now().After(m.httpLeaseTo) {
			m.scheduleIdleStopLocked()
		}
	})
}

func (m *Manager) ServeWS(w http.ResponseWriter, r *http.Request, canControl bool) {
	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	sub := &subscriber{
		frameCh: make(chan []byte, 1),
		eventCh: make(chan []byte, 8),
	}

	m.mu.Lock()
	m.subs[sub] = struct{}{}
	startErr := m.ensureStartedLocked()
	initFrame := m.latestFrame
	var initMeta []byte
	if m.latestMeta != nil {
		m.latestMeta.Viewers = len(m.subs)
		initMeta, _ = json.Marshal(m.latestMeta)
	}
	m.broadcastViewerCountLocked()
	m.mu.Unlock()

	if startErr != nil {
		errPayload, _ := json.Marshal(map[string]string{
			"type":    "error",
			"message": startErr.Error(),
		})
		_ = conn.WriteMessage(websocket.TextMessage, errPayload)
		m.mu.Lock()
		delete(m.subs, sub)
		m.scheduleIdleStopLocked()
		m.mu.Unlock()
		return
	}

	defer func() {
		// Release any held keys/buttons for safety on disconnect
		_ = m.SendCommand([]byte(`{"type":"release_all"}`))
		m.mu.Lock()
		delete(m.subs, sub)
		m.broadcastViewerCountLocked()
		m.scheduleIdleStopLocked()
		m.mu.Unlock()
	}()

	// Apply optional initial query parameters if requested
	qFps, _ := strconv.Atoi(r.URL.Query().Get("fps"))
	qQual, _ := strconv.Atoi(r.URL.Query().Get("quality"))
	qScale, _ := strconv.ParseFloat(r.URL.Query().Get("scale"), 64)
	if qFps > 0 || qQual > 0 || qScale > 0 {
		cfgMsg := map[string]any{"type": "config"}
		if qFps > 0 {
			cfgMsg["fps"] = qFps
		}
		if qQual > 0 {
			cfgMsg["quality"] = qQual
		}
		if qScale > 0 {
			cfgMsg["scale"] = qScale
		}
		if rawCfg, err := json.Marshal(cfgMsg); err == nil {
			_ = m.SendCommand(rawCfg)
		}
	}

	var wsWriteMu sync.Mutex
	writeWS := func(msgType int, data []byte) error {
		wsWriteMu.Lock()
		defer wsWriteMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(6 * time.Second))
		return conn.WriteMessage(msgType, data)
	}

	if len(initMeta) > 0 {
		_ = writeWS(websocket.TextMessage, initMeta)
	}

	ackCh := make(chan struct{}, 8)
	inFlight := 0
	clientSupportsAck := false
	if len(initFrame) > 0 {
		if writeWS(websocket.BinaryMessage, initFrame) == nil {
			inFlight = 1
		}
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			msgType, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			if msgType != websocket.TextMessage || len(data) == 0 {
				continue
			}
			var peek struct {
				Type string `json:"type"`
				TS   int64  `json:"ts"`
			}
			if json.Unmarshal(data, &peek) != nil || peek.Type == "" {
				continue
			}
			if peek.Type == "ack" {
				select {
				case ackCh <- struct{}{}:
				default:
				}
				continue
			}
			if peek.Type == "ping" {
				pong, _ := json.Marshal(map[string]any{"type": "pong", "ts": peek.TS})
				_ = writeWS(websocket.TextMessage, pong)
				continue
			}
			if !canControl {
				continue
			}
			_ = m.SendCommand(data)
		}
	}()

	// Backpressure: allow up to 3 frames in-flight identically for both direct and Center connections
	// so the pipe stays full (high FPS) without ever accumulating multi-second bufferbloat.
	const maxInFlight = 3
	fallback := time.NewTimer(time.Hour)
	if !fallback.Stop() {
		select {
		case <-fallback.C:
		default:
		}
	}
	defer fallback.Stop()

	for {
		var frameCh <-chan []byte
		if inFlight < maxInFlight {
			frameCh = sub.frameCh
		}
		select {
		case <-done:
			return
		case <-ackCh:
			clientSupportsAck = true
			if inFlight > 0 {
				inFlight--
			}
		case <-fallback.C:
			if !clientSupportsAck {
				inFlight = 0
			}
		case ev := <-sub.eventCh:
			if err := writeWS(websocket.TextMessage, ev); err != nil {
				return
			}
		case frame := <-frameCh:
			if err := writeWS(websocket.BinaryMessage, frame); err != nil {
				return
			}
			inFlight++
			if !clientSupportsAck && inFlight >= maxInFlight {
				if !fallback.Stop() {
					select {
					case <-fallback.C:
					default:
					}
				}
				fallback.Reset(2500 * time.Millisecond)
			}
		}
	}
}
