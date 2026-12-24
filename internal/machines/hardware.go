package machines

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

const (
	// Hardware configuration changes rarely, so the center re-fetches it only occasionally.
	hardwareRefreshInterval = 15 * time.Minute
	hardwareRetryMin        = 15 * time.Second
)

var errHardwareUnsupported = errors.New("hardware endpoint unsupported")

// hardwareEntry is the cached machine snapshot shown in the center's hardware-information dialog.
type hardwareEntry struct {
	Snapshot  json.RawMessage `json:"snapshot"`
	UpdatedAt int64           `json:"updatedAt"`
}

// cachedHardware returns the last cached snapshot for a machine, loading it from disk when the
// center has restarted. It never triggers a fetch from the child machine.
func (store *Store) cachedHardware(id string) (hardwareEntry, bool) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if store.hardware == nil {
		store.hardware = make(map[string]hardwareEntry)
	}
	if entry, ok := store.hardware[id]; ok && len(entry.Snapshot) > 0 && string(entry.Snapshot) != "null" {
		return entry, true
	}
	data, err := os.ReadFile(filepath.Join(store.dir, id+".hardware.json"))
	if err != nil {
		return hardwareEntry{}, false
	}
	var entry hardwareEntry
	if json.Unmarshal(data, &entry) != nil || len(entry.Snapshot) == 0 || string(entry.Snapshot) == "null" {
		return hardwareEntry{}, false
	}
	store.hardware[id] = entry
	return entry, true
}

// refreshHardware proactively fetches and caches a connected machine's snapshot as soon as it
// connects, then refreshes it every hardwareRefreshInterval. Failed attempts retry with backoff.
func (store *Store) refreshHardware(ctx context.Context, id string, m machine, session *machineSession, transport *http.Transport) {
	delay := time.Duration(0)
	retry := hardwareRetryMin
	for {
		if delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		snapshot, err := m.fetchSnapshot(ctx, session, transport)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			delay = retry
			if retry < hardwareRefreshInterval {
				retry *= 2
			}
			if retry > hardwareRefreshInterval {
				retry = hardwareRefreshInterval
			}
			continue
		}
		if ctx.Err() != nil {
			return
		}
		retry = hardwareRetryMin
		delay = hardwareRefreshInterval
		entry := hardwareEntry{Snapshot: snapshot, UpdatedAt: time.Now().UnixMilli()}
		data, err := json.Marshal(entry)
		if err != nil {
			continue
		}
		store.mu.Lock()
		if store.hardware == nil {
			store.hardware = make(map[string]hardwareEntry)
		}
		store.hardware[id] = entry
		_ = os.WriteFile(filepath.Join(store.dir, id+".hardware.json"), data, 0600)
		store.mu.Unlock()
	}
}

// hardwareSession returns the deterministic device identity used for the center's background
// hardware-sync login to a child machine.
func hardwareSession(id string) *machineSession {
	key := sha256.Sum256([]byte("hardware-sync:" + id))
	return &machineSession{deviceID: "center-sync-" + hex.EncodeToString(key[:16])}
}

func (m machine) fetchSnapshot(ctx context.Context, session *machineSession, transport *http.Transport) (json.RawMessage, error) {
	source, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://center.internal/hardware-sync", nil)
	if err != nil {
		return nil, err
	}
	source.RemoteAddr = "127.0.0.1:0"
	source.Header.Set("User-Agent", "NexusOps Center (hardware sync)")
	snapshot, err := m.fetchSnapshotFrom(source, session, transport, "api/system/hardware", true)
	if errors.Is(err, errHardwareUnsupported) {
		// Older child builds do not have the lightweight endpoint; fall back to overview.
		return m.fetchSnapshotFrom(source, session, transport, "api/system/overview", false)
	}
	return snapshot, err
}

func (m machine) fetchSnapshotFrom(source *http.Request, session *machineSession, transport *http.Transport, endpoint string, detectUnsupported bool) (json.RawMessage, error) {
	token, err := m.bearer(source, session, transport)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(source.Context(), http.MethodGet, "http://node/"+endpoint, nil)
	if err != nil {
		return nil, err
	}
	session.identify(req, source)
	req.Header.Set("Authorization", "Bearer "+token)
	client := &http.Client{
		Transport:     transport,
		Timeout:       30 * time.Second,
		CheckRedirect: machineClient.CheckRedirect,
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		session.mu.Lock()
		if session.token == token {
			session.token = ""
		}
		session.mu.Unlock()
		return nil, errors.New("phiên máy đích hết hạn")
	}
	if resp.StatusCode == http.StatusNotFound && detectUnsupported {
		return nil, errHardwareUnsupported
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("máy đích trả về HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Snapshot json.RawMessage `json:"snapshot"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&payload) != nil ||
		len(payload.Snapshot) == 0 || string(payload.Snapshot) == "null" {
		return nil, errors.New("dữ liệu cấu hình máy đích không hợp lệ")
	}
	return payload.Snapshot, nil
}

func (m machine) bearer(source *http.Request, session *machineSession, transport *http.Transport) (string, error) {
	session.mu.Lock()
	defer session.mu.Unlock()
	if session.token != "" {
		return session.token, nil
	}
	token, err := m.login(source, transport, session)
	if err != nil {
		return "", err
	}
	session.token = token
	return token, nil
}
