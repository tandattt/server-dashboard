package storage

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const QuickHashWindow = 64 * 1024 // 64 KB sample window (head, middle, tail)

type PreflightItemReq struct {
	RelPath   string `json:"relPath"`
	Size      int64  `json:"size"`
	QuickHash string `json:"quickHash"`
}

type PreflightItemResult struct {
	RelPath      string `json:"relPath"`
	Action       string `json:"action"` // "skip", "resume", "upload"
	ResumeOffset int64  `json:"resumeOffset"`
	Existing     bool   `json:"existing"`
}

type chunkUploadSession struct {
	mu           sync.Mutex
	id           string
	relName      string
	parentDir    string
	targetHash   string
	tmpPath      string
	finalPath    string
	totalSize    int64
	writtenBytes int64
	mode         os.FileMode
	hasOwner     bool
	ownerUID     int
	ownerGID     int
	overwritten  bool
	updatedAt    time.Time
}

func randomUploadID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// ComputeFileQuickHash computes a fast deterministic SHA-256 signature matching the browser's computeQuickHash:
// - If size <= 192 KB: SHA-256 of entire file bytes.
// - If size > 192 KB: SHA-256 of [uint64_be(size) || first 64KB || middle 64KB || last 64KB].
func ComputeFileQuickHash(path string, expectedSize int64) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	size := st.Size()
	if expectedSize >= 0 && size != expectedSize {
		return "", errors.New("size mismatch")
	}

	h := sha256.New()
	if size <= 3*QuickHashWindow {
		if _, err := io.Copy(h, f); err != nil {
			return "", err
		}
		return hex.EncodeToString(h.Sum(nil)), nil
	}

	var sizeBuf [8]byte
	binary.BigEndian.PutUint64(sizeBuf[:], uint64(size))
	_, _ = h.Write(sizeBuf[:])

	buf := make([]byte, QuickHashWindow)
	offsets := []int64{
		0,
		(size / 2) - (QuickHashWindow / 2),
		size - QuickHashWindow,
	}
	for _, off := range offsets {
		if _, err := f.ReadAt(buf, off); err != nil {
			return "", err
		}
		_, _ = h.Write(buf)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func buildResumePartPath(parentDir, cleanTarget string, totalSize int64, quickHash string) (partPath string, targetHash string) {
	th := sha256.Sum256([]byte(filepath.Base(cleanTarget)))
	targetHash = hex.EncodeToString(th[:])[:10]

	ckInput := fmt.Sprintf("%s:%d:%s", cleanTarget, totalSize, strings.ToLower(strings.TrimSpace(quickHash)))
	ck := sha256.Sum256([]byte(ckInput))
	contentKey := hex.EncodeToString(ck[:])[:16]

	partName := fmt.Sprintf(".nexus-resume-%s-%s.part", targetHash, contentKey)
	return filepath.Join(parentDir, partName), targetHash
}

func removeTargetResumeParts(parentDir, targetHash, keepPath string) {
	if targetHash == "" {
		return
	}
	pattern := filepath.Join(parentDir, fmt.Sprintf(".nexus-resume-%s-*.part", targetHash))
	matches, _ := filepath.Glob(pattern)
	for _, m := range matches {
		if keepPath != "" && m == keepPath {
			continue
		}
		_ = os.Remove(m)
	}
}

func (e *Explorer) cleanupStaleUploadsLoop() {
	ticker := time.NewTicker(30 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		// Evict inactive in-memory sessions after 4 hours, WITHOUT deleting disk .nexus-resume-*.part
		// so users can still resume heavy uploads hours or days later!
		cutoff := time.Now().Add(-4 * time.Hour)
		var orphanTempPaths []string

		e.uploadsMu.Lock()
		for id, sess := range e.uploads {
			sess.mu.Lock()
			isStale := sess.updatedAt.Before(cutoff)
			tp := sess.tmpPath
			sess.mu.Unlock()
			if isStale {
				delete(e.uploads, id)
				// Only delete non-resumable anonymous temp files
				if strings.Contains(filepath.Base(tp), ".nexus-part-") {
					orphanTempPaths = append(orphanTempPaths, tp)
				}
			}
		}
		e.uploadsMu.Unlock()

		for _, p := range orphanTempPaths {
			_ = os.Remove(p)
		}
	}
}

// PreflightUpload inspects each file before transfer to decide whether to:
// - "skip"   (file exists on server with identical size & quickHash, and forceOverwrite == false)
// - "resume" (a matching .nexus-resume-*.part file exists from an interrupted/paused upload)
// - "upload" (new file, modified file, or forceOverwrite == true)
func (e *Explorer) PreflightUpload(destDir string, items []PreflightItemReq, forceOverwrite bool) ([]PreflightItemResult, error) {
	cleanDir, _, err := e.validatePath(destDir)
	if err != nil {
		return nil, err
	}
	dirInfo, err := os.Stat(cleanDir)
	if err != nil || !dirInfo.IsDir() {
		return nil, errors.New("thư mục đích không tồn tại")
	}

	results := make([]PreflightItemResult, 0, len(items))
	for _, it := range items {
		res := PreflightItemResult{
			RelPath: it.RelPath,
			Action:  "upload",
		}
		sanitizedRel, err := sanitizeRelPath(it.RelPath)
		if err != nil {
			results = append(results, res)
			continue
		}
		targetPath := filepath.Join(cleanDir, sanitizedRel)
		cleanTarget, _, err := e.validatePath(targetPath)
		if err != nil || !strings.HasPrefix(cleanTarget, cleanDir+string(os.PathSeparator)) {
			results = append(results, res)
			continue
		}

		if st, err := os.Stat(cleanTarget); err == nil && !st.IsDir() {
			res.Existing = true
			if !forceOverwrite && st.Size() == it.Size && it.QuickHash != "" {
				if serverHash, herr := ComputeFileQuickHash(cleanTarget, it.Size); herr == nil && strings.EqualFold(serverHash, it.QuickHash) {
					res.Action = "skip"
					res.ResumeOffset = it.Size
					results = append(results, res)
					continue
				}
			}
		}

		// Check if a resumable .part exists for this exact version of the file
		if !forceOverwrite && it.QuickHash != "" && it.Size > 0 {
			parentDir := filepath.Dir(cleanTarget)
			partPath, _ := buildResumePartPath(parentDir, cleanTarget, it.Size, it.QuickHash)
			if pst, perr := os.Stat(partPath); perr == nil && !pst.IsDir() {
				pSize := pst.Size()
				if pSize > 0 && pSize < it.Size {
					res.Action = "resume"
					res.ResumeOffset = pSize
				} else if pSize >= it.Size {
					// Already fully uploaded in .part but wasn't finalized yet; re-verify from totalSize or re-upload tail
					res.Action = "resume"
					res.ResumeOffset = it.Size
				}
			}
		}

		results = append(results, res)
	}

	return results, nil
}

// InitChunkUpload prepares or resumes a disk-backed .part file inside destDir.
// Returns (uploadID, resumeOffset, skippedIfIdentical, error).
func (e *Explorer) InitChunkUpload(destDir, relPath string, totalSize int64, quickHash string, forceOverwrite bool) (string, int64, bool, error) {
	if totalSize < 0 {
		return "", 0, false, errors.New("kích thước tệp không hợp lệ")
	}
	cleanDir, _, err := e.validatePath(destDir)
	if err != nil {
		return "", 0, false, err
	}
	dirInfo, err := os.Stat(cleanDir)
	if err != nil || !dirInfo.IsDir() {
		return "", 0, false, errors.New("thư mục đích không tồn tại")
	}

	sanitizedRel, err := sanitizeRelPath(relPath)
	if err != nil {
		return "", 0, false, err
	}

	targetPath := filepath.Join(cleanDir, sanitizedRel)
	cleanTarget, _, err := e.validatePath(targetPath)
	if err != nil {
		return "", 0, false, err
	}
	if !strings.HasPrefix(cleanTarget, cleanDir+string(os.PathSeparator)) {
		return "", 0, false, errors.New("đường dẫn tệp tải lên không hợp lệ")
	}

	mode := os.FileMode(0644)
	overwritten := false
	var ownerUID, ownerGID int
	hasOwner := false

	if st, err := os.Stat(cleanTarget); err == nil {
		if st.IsDir() {
			return "", 0, false, fmt.Errorf("không thể ghi đè '%s' vì trùng tên với một thư mục đang có", sanitizedRel)
		}
		overwritten = true
		mode = st.Mode().Perm()
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			ownerUID = int(sys.Uid)
			ownerGID = int(sys.Gid)
			hasOwner = true
		}

		// Double-check unchanged skip if quickHash matches and forceOverwrite is false
		if !forceOverwrite && st.Size() == totalSize && quickHash != "" {
			if serverHash, herr := ComputeFileQuickHash(cleanTarget, totalSize); herr == nil && strings.EqualFold(serverHash, quickHash) {
				return "", totalSize, true, nil
			}
		}
	}

	parentDir := filepath.Dir(cleanTarget)
	baseUID, baseGID, hasBaseOwner := dirOwner(cleanDir)
	if err := mkdirAllWithOwner(parentDir, 0755, hasBaseOwner, baseUID, baseGID); err != nil {
		return "", 0, false, err
	}
	if !hasOwner {
		ownerUID, ownerGID, hasOwner = dirOwner(parentDir)
	}

	var tmpPath, targetHash string
	var resumeOffset int64

	if quickHash != "" {
		tmpPath, targetHash = buildResumePartPath(parentDir, cleanTarget, totalSize, quickHash)
		if forceOverwrite {
			_ = os.Remove(tmpPath)
		}
		if pst, perr := os.Stat(tmpPath); perr == nil && !pst.IsDir() {
			if pst.Size() <= totalSize {
				resumeOffset = pst.Size()
			} else {
				_ = os.Truncate(tmpPath, 0)
				resumeOffset = 0
			}
		} else {
			f, cerr := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
			if cerr != nil {
				return "", 0, false, cerr
			}
			_ = f.Close()
		}
	} else {
		tmp, cerr := os.CreateTemp(parentDir, ".nexus-part-*")
		if cerr != nil {
			return "", 0, false, cerr
		}
		tmpPath = tmp.Name()
		_ = tmp.Close()
	}

	id := randomUploadID()
	sess := &chunkUploadSession{
		id:           id,
		relName:      sanitizedRel,
		parentDir:    parentDir,
		targetHash:   targetHash,
		tmpPath:      tmpPath,
		finalPath:    cleanTarget,
		totalSize:    totalSize,
		writtenBytes: resumeOffset,
		mode:         mode,
		hasOwner:     hasOwner,
		ownerUID:     ownerUID,
		ownerGID:     ownerGID,
		overwritten:  overwritten,
		updatedAt:    time.Now(),
	}

	e.uploadsMu.Lock()
	e.uploads[id] = sess
	e.uploadsMu.Unlock()

	return id, resumeOffset, false, nil
}

// AppendChunkUpload writes a binary chunk at the exact byte offset (idempotent on chunk retry).
func (e *Explorer) AppendChunkUpload(uploadID string, offset int64, src io.Reader) (int64, error) {
	e.uploadsMu.Lock()
	sess, ok := e.uploads[uploadID]
	e.uploadsMu.Unlock()
	if !ok {
		return 0, errors.New("phiên tải lên không tồn tại hoặc đã hết hạn")
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()

	if offset < 0 || offset > sess.writtenBytes {
		return sess.writtenBytes, fmt.Errorf("offset không khớp (nhận %d, hiện tại %d)", offset, sess.writtenBytes)
	}

	f, err := os.OpenFile(sess.tmpPath, os.O_WRONLY, 0600)
	if err != nil {
		return sess.writtenBytes, err
	}
	defer f.Close()

	if offset < sess.writtenBytes {
		if err := f.Truncate(offset); err != nil {
			return sess.writtenBytes, err
		}
		sess.writtenBytes = offset
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return sess.writtenBytes, err
	}

	n, err := io.Copy(f, src)
	sess.writtenBytes += n
	sess.updatedAt = time.Now()
	if err != nil {
		return sess.writtenBytes, err
	}
	return sess.writtenBytes, nil
}

// CompleteChunkUpload finalizes permissions/ownership, removes older .part siblings, and atomically moves into place.
func (e *Explorer) CompleteChunkUpload(uploadID string) (UploadFileResult, error) {
	e.uploadsMu.Lock()
	sess, ok := e.uploads[uploadID]
	if ok {
		delete(e.uploads, uploadID)
	}
	e.uploadsMu.Unlock()

	if !ok {
		return UploadFileResult{}, errors.New("phiên tải lên không tồn tại hoặc đã hoàn tất")
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()

	if sess.totalSize > 0 && sess.writtenBytes != sess.totalSize {
		return UploadFileResult{}, fmt.Errorf("dung lượng tệp chưa đủ (%d / %d bytes)", sess.writtenBytes, sess.totalSize)
	}

	if err := os.Chmod(sess.tmpPath, sess.mode); err != nil {
		return UploadFileResult{}, err
	}
	if os.Geteuid() == 0 && sess.hasOwner {
		_ = os.Chown(sess.tmpPath, sess.ownerUID, sess.ownerGID)
	}
	if err := os.Rename(sess.tmpPath, sess.finalPath); err != nil {
		return UploadFileResult{}, err
	}

	// Clean up any stale .nexus-resume-<targetHash>-*.part files from older versions of this file
	removeTargetResumeParts(sess.parentDir, sess.targetHash, "")

	st, err := os.Stat(sess.finalPath)
	size := sess.writtenBytes
	if err == nil {
		size = st.Size()
	}

	return UploadFileResult{
		Name:        sess.relName,
		Path:        sess.finalPath,
		Size:        size,
		Overwritten: sess.overwritten,
	}, nil
}

// AbortChunkUpload closes an active upload session.
// If deletePart is true, deletes the partial .part file on disk; if false (Pause), preserves .part for instant resume!
func (e *Explorer) AbortChunkUpload(uploadID string, deletePart bool) {
	e.uploadsMu.Lock()
	sess, ok := e.uploads[uploadID]
	if ok {
		delete(e.uploads, uploadID)
	}
	e.uploadsMu.Unlock()

	if !ok || !deletePart {
		return
	}
	sess.mu.Lock()
	tp := sess.tmpPath
	parent := sess.parentDir
	th := sess.targetHash
	sess.mu.Unlock()
	_ = os.Remove(tp)
	removeTargetResumeParts(parent, th, "")
}
