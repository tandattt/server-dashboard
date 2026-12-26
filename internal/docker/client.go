package docker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"time"
)

type AccessStatus struct {
	Available     bool   `json:"available"`
	SocketPath    string `json:"socketPath"`
	SocketExists  bool   `json:"socketExists"`
	PermissionErr bool   `json:"permissionErr"`
	Error         string `json:"error,omitempty"`
	FixHint       string `json:"fixHint,omitempty"`
	ServerVersion string `json:"serverVersion,omitempty"`
	Containers    int    `json:"containers"`
	Running       int    `json:"running"`
	Paused        int    `json:"paused"`
	Stopped       int    `json:"stopped"`
	Images        int    `json:"images"`
	StorageDriver string `json:"storageDriver,omitempty"`
	DockerRootDir string `json:"dockerRootDir,omitempty"`
}

type PortBinding struct {
	IP          string `json:"IP"`
	PrivatePort int    `json:"PrivatePort"`
	PublicPort  int    `json:"PublicPort"`
	Type        string `json:"Type"`
}

type ContainerSummary struct {
	ID             string            `json:"id"`
	ShortID        string            `json:"shortId"`
	Name           string            `json:"name"`
	Image          string            `json:"image"`
	Command        string            `json:"command"`
	Created        int64             `json:"created"`
	State          string            `json:"state"`
	Status         string            `json:"status"`
	Ports          []PortBinding     `json:"ports"`
	ComposeProject string            `json:"composeProject,omitempty"`
	ComposeService string            `json:"composeService,omitempty"`
	ComposeWorkdir string            `json:"composeWorkdir,omitempty"`
	Networks       []string          `json:"networks"`
	MountsCount    int               `json:"mountsCount"`
	Labels         map[string]string `json:"labels,omitempty"`

	// Optional live stats
	HasStats   bool    `json:"hasStats"`
	CPUPercent float64 `json:"cpuPercent"`
	MemUsage   uint64  `json:"memUsage"`
	MemLimit   uint64  `json:"memLimit"`
	MemPercent float64 `json:"memPercent"`
	NetRx      uint64  `json:"netRx"`
	NetTx      uint64  `json:"netTx"`
	PIDs       uint64  `json:"pids"`
}

type ImageSummary struct {
	ID          string   `json:"id"`
	ShortID     string   `json:"shortId"`
	RepoTags    []string `json:"repoTags"`
	Created     int64    `json:"created"`
	Size        int64    `json:"size"`
	Containers  int      `json:"containers"`
}

type VolumeSummary struct {
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Mountpoint string `json:"mountpoint"`
	CreatedAt  string `json:"createdAt"`
}

type NetworkSummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Scope      string `json:"scope"`
	Internal   bool   `json:"internal"`
	Subnet     string `json:"subnet,omitempty"`
	Containers int    `json:"containers"`
}

type Client struct {
	socketPath   string
	httpClient   *http.Client
	streamClient *http.Client
}

func NewClient(socketPath string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
	return &Client{
		socketPath: socketPath,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   8 * time.Second,
		},
		streamClient: &http.Client{
			Transport: transport,
			Timeout:   0,
		},
	}
}

func (c *Client) Status() AccessStatus {
	st := AccessStatus{SocketPath: c.socketPath}
	if _, err := os.Stat(c.socketPath); err == nil {
		st.SocketExists = true
	} else {
		st.Error = err.Error()
		return st
	}

	var info struct {
		ServerVersion     string `json:"ServerVersion"`
		Containers        int    `json:"Containers"`
		ContainersRunning int    `json:"ContainersRunning"`
		ContainersPaused  int    `json:"ContainersPaused"`
		ContainersStopped int    `json:"ContainersStopped"`
		Images            int    `json:"Images"`
		Driver            string `json:"Driver"`
		DockerRootDir     string `json:"DockerRootDir"`
	}
	err := c.getJSON(context.Background(), "/info", &info)
	if err != nil {
		st.Error = err.Error()
		if strings.Contains(strings.ToLower(err.Error()), "permission denied") {
			st.PermissionErr = true
			user := os.Getenv("USER")
			if user == "" {
				user = "tdat"
			}
			st.FixHint = fmt.Sprintf("sudo setfacl -m u:%s:rw /var/run/docker.sock   # hoặc cài Dashboard làm systemd service quyền root", user)
		}
		return st
	}

	st.Available = true
	st.ServerVersion = info.ServerVersion
	st.Containers = info.Containers
	st.Running = info.ContainersRunning
	st.Paused = info.ContainersPaused
	st.Stopped = info.ContainersStopped
	st.Images = info.Images
	st.StorageDriver = info.Driver
	st.DockerRootDir = info.DockerRootDir
	return st
}

func (c *Client) ListContainers(withStats bool) ([]ContainerSummary, AccessStatus) {
	st := c.Status()
	if !st.Available {
		return nil, st
	}

	var raw []struct {
		ID      string            `json:"Id"`
		Names   []string          `json:"Names"`
		Image   string            `json:"Image"`
		Command string            `json:"Command"`
		Created int64             `json:"Created"`
		State   string            `json:"State"`
		Status  string            `json:"Status"`
		Ports   []PortBinding     `json:"Ports"`
		Labels  map[string]string `json:"Labels"`
		Mounts  []json.RawMessage `json:"Mounts"`
		NetworkSettings struct {
			Networks map[string]json.RawMessage `json:"Networks"`
		} `json:"NetworkSettings"`
	}

	if err := c.getJSON(context.Background(), "/containers/json?all=true", &raw); err != nil {
		st.Error = err.Error()
		return nil, st
	}

	out := make([]ContainerSummary, len(raw))
	for i, r := range raw {
		name := r.ID
		if len(r.Names) > 0 {
			name = strings.TrimPrefix(r.Names[0], "/")
		}
		shortID := r.ID
		if len(shortID) > 12 {
			shortID = shortID[:12]
		}
		var nets []string
		for k := range r.NetworkSettings.Networks {
			nets = append(nets, k)
		}
		sort.Strings(nets)

		out[i] = ContainerSummary{
			ID:             r.ID,
			ShortID:        shortID,
			Name:           name,
			Image:          r.Image,
			Command:        r.Command,
			Created:        r.Created,
			State:          r.State,
			Status:         r.Status,
			Ports:          r.Ports,
			ComposeProject: r.Labels["com.docker.compose.project"],
			ComposeService: r.Labels["com.docker.compose.service"],
			ComposeWorkdir: r.Labels["com.docker.compose.project.working_dir"],
			Networks:       nets,
			MountsCount:    len(r.Mounts),
		}
	}

	if withStats {
		var wg sync.WaitGroup
		sem := make(chan struct{}, 16)
		for i := range out {
			if out[i].State != "running" {
				continue
			}
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
				defer cancel()
				c.populateStats(ctx, &out[idx])
			}(i)
		}
		wg.Wait()
	}

	sort.Slice(out, func(i, j int) bool {
		if (out[i].State == "running") != (out[j].State == "running") {
			return out[i].State == "running"
		}
		return out[i].Name < out[j].Name
	})

	return out, st
}

func (c *Client) populateStats(ctx context.Context, cs *ContainerSummary) {
	var raw struct {
		PidsStats struct {
			Current uint64 `json:"current"`
		} `json:"pids_stats"`
		CPUStats struct {
			CPUUsage struct {
				TotalUsage  uint64   `json:"total_usage"`
				PercpuUsage []uint64 `json:"percpu_usage"`
			} `json:"cpu_usage"`
			SystemCPUUsage uint64 `json:"system_cpu_usage"`
			OnlineCPUs     uint64 `json:"online_cpus"`
		} `json:"cpu_stats"`
		PreCPUStats struct {
			CPUUsage struct {
				TotalUsage uint64 `json:"total_usage"`
			} `json:"cpu_usage"`
			SystemCPUUsage uint64 `json:"system_cpu_usage"`
		} `json:"precpu_stats"`
		MemoryStats struct {
			Usage uint64            `json:"usage"`
			Limit uint64            `json:"limit"`
			Stats map[string]uint64 `json:"stats"`
		} `json:"memory_stats"`
		Networks map[string]struct {
			RxBytes uint64 `json:"rx_bytes"`
			TxBytes uint64 `json:"tx_bytes"`
		} `json:"networks"`
	}

	if err := c.getJSON(ctx, fmt.Sprintf("/containers/%s/stats?stream=false", cs.ID), &raw); err != nil {
		return
	}

	cs.HasStats = true
	cs.PIDs = raw.PidsStats.Current

	cpuDelta := float64(raw.CPUStats.CPUUsage.TotalUsage) - float64(raw.PreCPUStats.CPUUsage.TotalUsage)
	sysDelta := float64(raw.CPUStats.SystemCPUUsage) - float64(raw.PreCPUStats.SystemCPUUsage)
	cpus := float64(raw.CPUStats.OnlineCPUs)
	if cpus == 0 {
		cpus = float64(len(raw.CPUStats.CPUUsage.PercpuUsage))
	}
	if cpus == 0 {
		cpus = 1
	}
	if sysDelta > 0 && cpuDelta > 0 {
		pct := (cpuDelta / sysDelta) * cpus * 100.0
		cs.CPUPercent = float64(int(pct*10+0.5)) / 10.0
	}

	memUsed := raw.MemoryStats.Usage
	if inactive, ok := raw.MemoryStats.Stats["inactive_file"]; ok && memUsed > inactive {
		memUsed -= inactive
	} else if cache, ok := raw.MemoryStats.Stats["cache"]; ok && memUsed > cache {
		memUsed -= cache
	}
	cs.MemUsage = memUsed
	cs.MemLimit = raw.MemoryStats.Limit
	if cs.MemLimit > 0 {
		pct := (float64(cs.MemUsage) / float64(cs.MemLimit)) * 100.0
		cs.MemPercent = float64(int(pct*10+0.5)) / 10.0
	}

	for _, n := range raw.Networks {
		cs.NetRx += n.RxBytes
		cs.NetTx += n.TxBytes
	}
}

func (c *Client) ContainerAction(id, action string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()

	switch action {
	case "start", "stop", "restart", "pause", "unpause", "kill":
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://docker"+fmt.Sprintf("/containers/%s/%s", url.PathEscape(id), action), nil)
		if err != nil {
			return err
		}
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 && resp.StatusCode != http.StatusNotModified {
			b, _ := io.ReadAll(resp.Body)
			return fmt.Errorf("docker API %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
		}
		return nil
	case "remove":
		req, err := http.NewRequestWithContext(ctx, http.MethodDelete, "http://docker"+fmt.Sprintf("/containers/%s?force=true", url.PathEscape(id)), nil)
		if err != nil {
			return err
		}
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			b, _ := io.ReadAll(resp.Body)
			return fmt.Errorf("docker API %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
		}
		return nil
	default:
		return errors.New("unsupported container action: " + action)
	}
}

// RebuildContainer rebuilds and recreates either a single Docker Compose service container
// (wholeStack=false) or the entire Compose stack (wholeStack=true) using its com.docker.compose.* labels.
func (c *Client) RebuildContainer(id string, wholeStack bool) (string, error) {
	return c.RebuildContainerStream(id, wholeStack, nil)
}

// RebuildContainerStream runs docker compose up -d --build --force-recreate with --progress plain
// and streams each output line to onLine as it arrives.
func (c *Client) RebuildContainerStream(id string, wholeStack bool, onLine func(string)) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()

	var inspect struct {
		Config struct {
			Labels map[string]string `json:"Labels"`
		} `json:"Config"`
	}
	if err := c.getJSON(ctx, fmt.Sprintf("/containers/%s/json", url.PathEscape(id)), &inspect); err != nil {
		return "", fmt.Errorf("không thể đọc thông tin container: %w", err)
	}

	workdir := strings.TrimSpace(inspect.Config.Labels["com.docker.compose.project.working_dir"])
	service := strings.TrimSpace(inspect.Config.Labels["com.docker.compose.service"])
	cfgFiles := strings.TrimSpace(inspect.Config.Labels["com.docker.compose.project.config_files"])

	if workdir == "" || (!wholeStack && service == "") {
		return "", errors.New("container này không được tạo bởi Docker Compose nên không thể tự Rebuild")
	}
	if st, err := os.Stat(workdir); err != nil || !st.IsDir() {
		return "", fmt.Errorf("không tìm thấy thư mục dự án Compose: %s", workdir)
	}

	args := []string{"compose", "--progress", "plain"}
	if cfgFiles != "" {
		for _, f := range strings.Split(cfgFiles, ",") {
			f = strings.TrimSpace(f)
			if f != "" {
				if _, err := os.Stat(f); err == nil {
					args = append(args, "-f", f)
				}
			}
		}
	}
	if wholeStack {
		args = append(args, "up", "-d", "--build", "--force-recreate")
	} else {
		args = append(args, "up", "-d", "--build", "--force-recreate", "--no-deps", service)
	}

	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Dir = workdir

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pr.Close()
		_ = pw.Close()
		return "", fmt.Errorf("không thể khởi chạy docker compose rebuild: %w", err)
	}

	var buf strings.Builder
	done := make(chan struct{})
	go func() {
		defer close(done)
		scanner := bufio.NewScanner(pr)
		scanner.Buffer(make([]byte, 64*1024), 1024*1024)
		for scanner.Scan() {
			line := scanner.Text()
			buf.WriteString(line)
			buf.WriteByte('\n')
			if onLine != nil {
				onLine(line)
			}
		}
	}()

	err := cmd.Wait()
	_ = pw.Close()
	<-done
	_ = pr.Close()

	outStr := strings.TrimSpace(buf.String())
	if err != nil {
		if outStr != "" {
			lines := strings.Split(outStr, "\n")
			if len(lines) > 12 {
				lines = lines[len(lines)-12:]
			}
			tail := strings.TrimSpace(strings.Join(lines, "\n"))
			if len(tail) > 900 {
				tail = "…" + tail[len(tail)-900:]
			}
			return outStr, fmt.Errorf("docker compose rebuild thất bại (%v):\n%s", err, tail)
		}
		return "", fmt.Errorf("docker compose rebuild thất bại: %w", err)
	}
	return outStr, nil
}

func (c *Client) ContainerLogs(id string, tail int) (string, error) {
	if tail <= 0 || tail > 2000 {
		tail = 200
	}
	path := fmt.Sprintf("/containers/%s/logs?stdout=true&stderr=true&timestamps=true&tail=%d", url.PathEscape(id), tail)
	req, err := http.NewRequest(http.MethodGet, "http://docker"+path, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("docker logs %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return demuxDockerLogs(raw), nil
}

// StreamContainerLogs follows container stdout/stderr in realtime over the Docker Unix socket
// until ctx is cancelled or the container stops.
func (c *Client) StreamContainerLogs(ctx context.Context, id string, tail int, onChunk func(text string) error) error {
	if tail <= 0 || tail > 2000 {
		tail = 250
	}
	path := fmt.Sprintf("/containers/%s/logs?stdout=true&stderr=true&timestamps=true&follow=true&tail=%d", url.PathEscape(id), tail)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://docker"+path, nil)
	if err != nil {
		return err
	}
	resp, err := c.streamClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("docker logs %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}

	// Read first 8 bytes to detect whether Docker is sending multiplexed frames or raw TTY output
	hdr := make([]byte, 8)
	n, err := io.ReadFull(resp.Body, hdr)
	if err != nil {
		if n > 0 {
			_ = onChunk(string(hdr[:n]))
		}
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil
		}
		return err
	}

	isMultiplexed := (hdr[0] <= 2) && hdr[1] == 0 && hdr[2] == 0 && hdr[3] == 0
	if !isMultiplexed {
		// Raw TTY stream
		if err := onChunk(string(hdr)); err != nil {
			return err
		}
		buf := make([]byte, 8192)
		for {
			rn, rerr := resp.Body.Read(buf)
			if rn > 0 {
				if cerr := onChunk(string(buf[:rn])); cerr != nil {
					return cerr
				}
			}
			if rerr != nil {
				if errors.Is(rerr, io.EOF) {
					return nil
				}
				return rerr
			}
		}
	}

	// Multiplexed Docker log frame loop: [streamType, 0, 0, 0, uint32_be(size)] + payload
	for {
		frameLen := int(hdr[4])<<24 | int(hdr[5])<<16 | int(hdr[6])<<8 | int(hdr[7])
		if frameLen > 0 && frameLen <= 4*1024*1024 {
			payload := make([]byte, frameLen)
			if _, rerr := io.ReadFull(resp.Body, payload); rerr != nil {
				if errors.Is(rerr, io.EOF) || errors.Is(rerr, io.ErrUnexpectedEOF) {
					return nil
				}
				return rerr
			}
			if cerr := onChunk(string(payload)); cerr != nil {
				return cerr
			}
		}
		if _, rerr := io.ReadFull(resp.Body, hdr); rerr != nil {
			if errors.Is(rerr, io.EOF) || errors.Is(rerr, io.ErrUnexpectedEOF) {
				return nil
			}
			return rerr
		}
	}
}

func (c *Client) InspectContainer(id string) (map[string]any, error) {
	var res map[string]any
	if err := c.getJSON(context.Background(), fmt.Sprintf("/containers/%s/json", url.PathEscape(id)), &res); err != nil {
		return nil, err
	}
	return res, nil
}

func (c *Client) ListImages() ([]ImageSummary, error) {
	var raw []struct {
		ID         string   `json:"Id"`
		RepoTags   []string `json:"RepoTags"`
		Created    int64    `json:"Created"`
		Size       int64    `json:"Size"`
		Containers int      `json:"Containers"`
	}
	if err := c.getJSON(context.Background(), "/images/json", &raw); err != nil {
		return nil, err
	}
	out := make([]ImageSummary, len(raw))
	for i, r := range raw {
		short := strings.TrimPrefix(r.ID, "sha256:")
		if len(short) > 12 {
			short = short[:12]
		}
		tags := r.RepoTags
		if len(tags) == 0 {
			tags = []string{"<none>:<none>"}
		}
		out[i] = ImageSummary{
			ID:         r.ID,
			ShortID:    short,
			RepoTags:   tags,
			Created:    r.Created,
			Size:       r.Size,
			Containers: r.Containers,
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Size > out[j].Size })
	return out, nil
}

func (c *Client) RemoveImage(id string) error {
	req, err := http.NewRequest(http.MethodDelete, "http://docker/images/"+url.PathEscape(id)+"?force=false", nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("docker image delete %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func (c *Client) PruneUnusedImages() (uint64, error) {
	req, err := http.NewRequest(http.MethodPost, "http://docker/images/prune", nil)
	if err != nil {
		return 0, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	var res struct {
		SpaceReclaimed uint64 `json:"SpaceReclaimed"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&res)
	return res.SpaceReclaimed, nil
}

func (c *Client) ListVolumes() ([]VolumeSummary, error) {
	var raw struct {
		Volumes []struct {
			Name       string `json:"Name"`
			Driver     string `json:"Driver"`
			Mountpoint string `json:"Mountpoint"`
			CreatedAt  string `json:"CreatedAt"`
		} `json:"Volumes"`
	}
	if err := c.getJSON(context.Background(), "/volumes", &raw); err != nil {
		return nil, err
	}
	out := make([]VolumeSummary, len(raw.Volumes))
	for i, v := range raw.Volumes {
		out[i] = VolumeSummary{
			Name:       v.Name,
			Driver:     v.Driver,
			Mountpoint: v.Mountpoint,
			CreatedAt:  v.CreatedAt,
		}
	}
	return out, nil
}

func (c *Client) ListNetworks() ([]NetworkSummary, error) {
	var raw []struct {
		ID       string `json:"Id"`
		Name     string `json:"Name"`
		Driver   string `json:"Driver"`
		Scope    string `json:"Scope"`
		Internal bool   `json:"Internal"`
		IPAM     struct {
			Config []struct {
				Subnet string `json:"Subnet"`
			} `json:"Config"`
		} `json:"IPAM"`
		Containers map[string]json.RawMessage `json:"Containers"`
	}
	if err := c.getJSON(context.Background(), "/networks", &raw); err != nil {
		return nil, err
	}
	out := make([]NetworkSummary, len(raw))
	for i, n := range raw {
		short := n.ID
		if len(short) > 12 {
			short = short[:12]
		}
		subnet := ""
		if len(n.IPAM.Config) > 0 {
			subnet = n.IPAM.Config[0].Subnet
		}
		out[i] = NetworkSummary{
			ID:         short,
			Name:       n.Name,
			Driver:     n.Driver,
			Scope:      n.Scope,
			Internal:   n.Internal,
			Subnet:     subnet,
			Containers: len(n.Containers),
		}
	}
	return out, nil
}

func (c *Client) getJSON(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://docker"+path, nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func demuxDockerLogs(raw []byte) string {
	if len(raw) < 8 {
		return string(raw)
	}
	// Check if multiplexed header: stream byte in {0,1,2} and padding bytes [1..3] == 0
	if raw[0] <= 2 && raw[1] == 0 && raw[2] == 0 && raw[3] == 0 {
		var buf bytes.Buffer
		pos := 0
		valid := true
		for pos+8 <= len(raw) {
			if raw[pos] > 2 || raw[pos+1] != 0 || raw[pos+2] != 0 || raw[pos+3] != 0 {
				valid = false
				break
			}
			frameLen := int(binary.BigEndian.Uint32(raw[pos+4 : pos+8]))
			pos += 8
			if pos+frameLen > len(raw) {
				buf.Write(raw[pos:])
				pos = len(raw)
				break
			}
			buf.Write(raw[pos : pos+frameLen])
			pos += frameLen
		}
		if valid && buf.Len() > 0 {
			return buf.String()
		}
	}
	return string(raw)
}
