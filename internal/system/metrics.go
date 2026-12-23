package system

import (
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"
)

type ThermalReading struct {
	Zone  string  `json:"zone"`
	Label string  `json:"label"`
	TempC float64 `json:"tempC"`
}

type PowerInfo struct {
	ACOnline       bool   `json:"acOnline"`
	HasBattery     bool   `json:"hasBattery"`
	BatteryPercent int    `json:"batteryPercent"`
	BatteryStatus  string `json:"batteryStatus"`
}

type DiskStat struct {
	Device      string  `json:"device"`
	Mountpoint  string  `json:"mountpoint"`
	Fstype      string  `json:"fstype"`
	Total       uint64  `json:"total"`
	Used        uint64  `json:"used"`
	Free        uint64  `json:"free"`
	UsedPercent float64 `json:"usedPercent"`
}

type NetInterfaceStat struct {
	Name        string   `json:"name"`
	Addresses   []string `json:"addresses"`
	MAC         string   `json:"mac"`
	MTU         int      `json:"mtu"`
	IsUp        bool     `json:"isUp"`
	BytesSent   uint64   `json:"bytesSent"`
	BytesRecv   uint64   `json:"bytesRecv"`
	PacketsSent uint64   `json:"packetsSent"`
	PacketsRecv uint64   `json:"packetsRecv"`
	TxBytesSec  float64  `json:"txBytesSec"`
	RxBytesSec  float64  `json:"rxBytesSec"`
}

type AlertItem struct {
	Severity string `json:"severity"` // "critical", "warning", "info"
	Category string `json:"category"`
	Message  string `json:"message"`
}

type HistoryPoint struct {
	Timestamp   int64   `json:"ts"`
	CPUPercent  float64 `json:"cpu"`
	MemPercent  float64 `json:"mem"`
	SwapPercent float64 `json:"swap"`
	MaxTempC    float64 `json:"temp"`
	NetRxSec    float64 `json:"netRx"`
	NetTxSec    float64 `json:"netTx"`
	DiskReadSec float64 `json:"diskRead"`
	DiskWrSec   float64 `json:"diskWrite"`
	Load1       float64 `json:"load1"`
}

type Snapshot struct {
	Timestamp    int64   `json:"timestamp"`
	Hostname     string  `json:"hostname"`
	OS           string  `json:"os"`
	Platform     string  `json:"platform"`
	Kernel       string  `json:"kernel"`
	Arch         string  `json:"arch"`
	UptimeSec    uint64  `json:"uptimeSec"`
	BootTime     uint64  `json:"bootTime"`
	ProcessCount uint64  `json:"processCount"`
	IsRoot       bool    `json:"isRoot"`
	CurrentUser  string  `json:"currentUser"`

	CPUModel    string    `json:"cpuModel"`
	CPUCores    int       `json:"cpuCores"`
	CPUMhz      float64   `json:"cpuMhz"`
	CPUPercent  float64   `json:"cpuPercent"`
	PerCore     []float64 `json:"perCore"`
	Load1       float64   `json:"load1"`
	Load5       float64   `json:"load5"`
	Load15      float64   `json:"load15"`

	MemTotal       uint64  `json:"memTotal"`
	MemUsed        uint64  `json:"memUsed"`
	MemAvailable   uint64  `json:"memAvailable"`
	MemFree        uint64  `json:"memFree"`
	MemBuffers     uint64  `json:"memBuffers"`
	MemCached      uint64  `json:"memCached"`
	MemPercent     float64 `json:"memPercent"`
	SwapTotal      uint64  `json:"swapTotal"`
	SwapUsed       uint64  `json:"swapUsed"`
	SwapFree       uint64  `json:"swapFree"`
	SwapPercent    float64 `json:"swapPercent"`

	MemoryHardware *MemoryHardware `json:"memoryHardware,omitempty"`
	Drives         []DriveInfo     `json:"drives,omitempty"`

	DiskReadSec  float64            `json:"diskReadSec"`
	DiskWriteSec float64            `json:"diskWriteSec"`
	TotalNetRx   float64            `json:"totalNetRxSec"`
	TotalNetTx   float64            `json:"totalNetTxSec"`
	Thermals     []ThermalReading   `json:"thermals"`
	MaxTempC     float64            `json:"maxTempC"`
	Power        PowerInfo          `json:"power"`
	Disks        []DiskStat         `json:"disks"`
	Interfaces   []NetInterfaceStat `json:"interfaces"`
	Alerts       []AlertItem        `json:"alerts"`
}

type Collector struct {
	mu          sync.RWMutex
	latest      Snapshot
	history     []HistoryPoint
	maxHistory  int
	subscribers map[chan Snapshot]struct{}
	subMu       sync.Mutex

	prevCPUTimes []cpu.TimesStat
	prevNetIO    map[string]gnet.IOCountersStat
	prevDiskRead uint64
	prevDiskWr   uint64
	prevSampleAt time.Time
	cpuModel     string

	memoryHardware *MemoryHardware
}

func NewCollector() *Collector {
	c := &Collector{
		maxHistory:  120,
		subscribers: make(map[chan Snapshot]struct{}),
		prevNetIO:   make(map[string]gnet.IOCountersStat),
	}
	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		c.cpuModel = strings.TrimSpace(infos[0].ModelName)
	}
	if c.cpuModel == "" {
		c.cpuModel = runtime.GOARCH + " CPU"
	}
	c.memoryHardware = readMemoryHardware()
	c.sample()
	return c
}

// RefreshMemoryHardware re-checks BIOS/DMI RAM info if not yet cached (e.g. right after
// granting NOPASSWD dmidecode permission) so Overview updates immediately without restart.
func (c *Collector) RefreshMemoryHardware() bool {
	c.mu.RLock()
	has := c.memoryHardware != nil
	c.mu.RUnlock()
	if has {
		return true
	}
	hw := readMemoryHardware()
	if hw == nil {
		return false
	}
	c.mu.Lock()
	c.memoryHardware = hw
	c.latest.MemoryHardware = hw
	c.mu.Unlock()
	return true
}

func (c *Collector) Start(interval time.Duration) {
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for range ticker.C {
			snap := c.sample()
			c.broadcast(snap)
		}
	}()
}

func (c *Collector) Latest() Snapshot {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.latest
}

func (c *Collector) History() []HistoryPoint {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]HistoryPoint, len(c.history))
	copy(out, c.history)
	return out
}

func (c *Collector) Subscribe() chan Snapshot {
	ch := make(chan Snapshot, 4)
	c.subMu.Lock()
	c.subscribers[ch] = struct{}{}
	c.subMu.Unlock()
	return ch
}

func (c *Collector) Unsubscribe(ch chan Snapshot) {
	c.subMu.Lock()
	delete(c.subscribers, ch)
	c.subMu.Unlock()
	close(ch)
}

func (c *Collector) broadcast(snap Snapshot) {
	c.subMu.Lock()
	defer c.subMu.Unlock()
	for ch := range c.subscribers {
		select {
		case ch <- snap:
		default:
		}
	}
}

func cpuTotalBusy(t cpu.TimesStat) (total, busy float64) {
	busy = t.User + t.System + t.Nice + t.Irq + t.Softirq + t.Steal
	total = busy + t.Idle + t.Iowait
	return total, busy
}

func (c *Collector) sample() Snapshot {
	now := time.Now()
	dt := now.Sub(c.prevSampleAt).Seconds()
	if dt <= 0 {
		dt = 1
	}

	var snap Snapshot
	snap.Timestamp = now.UnixMilli()
	snap.CPUModel = c.cpuModel
	c.mu.RLock()
	snap.MemoryHardware = c.memoryHardware
	c.mu.RUnlock()
	snap.CPUCores = runtime.NumCPU()
	snap.IsRoot = os.Geteuid() == 0
	snap.CurrentUser = os.Getenv("USER")
	if snap.CurrentUser == "" {
		if snap.IsRoot {
			snap.CurrentUser = "root"
		} else {
			snap.CurrentUser = "uid:" + strconv.Itoa(os.Geteuid())
		}
	}

	if hi, err := host.Info(); err == nil && hi != nil {
		snap.Hostname = hi.Hostname
		snap.OS = hi.OS
		snap.Platform = strings.TrimSpace(hi.Platform + " " + hi.PlatformVersion)
		snap.Kernel = hi.KernelVersion
		snap.Arch = hi.KernelArch
		snap.UptimeSec = hi.Uptime
		snap.BootTime = hi.BootTime
		snap.ProcessCount = hi.Procs
	}

	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		var sumMhz float64
		for _, inf := range infos {
			sumMhz += inf.Mhz
		}
		snap.CPUMhz = sumMhz / float64(len(infos))
	}

	if times, err := cpu.Times(true); err == nil && len(times) > 0 {
		perCore := make([]float64, len(times))
		if len(c.prevCPUTimes) == len(times) {
			var allDeltaTotal, allDeltaBusy float64
			for i := range times {
				tNow, bNow := cpuTotalBusy(times[i])
				tPrev, bPrev := cpuTotalBusy(c.prevCPUTimes[i])
				dTotal := tNow - tPrev
				dBusy := bNow - bPrev
				if dTotal > 0 && dBusy >= 0 {
					pct := (dBusy / dTotal) * 100.0
					if pct > 100 {
						pct = 100
					}
					perCore[i] = round1(pct)
					allDeltaTotal += dTotal
					allDeltaBusy += dBusy
				}
			}
			if allDeltaTotal > 0 {
				snap.CPUPercent = round1((allDeltaBusy / allDeltaTotal) * 100.0)
			}
		}
		snap.PerCore = perCore
		c.prevCPUTimes = times
	}

	if avg, err := load.Avg(); err == nil && avg != nil {
		snap.Load1 = round2(avg.Load1)
		snap.Load5 = round2(avg.Load5)
		snap.Load15 = round2(avg.Load15)
	}

	if vm, err := mem.VirtualMemory(); err == nil && vm != nil {
		snap.MemTotal = vm.Total
		snap.MemUsed = vm.Used
		snap.MemAvailable = vm.Available
		snap.MemFree = vm.Free
		snap.MemBuffers = vm.Buffers
		snap.MemCached = vm.Cached
		snap.MemPercent = round1(vm.UsedPercent)
	}

	if sw, err := mem.SwapMemory(); err == nil && sw != nil {
		snap.SwapTotal = sw.Total
		snap.SwapUsed = sw.Used
		snap.SwapFree = sw.Free
		snap.SwapPercent = round1(sw.UsedPercent)
	}

	// Disks
	snap.Drives = readDrives()
	if parts, err := disk.Partitions(false); err == nil {
		seenDev := make(map[string]bool)
		for _, p := range parts {
			if strings.HasPrefix(p.Mountpoint, "/snap") || strings.HasPrefix(p.Fstype, "squashfs") || p.Fstype == "tmpfs" || p.Fstype == "devtmpfs" || p.Fstype == "efivarfs" {
				continue
			}
			if seenDev[p.Device] && p.Mountpoint != "/" {
				continue
			}
			seenDev[p.Device] = true
			if u, err := disk.Usage(p.Mountpoint); err == nil && u != nil && u.Total > 0 {
				snap.Disks = append(snap.Disks, DiskStat{
					Device:      p.Device,
					Mountpoint:  p.Mountpoint,
					Fstype:      p.Fstype,
					Total:       u.Total,
					Used:        u.Used,
					Free:        u.Free,
					UsedPercent: round1(u.UsedPercent),
				})
			}
		}
	}

	// Disk I/O rates (aggregate major block devices like sda, nvme0n1, vda)
	if dios, err := disk.IOCounters(); err == nil {
		var rBytes, wBytes uint64
		for name, ioStat := range dios {
			if isWholeDiskDevice(name) {
				rBytes += ioStat.ReadBytes
				wBytes += ioStat.WriteBytes
			}
		}
		if !c.prevSampleAt.IsZero() && rBytes >= c.prevDiskRead && wBytes >= c.prevDiskWr {
			snap.DiskReadSec = float64(rBytes-c.prevDiskRead) / dt
			snap.DiskWriteSec = float64(wBytes-c.prevDiskWr) / dt
		}
		c.prevDiskRead = rBytes
		c.prevDiskWr = wBytes
	}

	// Network interfaces & throughput
	ifaceMeta := make(map[string]net.Interface)
	ifaceAddrs := make(map[string][]string)
	if stdIfaces, err := net.Interfaces(); err == nil {
		for _, iface := range stdIfaces {
			ifaceMeta[iface.Name] = iface
			if addrs, err := iface.Addrs(); err == nil {
				for _, a := range addrs {
					ifaceAddrs[iface.Name] = append(ifaceAddrs[iface.Name], a.String())
				}
			}
		}
	}

	if nios, err := gnet.IOCounters(true); err == nil {
		var totalRx, totalTx float64
		for _, nio := range nios {
			if strings.HasPrefix(nio.Name, "veth") {
				continue
			}
			var rxSec, txSec float64
			if prev, ok := c.prevNetIO[nio.Name]; ok && !c.prevSampleAt.IsZero() {
				if nio.BytesRecv >= prev.BytesRecv {
					rxSec = float64(nio.BytesRecv-prev.BytesRecv) / dt
				}
				if nio.BytesSent >= prev.BytesSent {
					txSec = float64(nio.BytesSent-prev.BytesSent) / dt
				}
			}
			c.prevNetIO[nio.Name] = nio
			if nio.Name != "lo" && !strings.HasPrefix(nio.Name, "docker") && !strings.HasPrefix(nio.Name, "br-") {
				totalRx += rxSec
				totalTx += txSec
			}
			meta := ifaceMeta[nio.Name]
			snap.Interfaces = append(snap.Interfaces, NetInterfaceStat{
				Name:        nio.Name,
				Addresses:   ifaceAddrs[nio.Name],
				MAC:         meta.HardwareAddr.String(),
				MTU:         meta.MTU,
				IsUp:        meta.Flags&net.FlagUp != 0,
				BytesSent:   nio.BytesSent,
				BytesRecv:   nio.BytesRecv,
				PacketsSent: nio.PacketsSent,
				PacketsRecv: nio.PacketsRecv,
				TxBytesSec:  rxRound(txSec),
				RxBytesSec:  rxRound(rxSec),
			})
		}
		sort.Slice(snap.Interfaces, func(i, j int) bool {
			return (snap.Interfaces[i].BytesRecv + snap.Interfaces[i].BytesSent) > (snap.Interfaces[j].BytesRecv + snap.Interfaces[j].BytesSent)
		})
		snap.TotalNetRx = rxRound(totalRx)
		snap.TotalNetTx = rxRound(totalTx)
	}

	snap.Thermals, snap.MaxTempC = readThermals()
	snap.Power = readPowerInfo()
	snap.Alerts = buildAlerts(snap)

	c.prevSampleAt = now

	pt := HistoryPoint{
		Timestamp:   snap.Timestamp,
		CPUPercent:  snap.CPUPercent,
		MemPercent:  snap.MemPercent,
		SwapPercent: snap.SwapPercent,
		MaxTempC:    snap.MaxTempC,
		NetRxSec:    snap.TotalNetRx,
		NetTxSec:    snap.TotalNetTx,
		DiskReadSec: rxRound(snap.DiskReadSec),
		DiskWrSec:   rxRound(snap.DiskWriteSec),
		Load1:       snap.Load1,
	}

	c.mu.Lock()
	c.latest = snap
	c.history = append(c.history, pt)
	if len(c.history) > c.maxHistory {
		c.history = c.history[len(c.history)-c.maxHistory:]
	}
	c.mu.Unlock()

	return snap
}

func isWholeDiskDevice(name string) bool {
	if strings.HasPrefix(name, "loop") || strings.HasPrefix(name, "ram") || strings.HasPrefix(name, "dm-") {
		return false
	}
	if strings.HasPrefix(name, "nvme") || strings.HasPrefix(name, "mmcblk") {
		return !strings.Contains(name, "p") || strings.HasSuffix(name, "n1")
	}
	if strings.HasPrefix(name, "sd") || strings.HasPrefix(name, "vd") || strings.HasPrefix(name, "hd") {
		last := name[len(name)-1]
		return last < '0' || last > '9'
	}
	return false
}

func readThermals() ([]ThermalReading, float64) {
	var out []ThermalReading
	var maxTemp float64
	zones, _ := filepath.Glob("/sys/class/thermal/thermal_zone*")
	for _, z := range zones {
		rawTemp, err := os.ReadFile(filepath.Join(z, "temp"))
		if err != nil {
			continue
		}
		milli, err := strconv.ParseFloat(strings.TrimSpace(string(rawTemp)), 64)
		if err != nil || milli <= 0 {
			continue
		}
		tempC := round1(milli / 1000.0)
		labelBytes, _ := os.ReadFile(filepath.Join(z, "type"))
		label := strings.TrimSpace(string(labelBytes))
		if label == "" {
			label = filepath.Base(z)
		}
		out = append(out, ThermalReading{
			Zone:  filepath.Base(z),
			Label: label,
			TempC: tempC,
		})
		if tempC > maxTemp {
			maxTemp = tempC
		}
	}
	return out, maxTemp
}

func readPowerInfo() PowerInfo {
	p := PowerInfo{ACOnline: true}
	entries, err := filepath.Glob("/sys/class/power_supply/*")
	if err != nil {
		return p
	}
	for _, dir := range entries {
		tRaw, _ := os.ReadFile(filepath.Join(dir, "type"))
		typ := strings.TrimSpace(string(tRaw))
		switch typ {
		case "Mains":
			onRaw, err := os.ReadFile(filepath.Join(dir, "online"))
			if err == nil {
				p.ACOnline = strings.TrimSpace(string(onRaw)) == "1"
			}
		case "Battery":
			p.HasBattery = true
			if capRaw, err := os.ReadFile(filepath.Join(dir, "capacity")); err == nil {
				p.BatteryPercent, _ = strconv.Atoi(strings.TrimSpace(string(capRaw)))
			}
			if stRaw, err := os.ReadFile(filepath.Join(dir, "status")); err == nil {
				p.BatteryStatus = strings.TrimSpace(string(stRaw))
			}
		}
	}
	return p
}

func buildAlerts(s Snapshot) []AlertItem {
	var alerts []AlertItem
	if s.MemPercent >= 90 {
		alerts = append(alerts, AlertItem{Severity: "critical", Category: "RAM", Message: "Bộ nhớ RAM đang ở mức tới hạn (>= 90%), nguy cơ kích hoạt systemd-oomd!"})
	} else if s.MemPercent >= 80 {
		alerts = append(alerts, AlertItem{Severity: "warning", Category: "RAM", Message: "Bộ nhớ RAM sử dụng cao (>= 80%)."})
	}
	if s.SwapPercent >= 85 {
		alerts = append(alerts, AlertItem{Severity: "warning", Category: "Swap", Message: "Swap đang dùng trên 85% — một số container/tiến trình đang bị đẩy xuống đĩa."})
	}
	for _, d := range s.Disks {
		if d.UsedPercent >= 92 {
			alerts = append(alerts, AlertItem{Severity: "critical", Category: "Disk", Message: "Ổ đĩa " + d.Mountpoint + " gần đầy (" + strconv.FormatFloat(d.UsedPercent, 'f', 1, 64) + "%)."})
		} else if d.UsedPercent >= 85 {
			alerts = append(alerts, AlertItem{Severity: "warning", Category: "Disk", Message: "Ổ đĩa " + d.Mountpoint + " đã dùng " + strconv.FormatFloat(d.UsedPercent, 'f', 1, 64) + "%, nên dọn dẹp log/alerts hoặc Docker cache."})
		}
	}
	if s.MaxTempC >= 85 {
		alerts = append(alerts, AlertItem{Severity: "critical", Category: "Thermal", Message: "Nhiệt độ CPU rất cao (" + strconv.FormatFloat(s.MaxTempC, 'f', 1, 64) + "°C)!"})
	} else if s.MaxTempC >= 75 {
		alerts = append(alerts, AlertItem{Severity: "warning", Category: "Thermal", Message: "Nhiệt độ phần cứng khá nóng (" + strconv.FormatFloat(s.MaxTempC, 'f', 1, 64) + "°C)."})
	}
	if !s.Power.ACOnline {
		alerts = append(alerts, AlertItem{Severity: "critical", Category: "Power", Message: "Server đang mất nguồn sạc AC (chạy bằng Pin)!"})
	}
	return alerts
}

func round1(v float64) float64 {
	return float64(int(v*10+0.5)) / 10.0
}

func round2(v float64) float64 {
	return float64(int(v*100+0.5)) / 100.0
}

func rxRound(v float64) float64 {
	if v < 0 {
		return 0
	}
	return float64(int(v+0.5))
}
