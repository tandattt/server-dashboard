package storage

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	MaxPreviewBytes  = 1 * 1024 * 1024 // 1 MB full preview & edit limit
	MaxEditWriteSize = 5 * 1024 * 1024 // 5 MB max write payload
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

type TextPreviewResult struct {
	Path      string `json:"path"`
	Content   string `json:"content"`
	Truncated bool   `json:"truncated"`
	TotalSize int64  `json:"totalSize"`
}

type UploadFileResult struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	Size        int64  `json:"size"`
	Overwritten bool   `json:"overwritten"`
}

type dirSizeCacheEntry struct {
	size      int64
	updatedAt time.Time
}

type Explorer struct {
	allowedRoots []string
	blockedPaths []string
	uploadsMu    sync.Mutex
	uploads      map[string]*chunkUploadSession
	sizeCacheMu  sync.RWMutex
	dirSizeCache map[string]dirSizeCacheEntry
}

func NewExplorer(allowedRoots []string, blockedPaths ...string) *Explorer {
	var cleaned []string
	for _, r := range allowedRoots {
		cleaned = append(cleaned, filepath.Clean(r))
	}
	var blocked []string
	for _, b := range blockedPaths {
		if strings.TrimSpace(b) != "" {
			blocked = append(blocked, filepath.Clean(b))
		}
	}
	ex := &Explorer{
		allowedRoots: cleaned,
		blockedPaths: blocked,
		uploads:      make(map[string]*chunkUploadSession),
		dirSizeCache: make(map[string]dirSizeCacheEntry),
	}
	go ex.cleanupStaleUploadsLoop()
	return ex
}

func (e *Explorer) isBlockedPath(resolved string) bool {
	for _, b := range e.blockedPaths {
		rb := b
		if r, err := filepath.EvalSymlinks(b); err == nil {
			rb = r
		}
		if resolved == rb || strings.HasPrefix(resolved, rb+string(os.PathSeparator)) {
			return true
		}
	}
	return false
}

func (e *Explorer) getCachedDirSize(path string) (int64, bool) {
	e.sizeCacheMu.RLock()
	ent, ok := e.dirSizeCache[path]
	e.sizeCacheMu.RUnlock()
	if !ok || time.Since(ent.updatedAt) > 60*time.Second {
		return 0, false
	}
	return ent.size, true
}

func (e *Explorer) computeAndCacheDirSize(path string) int64 {
	if sz, ok := e.getCachedDirSize(path); ok {
		return sz
	}
	sz, _ := quickDirStats(path, 120000)
	e.sizeCacheMu.Lock()
	e.dirSizeCache[path] = dirSizeCacheEntry{size: sz, updatedAt: time.Now()}
	e.sizeCacheMu.Unlock()
	return sz
}

// DirSizes calculates the total size of every direct child directory inside dirPath in parallel
// with a 60-second in-memory cache so repeated visits are instantaneous.
func (e *Explorer) DirSizes(dirPath string) (map[string]int64, error) {
	clean, _, err := e.validatePath(dirPath)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(clean)
	if err != nil {
		return nil, err
	}

	var dirs []string
	for _, entry := range entries {
		if entry.IsDir() {
			dirs = append(dirs, filepath.Join(clean, entry.Name()))
		}
	}

	out := make(map[string]int64, len(dirs))
	var outMu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)

	for _, d := range dirs {
		wg.Add(1)
		go func(p string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			sz := e.computeAndCacheDirSize(p)
			outMu.Lock()
			out[p] = sz
			outMu.Unlock()
		}(d)
	}
	wg.Wait()
	return out, nil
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

// SummariesForPaths builds RootSummary cards for a custom list of allowed folder paths
// (used when a user has folder-level scope restrictions).
func (e *Explorer) SummariesForPaths(paths []string) []RootSummary {
	out := make([]RootSummary, 0, len(paths))
	for _, p := range paths {
		resolved, _, err := e.validatePath(p)
		if err != nil {
			continue
		}
		label := fmt.Sprintf("%s (%s)", filepath.Base(resolved), resolved)
		rs := RootSummary{Label: label, Path: resolved}
		if st, err := os.Stat(resolved); err == nil && st.IsDir() {
			rs.Exists = true
			bytes, cnt := quickDirStats(resolved, 20000)
			rs.TotalBytes = bytes
			rs.FileCount = cnt
		}
		out = append(out, rs)
	}
	return out
}

// ResolvePath resolves symlinks and validates that target is within server-allowed roots
// and not in blocked paths, returning the canonical path for user folder-scope checks.
func (e *Explorer) ResolvePath(target string) (string, error) {
	resolved, _, err := e.validatePath(target)
	return resolved, err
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

func (e *Explorer) resolvedRoots() []string {
	out := make([]string, len(e.allowedRoots))
	for i, root := range e.allowedRoots {
		if r, err := filepath.EvalSymlinks(root); err == nil {
			out[i] = r
		} else {
			out[i] = root
		}
	}
	return out
}

// validatePath resolves symlinks (walking up to the deepest existing ancestor if target
// doesn't exist yet) and verifies the resulting path is inside an allowed root.
func (e *Explorer) validatePath(target string) (string, string, error) {
	if target == "" {
		target = e.allowedRoots[0]
	}
	clean := filepath.Clean(target)
	if !filepath.IsAbs(clean) {
		return "", "", errors.New("đường dẫn phải là đường dẫn tuyệt đối")
	}

	resolved, err := resolvePathWithNonExistentTail(clean)
	if err != nil {
		return "", "", err
	}
	if e.isBlockedPath(resolved) {
		return "", "", errors.New("thư mục chứa cấu hình bảo mật hệ thống không được phép truy cập qua trình duyệt tệp")
	}

	for _, rootResolved := range e.resolvedRoots() {
		if resolved == rootResolved || strings.HasPrefix(resolved, rootResolved+string(os.PathSeparator)) {
			return resolved, rootResolved, nil
		}
	}
	return "", "", errors.New("đường dẫn nằm ngoài phạm vi quản trị được phép")
}

func resolvePathWithNonExistentTail(clean string) (string, error) {
	if r, err := filepath.EvalSymlinks(clean); err == nil {
		return r, nil
	}
	var tail []string
	cur := clean
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		tail = append([]string{filepath.Base(cur)}, tail...)
		cur = parent
		if r, err := filepath.EvalSymlinks(cur); err == nil {
			parts := append([]string{r}, tail...)
			return filepath.Join(parts...), nil
		}
	}
	return clean, nil
}

func (e *Explorer) isProtectedRoot(clean string) bool {
	for _, root := range e.resolvedRoots() {
		if clean == root {
			return true
		}
		// Prevent deleting an ancestor of any allowed root
		if strings.HasPrefix(root, clean+string(os.PathSeparator)) {
			return true
		}
	}
	return false
}

func buildFileEntry(fullPath string, info os.FileInfo) FileEntry {
	name := info.Name()
	ext := strings.ToLower(filepath.Ext(name))
	isDir := info.IsDir()
	return FileEntry{
		Name:      name,
		Path:      fullPath,
		IsDir:     isDir,
		Size:      info.Size(),
		ModTime:   info.ModTime(),
		IsImage:   !isDir && isImageExt(ext),
		IsText:    !isDir && isTextFile(name, ext),
		Extension: ext,
	}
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
		name := entry.Name()
		if strings.HasPrefix(name, ".nexus-upload-") || strings.HasPrefix(name, ".nexus-part-") || strings.HasPrefix(name, ".nexus-resume-") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		fullPath := filepath.Join(clean, name)
		if e.isBlockedPath(fullPath) {
			continue
		}
		fe := buildFileEntry(fullPath, info)
		if fe.IsDir {
			if cachedSz, ok := e.getCachedDirSize(fullPath); ok {
				fe.Size = cachedSz
			} else {
				fe.Size = -1
			}
		}
		list = append(list, fe)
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

func (e *Explorer) ReadTextPreview(filePath string, maxBytes int64) (TextPreviewResult, error) {
	clean, _, err := e.validatePath(filePath)
	if err != nil {
		return TextPreviewResult{}, err
	}
	st, err := os.Stat(clean)
	if err != nil {
		return TextPreviewResult{}, err
	}
	if st.IsDir() {
		return TextPreviewResult{}, errors.New("đây là thư mục, không phải tệp văn bản")
	}
	if maxBytes <= 0 || maxBytes > MaxPreviewBytes {
		maxBytes = MaxPreviewBytes
	}
	f, err := os.Open(clean)
	if err != nil {
		return TextPreviewResult{}, err
	}
	defer f.Close()

	truncated := false
	// If file is larger than maxBytes (e.g. huge log file), read the tail
	if st.Size() > maxBytes {
		truncated = true
		_, _ = f.Seek(st.Size()-maxBytes, io.SeekStart)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes))
	if err != nil {
		return TextPreviewResult{}, err
	}
	return TextPreviewResult{
		Path:      clean,
		Content:   string(raw),
		Truncated: truncated,
		TotalSize: st.Size(),
	}, nil
}

// WriteTextFile writes or creates a text file safely inside an allowed root.
func (e *Explorer) WriteTextFile(filePath, content string) (FileEntry, error) {
	if int64(len(content)) > MaxEditWriteSize {
		return FileEntry{}, fmt.Errorf("nội dung vượt quá giới hạn chỉnh sửa trực tiếp (%d MB)", MaxEditWriteSize/(1024*1024))
	}
	clean, _, err := e.validatePath(filePath)
	if err != nil {
		return FileEntry{}, err
	}

	mode := os.FileMode(0644)
	var origUID, origGID int
	hasOrigOwner := false

	if st, err := os.Stat(clean); err == nil {
		if st.IsDir() {
			return FileEntry{}, errors.New("không thể ghi nội dung lên một thư mục")
		}
		mode = st.Mode().Perm()
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			origUID = int(sys.Uid)
			origGID = int(sys.Gid)
			hasOrigOwner = true
		}
	}

	dir := filepath.Dir(clean)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return FileEntry{}, err
	}
	if !hasOrigOwner {
		origUID, origGID, hasOrigOwner = dirOwner(dir)
	}

	if err := atomicWriteStream(dir, clean, strings.NewReader(content), mode, hasOrigOwner, origUID, origGID); err != nil {
		return FileEntry{}, err
	}

	info, err := os.Stat(clean)
	if err != nil {
		return FileEntry{}, err
	}
	return buildFileEntry(clean, info), nil
}

// SaveUploadStream streams an uploaded file into destDir/relPath, automatically
// creating intermediate subdirectories and overwriting existing files if duplicate.
func (e *Explorer) SaveUploadStream(destDir, relPath string, src io.Reader) (UploadFileResult, error) {
	cleanDir, _, err := e.validatePath(destDir)
	if err != nil {
		return UploadFileResult{}, err
	}
	dirInfo, err := os.Stat(cleanDir)
	if err != nil || !dirInfo.IsDir() {
		return UploadFileResult{}, errors.New("thư mục đích không tồn tại")
	}

	sanitizedRel, err := sanitizeRelPath(relPath)
	if err != nil {
		return UploadFileResult{}, err
	}

	targetPath := filepath.Join(cleanDir, sanitizedRel)
	cleanTarget, _, err := e.validatePath(targetPath)
	if err != nil {
		return UploadFileResult{}, err
	}

	// Ensure cleanTarget is strictly inside cleanDir
	if !strings.HasPrefix(cleanTarget, cleanDir+string(os.PathSeparator)) {
		return UploadFileResult{}, errors.New("đường dẫn tệp tải lên không hợp lệ")
	}

	mode := os.FileMode(0644)
	overwritten := false
	var ownerUID, ownerGID int
	hasOwner := false

	if st, err := os.Stat(cleanTarget); err == nil {
		if st.IsDir() {
			return UploadFileResult{}, fmt.Errorf("không thể ghi đè '%s' vì trùng tên với một thư mục đang có", sanitizedRel)
		}
		overwritten = true
		mode = st.Mode().Perm()
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			ownerUID = int(sys.Uid)
			ownerGID = int(sys.Gid)
			hasOwner = true
		}
	}

	parentDir := filepath.Dir(cleanTarget)
	baseUID, baseGID, hasBaseOwner := dirOwner(cleanDir)
	if err := mkdirAllWithOwner(parentDir, 0755, hasBaseOwner, baseUID, baseGID); err != nil {
		return UploadFileResult{}, err
	}
	if !hasOwner {
		ownerUID, ownerGID, hasOwner = dirOwner(parentDir)
	}

	if err := atomicWriteStream(parentDir, cleanTarget, src, mode, hasOwner, ownerUID, ownerGID); err != nil {
		return UploadFileResult{}, err
	}

	st, err := os.Stat(cleanTarget)
	if err != nil {
		return UploadFileResult{}, err
	}
	return UploadFileResult{
		Name:        sanitizedRel,
		Path:        cleanTarget,
		Size:        st.Size(),
		Overwritten: overwritten,
	}, nil
}

// DeletePath removes a file or directory strictly inside an allowed root.
func (e *Explorer) DeletePath(targetPath string) error {
	clean, _, err := e.validatePath(targetPath)
	if err != nil {
		return err
	}
	if e.isProtectedRoot(clean) {
		return errors.New("không được phép xóa thư mục gốc quản trị")
	}
	if _, err := os.Lstat(clean); err != nil {
		return errors.New("tệp hoặc thư mục không tồn tại")
	}
	return os.RemoveAll(clean)
}

// CreateDir creates a new folder inside parentDir.
func (e *Explorer) CreateDir(parentDir, name string) (FileEntry, error) {
	cleanParent, _, err := e.validatePath(parentDir)
	if err != nil {
		return FileEntry{}, err
	}
	cleanName, err := validateSingleName(name)
	if err != nil {
		return FileEntry{}, err
	}
	target := filepath.Join(cleanParent, cleanName)
	cleanTarget, _, err := e.validatePath(target)
	if err != nil {
		return FileEntry{}, err
	}
	if _, err := os.Lstat(cleanTarget); err == nil {
		return FileEntry{}, errors.New("tên thư mục hoặc tệp đã tồn tại")
	}
	uid, gid, hasOwner := dirOwner(cleanParent)
	if err := os.Mkdir(cleanTarget, 0755); err != nil {
		return FileEntry{}, err
	}
	if os.Geteuid() == 0 && hasOwner {
		_ = os.Chown(cleanTarget, uid, gid)
	}
	info, err := os.Stat(cleanTarget)
	if err != nil {
		return FileEntry{}, err
	}
	return buildFileEntry(cleanTarget, info), nil
}

// RenamePath renames a file or directory within its current parent directory.
func (e *Explorer) RenamePath(oldPath, newName string) (FileEntry, error) {
	cleanOld, _, err := e.validatePath(oldPath)
	if err != nil {
		return FileEntry{}, err
	}
	if e.isProtectedRoot(cleanOld) {
		return FileEntry{}, errors.New("không được phép đổi tên thư mục gốc quản trị")
	}
	cleanName, err := validateSingleName(newName)
	if err != nil {
		return FileEntry{}, err
	}
	newPath := filepath.Join(filepath.Dir(cleanOld), cleanName)
	cleanNew, _, err := e.validatePath(newPath)
	if err != nil {
		return FileEntry{}, err
	}
	if cleanOld == cleanNew {
		info, err := os.Stat(cleanOld)
		if err != nil {
			return FileEntry{}, err
		}
		return buildFileEntry(cleanOld, info), nil
	}
	if _, err := os.Lstat(cleanNew); err == nil {
		return FileEntry{}, errors.New("đã tồn tại tệp hoặc thư mục trùng tên")
	}
	if err := os.Rename(cleanOld, cleanNew); err != nil {
		return FileEntry{}, err
	}
	info, err := os.Stat(cleanNew)
	if err != nil {
		return FileEntry{}, err
	}
	return buildFileEntry(cleanNew, info), nil
}

func sanitizeRelPath(rel string) (string, error) {
	rel = strings.ReplaceAll(strings.TrimSpace(rel), "\\", "/")
	rel = strings.TrimLeft(rel, "/")
	if rel == "" {
		return "", errors.New("tên tệp tải lên trống")
	}
	parts := strings.Split(rel, "/")
	var cleanParts []string
	for _, p := range parts {
		if p == "" || p == "." {
			continue
		}
		if p == ".." || strings.ContainsRune(p, 0) {
			return "", errors.New("tên tệp chứa ký tự hoặc đường dẫn không hợp lệ")
		}
		cleanParts = append(cleanParts, p)
	}
	if len(cleanParts) == 0 {
		return "", errors.New("tên tệp tải lên không hợp lệ")
	}
	return filepath.Join(cleanParts...), nil
}

func validateSingleName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." {
		return "", errors.New("tên không hợp lệ")
	}
	if strings.ContainsAny(name, "/\\") || strings.ContainsRune(name, 0) {
		return "", errors.New("tên không được chứa dấu / hoặc \\")
	}
	return name, nil
}

func dirOwner(dir string) (int, int, bool) {
	if st, err := os.Stat(dir); err == nil {
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			return int(sys.Uid), int(sys.Gid), true
		}
	}
	return 0, 0, false
}

func mkdirAllWithOwner(dir string, perm os.FileMode, hasOwner bool, uid, gid int) error {
	if _, err := os.Stat(dir); err == nil {
		return nil
	}
	// Collect missing dirs from leaf up
	var missing []string
	cur := dir
	for {
		if _, err := os.Stat(cur); err == nil {
			break
		}
		missing = append(missing, cur)
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	if err := os.MkdirAll(dir, perm); err != nil {
		return err
	}
	if os.Geteuid() == 0 && hasOwner {
		for _, m := range missing {
			_ = os.Chown(m, uid, gid)
		}
	}
	return nil
}

func atomicWriteStream(dir, finalPath string, src io.Reader, mode os.FileMode, hasOwner bool, uid, gid int) error {
	tmp, err := os.CreateTemp(dir, ".nexus-upload-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	success := false
	defer func() {
		if !success {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := io.Copy(tmp, src); err != nil {
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		return err
	}
	if os.Geteuid() == 0 && hasOwner {
		_ = tmp.Chown(uid, gid)
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return err
	}
	success = true
	return nil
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
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")

	// Only allow inline rendering for safe raster image formats (NEVER .svg, .html, .js to block Same-Origin Stored XSS)
	safeInlineRaster := false
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".ico":
		safeInlineRaster = true
	}
	if safeInlineRaster {
		if ct := mime.TypeByExtension(ext); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, filepath.Base(clean)))
	}
	http.ServeFile(w, r, clean)
}

func isImageExt(ext string) bool {
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".bmp", ".ico":
		return true
	}
	return false
}

func isTextFile(name, ext string) bool {
	lower := strings.ToLower(name)
	if strings.HasPrefix(lower, "dockerfile") ||
		strings.HasPrefix(lower, ".env") ||
		strings.HasPrefix(lower, ".git") ||
		strings.HasPrefix(lower, ".docker") ||
		lower == "makefile" ||
		lower == "caddyfile" ||
		lower == "default" ||
		lower == "app" ||
		lower == "readme" ||
		lower == "license" {
		return true
	}
	switch ext {
	case ".yml", ".yaml", ".json", ".toml", ".conf", ".cfg", ".ini", ".log", ".txt", ".md",
		".py", ".go", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".csproj", ".sln",
		".html", ".htm", ".css", ".scss", ".sh", ".bash", ".zsh", ".sql", ".service", ".xml",
		".csv", ".tsv", ".env", ".example", ".sample", ".properties", ".php", ".java", ".rs",
		".c", ".cpp", ".h", ".hpp", ".vue", ".svelte", ".bat", ".ps1", ".mod", ".sum":
		return true
	}
	return false
}
