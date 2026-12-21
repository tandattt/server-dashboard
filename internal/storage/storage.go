package storage

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type RootSummary struct {
	Label      string `json:"label"`
	Path       string `json:"path"`
	Exists     bool   `json:"exists"`
	TotalBytes int64  `json:"totalBytes"`
	FileCount  int    `json:"fileCount"`
}

type FileEntry struct {
	Name      string    `json:"name"`
	Path      string    `json:"path"`
	IsDir     bool      `json:"isDir"`
	Size      int64     `json:"size"`
	ModTime   time.Time `json:"modTime"`
	IsImage   bool      `json:"isImage"`
	IsText    bool      `json:"isText"`
	Extension string    `json:"extension"`
}

type BrowseResponse struct {
	CurrentPath string      `json:"currentPath"`
	ParentPath  string      `json:"parentPath,omitempty"`
	AllowedRoot string      `json:"allowedRoot"`
	Entries     []FileEntry `json:"entries"`
}

type Explorer struct {
	allowedRoots []string
}

func NewExplorer(allowedRoots []string) *Explorer {
	var cleaned []string
	for _, r := range allowedRoots {
		cleaned = append(cleaned, filepath.Clean(r))
	}
	return &Explorer{allowedRoots: cleaned}
}

func (e *Explorer) RootSummaries() []RootSummary {
	bookmarks := []struct {
		label string
		path  string
	}{
		{"Source Projects (/home/tdat/src)", "/home/tdat/src"},
		{"Database Containers (/home/tdat/container)", "/home/tdat/container"},
		{"Image Storage (/home/tdat/storage)", "/home/tdat/storage"},
		{"Camera AI Alerts (/home/tdat/src/Camera/alerts)", "/home/tdat/src/Camera/alerts"},
		{"Cloudflared Config (/etc/cloudflared)", "/etc/cloudflared"},
		{"Nginx Config (/etc/nginx)", "/etc/nginx"},
		{"System Logs (/var/log)", "/var/log"},
	}

	out := make([]RootSummary, len(bookmarks))
	for i, b := range bookmarks {
		rs := RootSummary{Label: b.label, Path: b.path}
		if st, err := os.Stat(b.path); err == nil && st.IsDir() {
			rs.Exists = true
			bytes, cnt := quickDirStats(b.path, 20000)
			rs.TotalBytes = bytes
			rs.FileCount = cnt
		}
		out[i] = rs
	}
	return out
}

func quickDirStats(root string, limit int) (int64, int) {
	var total int64
	var files int
	visited := 0
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		visited++
		if visited > limit {
			return filepath.SkipAll
		}
		if !d.IsDir() {
			files++
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total, files
}

func (e *Explorer) validatePath(target string) (string, string, error) {
	if target == "" {
		target = e.allowedRoots[0]
	}
	clean := filepath.Clean(target)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		clean = resolved
	}
	for _, root := range e.allowedRoots {
		rootResolved := root
		if r, err := filepath.EvalSymlinks(root); err == nil {
			rootResolved = r
		}
		if clean == rootResolved || strings.HasPrefix(clean, rootResolved+string(os.PathSeparator)) {
			return clean, rootResolved, nil
		}
	}
	return "", "", errors.New("đường dẫn nằm ngoài phạm vi quản trị được phép")
}

func (e *Explorer) Browse(dirPath string) (*BrowseResponse, error) {
	clean, root, err := e.validatePath(dirPath)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(clean)
	if err != nil {
		return nil, err
	}

	var list []FileEntry
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			continue
		}
		ext := strings.ToLower(filepath.Ext(entry.Name()))
		isDir := entry.IsDir()
		list = append(list, FileEntry{
			Name:      entry.Name(),
			Path:      filepath.Join(clean, entry.Name()),
			IsDir:     isDir,
			Size:      info.Size(),
			ModTime:   info.ModTime(),
			IsImage:   !isDir && isImageExt(ext),
			IsText:    !isDir && isTextFile(entry.Name(), ext),
			Extension: ext,
		})
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].IsDir != list[j].IsDir {
			return list[i].IsDir
		}
		// Sort alerts/logs newest first if many files, otherwise alphabetical
		if len(list) > 50 && !list[i].IsDir {
			return list[i].ModTime.After(list[j].ModTime)
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})

	// Cap directory listing to 400 items to keep UI snappy on huge alert directories
	if len(list) > 400 {
		list = list[:400]
	}

	parent := ""
	if clean != root {
		parent = filepath.Dir(clean)
	}

	return &BrowseResponse{
		CurrentPath: clean,
		ParentPath:  parent,
		AllowedRoot: root,
		Entries:     list,
	}, nil
}

func (e *Explorer) ReadTextPreview(filePath string, maxBytes int64) (string, error) {
	clean, _, err := e.validatePath(filePath)
	if err != nil {
		return "", err
	}
	st, err := os.Stat(clean)
	if err != nil {
		return "", err
	}
	if st.IsDir() {
		return "", errors.New("đây là thư mục, không phải tệp văn bản")
	}
	if maxBytes <= 0 || maxBytes > 256*1024 {
		maxBytes = 128 * 1024
	}
	f, err := os.Open(clean)
	if err != nil {
		return "", err
	}
	defer f.Close()

	// If file is larger than maxBytes (e.g. log file), read the tail
	if st.Size() > maxBytes {
		_, _ = f.Seek(st.Size()-maxBytes, io.SeekStart)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (e *Explorer) ServeImageOrDownload(w http.ResponseWriter, r *http.Request, filePath string) {
	clean, _, err := e.validatePath(filePath)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	st, err := os.Stat(clean)
	if err != nil || st.IsDir() {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	ext := strings.ToLower(filepath.Ext(clean))
	if ct := mime.TypeByExtension(ext); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeFile(w, r, clean)
}

func isImageExt(ext string) bool {
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".bmp":
		return true
	}
	return false
}

func isTextFile(name, ext string) bool {
	lower := strings.ToLower(name)
	if strings.HasPrefix(lower, "dockerfile") || strings.HasPrefix(lower, ".env") || strings.HasPrefix(lower, ".git") || lower == "makefile" || lower == "default" || lower == "app" {
		return true
	}
	switch ext {
	case ".yml", ".yaml", ".json", ".toml", ".conf", ".cfg", ".ini", ".log", ".txt", ".md",
		".py", ".go", ".ts", ".tsx", ".js", ".mjs", ".cs", ".csproj", ".html", ".css", ".sh", ".sql", ".service", ".xml":
		return true
	}
	return false
}
