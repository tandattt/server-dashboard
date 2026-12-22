package storage

import (
	"crypto/rand"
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

type chunkUploadSession struct {
	mu           sync.Mutex
	id           string
	relName      string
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

func (e *Explorer) cleanupStaleUploadsLoop() {
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		cutoff := time.Now().Add(-2 * time.Hour)
		var stalePaths []string

		e.uploadsMu.Lock()
		for id, sess := range e.uploads {
			sess.mu.Lock()
			isStale := sess.updatedAt.Before(cutoff)
			tp := sess.tmpPath
			sess.mu.Unlock()
			if isStale {
				delete(e.uploads, id)
				stalePaths = append(stalePaths, tp)
			}
		}
		e.uploadsMu.Unlock()

		for _, p := range stalePaths {
			_ = os.Remove(p)
		}
	}
}

// InitChunkUpload prepares a temporary file inside destDir for streaming multi-chunk uploads
// (allowing multi-GB uploads even behind Cloudflare Tunnel's 100MB per-request limit).
func (e *Explorer) InitChunkUpload(destDir, relPath string, totalSize int64) (string, error) {
	if totalSize < 0 {
		return "", errors.New("kích thước tệp không hợp lệ")
	}
	cleanDir, _, err := e.validatePath(destDir)
	if err != nil {
		return "", err
	}
	dirInfo, err := os.Stat(cleanDir)
	if err != nil || !dirInfo.IsDir() {
		return "", errors.New("thư mục đích không tồn tại")
	}

	sanitizedRel, err := sanitizeRelPath(relPath)
	if err != nil {
		return "", err
	}

	targetPath := filepath.Join(cleanDir, sanitizedRel)
	cleanTarget, _, err := e.validatePath(targetPath)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(cleanTarget, cleanDir+string(os.PathSeparator)) {
		return "", errors.New("đường dẫn tệp tải lên không hợp lệ")
	}

	mode := os.FileMode(0644)
	overwritten := false
	var ownerUID, ownerGID int
	hasOwner := false

	if st, err := os.Stat(cleanTarget); err == nil {
		if st.IsDir() {
			return "", fmt.Errorf("không thể ghi đè '%s' vì trùng tên với một thư mục đang có", sanitizedRel)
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
		return "", err
	}
	if !hasOwner {
		ownerUID, ownerGID, hasOwner = dirOwner(parentDir)
	}

	tmp, err := os.CreateTemp(parentDir, ".nexus-part-*")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()

	id := randomUploadID()
	sess := &chunkUploadSession{
		id:          id,
		relName:     sanitizedRel,
		tmpPath:     tmpPath,
		finalPath:   cleanTarget,
		totalSize:   totalSize,
		mode:        mode,
		hasOwner:    hasOwner,
		ownerUID:    ownerUID,
		ownerGID:    ownerGID,
		overwritten: overwritten,
		updatedAt:   time.Now(),
	}

	e.uploadsMu.Lock()
	e.uploads[id] = sess
	e.uploadsMu.Unlock()

	return id, nil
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

	// If retrying a partially failed chunk, rewind cleanly to offset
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

// CompleteChunkUpload finalizes permissions/ownership and atomically moves the temp file into place.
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

	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(sess.tmpPath)
		}
	}()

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
	cleanup = false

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

// AbortChunkUpload cancels an active chunked upload and immediately deletes its temporary file.
func (e *Explorer) AbortChunkUpload(uploadID string) {
	e.uploadsMu.Lock()
	sess, ok := e.uploads[uploadID]
	if ok {
		delete(e.uploads, uploadID)
	}
	e.uploadsMu.Unlock()

	if !ok {
		return
	}
	sess.mu.Lock()
	tp := sess.tmpPath
	sess.mu.Unlock()
	_ = os.Remove(tp)
}
