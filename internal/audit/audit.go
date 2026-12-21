package audit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Entry struct {
	ID        int64     `json:"id"`
	Timestamp time.Time `json:"timestamp"`
	Category  string    `json:"category"`
	Action    string    `json:"action"`
	Target    string    `json:"target"`
	Status    string    `json:"status"`
	Detail    string    `json:"detail"`
}

type Logger struct {
	mu      sync.RWMutex
	entries []Entry
	maxSize int
	file    string
	nextID  int64
}

func New(dataDir string) *Logger {
	l := &Logger{
		maxSize: 200,
		file:    filepath.Join(dataDir, "audit.json"),
		nextID:  1,
	}
	if raw, err := os.ReadFile(l.file); err == nil {
		var saved []Entry
		if json.Unmarshal(raw, &saved) == nil {
			l.entries = saved
			for _, e := range saved {
				if e.ID >= l.nextID {
					l.nextID = e.ID + 1
				}
			}
		}
	}
	return l
}

func (l *Logger) Record(category, action, target, status, detail string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	entry := Entry{
		ID:        l.nextID,
		Timestamp: time.Now(),
		Category:  category,
		Action:    action,
		Target:    target,
		Status:    status,
		Detail:    detail,
	}
	l.nextID++
	l.entries = append([]Entry{entry}, l.entries...)
	if len(l.entries) > l.maxSize {
		l.entries = l.entries[:l.maxSize]
	}
	if raw, err := json.MarshalIndent(l.entries, "", "  "); err == nil {
		_ = os.WriteFile(l.file, raw, 0600)
	}
}

func (l *Logger) List() []Entry {
	l.mu.RLock()
	defer l.mu.RUnlock()
	out := make([]Entry, len(l.entries))
	copy(out, l.entries)
	return out
}
