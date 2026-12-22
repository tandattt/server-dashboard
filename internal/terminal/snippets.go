package terminal

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

type Snippet struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Command   string `json:"command"`
	AutoEnter bool   `json:"autoEnter"`
	Color     string `json:"color"` // "slate", "cyan", "emerald", "amber", "rose", "purple"
}

type SnippetStore struct {
	mu       sync.RWMutex
	file     string
	snippets []Snippet
}

func DefaultSnippets() []Snippet {
	return []Snippet{
		{ID: "def-ports", Label: "ss -tulnp", Command: "ss -tulnp", AutoEnter: true, Color: "slate"},
		{ID: "def-disk-ram", Label: "df -h & free -h", Command: "df -h && echo '---' && free -h", AutoEnter: true, Color: "slate"},
		{ID: "def-docker", Label: "docker ps -a", Command: "docker ps -a", AutoEnter: true, Color: "cyan"},
		{ID: "def-acl", Label: "Cấp quyền Docker Socket", Command: "sudo setfacl -m u:$USER:rw /var/run/docker.sock", AutoEnter: true, Color: "amber"},
		{ID: "def-cf", Label: "cloudflared status", Command: "systemctl status cloudflared --no-pager", AutoEnter: true, Color: "emerald"},
		{ID: "def-cf-restart", Label: "Restart Cloudflared", Command: "sudo systemctl restart cloudflared", AutoEnter: true, Color: "amber"},
		{ID: "def-top", Label: "Top CPU processes", Command: "ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu | head -n 15", AutoEnter: true, Color: "purple"},
	}
}

func NewSnippetStore(dataDir string) *SnippetStore {
	s := &SnippetStore{
		file: filepath.Join(dataDir, "snippets.json"),
	}
	if raw, err := os.ReadFile(s.file); err == nil {
		var loaded []Snippet
		if json.Unmarshal(raw, &loaded) == nil && len(loaded) > 0 {
			s.snippets = loaded
			return s
		}
	}
	s.snippets = DefaultSnippets()
	s.saveLocked()
	return s
}

func (s *SnippetStore) saveLocked() {
	raw, err := json.MarshalIndent(s.snippets, "", "  ")
	if err == nil {
		_ = os.WriteFile(s.file, raw, 0600)
	}
}

func (s *SnippetStore) List() []Snippet {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Snippet, len(s.snippets))
	copy(out, s.snippets)
	return out
}

func (s *SnippetStore) Upsert(item Snippet) (Snippet, error) {
	item.Label = strings.TrimSpace(item.Label)
	item.Command = strings.TrimRight(item.Command, "\r\n")
	if item.Label == "" {
		return item, errors.New("vui lòng nhập tên hiển thị cho lệnh nhanh")
	}
	if strings.TrimSpace(item.Command) == "" {
		return item, errors.New("vui lòng nhập nội dung câu lệnh")
	}
	if item.Color == "" {
		item.Color = "cyan"
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if item.ID != "" {
		for i := range s.snippets {
			if s.snippets[i].ID == item.ID {
				s.snippets[i] = item
				s.saveLocked()
				return item, nil
			}
		}
	}

	b := make([]byte, 6)
	_, _ = rand.Read(b)
	item.ID = "cmd-" + hex.EncodeToString(b)
	s.snippets = append(s.snippets, item)
	s.saveLocked()
	return item, nil
}

func (s *SnippetStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := -1
	for i := range s.snippets {
		if s.snippets[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return errors.New("không tìm thấy lệnh nhanh cần xóa")
	}
	s.snippets = append(s.snippets[:idx], s.snippets[idx+1:]...)
	s.saveLocked()
	return nil
}

func (s *SnippetStore) Move(id, direction string) []Snippet {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := -1
	for i := range s.snippets {
		if s.snippets[i].ID == id {
			idx = i
			break
		}
	}
	if idx >= 0 {
		if direction == "left" && idx > 0 {
			s.snippets[idx-1], s.snippets[idx] = s.snippets[idx], s.snippets[idx-1]
			s.saveLocked()
		} else if direction == "right" && idx < len(s.snippets)-1 {
			s.snippets[idx+1], s.snippets[idx] = s.snippets[idx], s.snippets[idx+1]
			s.saveLocked()
		}
	}
	out := make([]Snippet, len(s.snippets))
	copy(out, s.snippets)
	return out
}

func (s *SnippetStore) ResetDefaults() []Snippet {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.snippets = DefaultSnippets()
	s.saveLocked()
	out := make([]Snippet, len(s.snippets))
	copy(out, s.snippets)
	return out
}
