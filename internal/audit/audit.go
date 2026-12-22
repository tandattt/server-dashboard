package audit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type Entry struct {
	ID        int64     `json:"id"`
	Timestamp time.Time `json:"timestamp"`
	Actor     string    `json:"actor"`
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
		maxSize: 400,
		file:    filepath.Join(dataDir, "audit.json"),
		nextID:  1,
	}
	if raw, err := os.ReadFile(l.file); err == nil {
		var saved []Entry
		if json.Unmarshal(raw, &saved) == nil {
			for i := range saved {
				if saved[i].Actor == "" {
					saved[i].Actor = "admin"
				}
				if saved[i].ID >= l.nextID {
					l.nextID = saved[i].ID + 1
				}
			}
			l.entries = saved
		}
	}
	return l
}

func (l *Logger) Record(category, action, target, status, detail string) {
	l.RecordActor("system", category, action, target, status, detail)
}

func (l *Logger) RecordActor(actor, category, action, target, status, detail string) {
	actor = strings.TrimSpace(actor)
	if actor == "" {
		actor = "system"
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	entry := Entry{
		ID:        l.nextID,
		Timestamp: time.Now(),
		Actor:     actor,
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
	return l.ListByActor("")
}

func (l *Logger) ListByActor(actor string) []Entry {
	actor = strings.TrimSpace(actor)
	l.mu.RLock()
	defer l.mu.RUnlock()

	if actor == "" {
		out := make([]Entry, len(l.entries))
		copy(out, l.entries)
		return out
	}

	out := make([]Entry, 0)
	for _, e := range l.entries {
		if strings.EqualFold(e.Actor, actor) {
			out = append(out, e)
		}
	}
	return out
}

func (l *Logger) Actors() []string {
	l.mu.RLock()
	defer l.mu.RUnlock()

	seen := make(map[string]struct{})
	for _, e := range l.entries {
		if e.Actor != "" {
			seen[e.Actor] = struct{}{}
		}
	}
	out := make([]string, 0, len(seen))
	for a := range seen {
		out = append(out, a)
	}
	sort.Strings(out)
	return out
}
