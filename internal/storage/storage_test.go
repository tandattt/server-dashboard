package storage

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExplorerUploadOverwriteEditRenameDelete(t *testing.T) {
	root := t.TempDir()
	ex := NewExplorer([]string{root})

	// 1. Upload nested file
	res1, err := ex.SaveUploadStream(root, "sub/hello.txt", strings.NewReader("v1"))
	if err != nil {
		t.Fatalf("upload failed: %v", err)
	}
	if res1.Overwritten || res1.Size != 2 {
		t.Fatalf("unexpected upload result: %+v", res1)
	}

	// 2. Overwrite duplicate file
	res2, err := ex.SaveUploadStream(root, "sub/hello.txt", strings.NewReader("version-2"))
	if err != nil {
		t.Fatalf("overwrite upload failed: %v", err)
	}
	if !res2.Overwritten || res2.Size != 9 {
		t.Fatalf("expected overwrite, got %+v", res2)
	}

	// 3. Reject traversal in upload relative path
	if _, err := ex.SaveUploadStream(root, "../escape.txt", strings.NewReader("bad")); err == nil {
		t.Fatalf("expected error on path traversal")
	}

	// 4. Read & Edit file
	prev, err := ex.ReadTextPreview(res2.Path, MaxPreviewBytes)
	if err != nil || prev.Content != "version-2" || prev.Truncated {
		t.Fatalf("unexpected preview: %+v err=%v", prev, err)
	}

	updated, err := ex.WriteTextFile(res2.Path, "edited content")
	if err != nil || updated.Size != int64(len("edited content")) {
		t.Fatalf("write failed: %+v err=%v", updated, err)
	}

	// 5. Rename file
	renamed, err := ex.RenamePath(res2.Path, "renamed.txt")
	if err != nil || renamed.Name != "renamed.txt" {
		t.Fatalf("rename failed: %+v err=%v", renamed, err)
	}

	// 6. Create dir
	dirEntry, err := ex.CreateDir(root, "newfolder")
	if err != nil || !dirEntry.IsDir {
		t.Fatalf("mkdir failed: %+v err=%v", dirEntry, err)
	}

	// 7. Protect root from deletion
	if err := ex.DeletePath(root); err == nil {
		t.Fatalf("root directory must not be deletable")
	}

	// 8. Delete file and folder
	if err := ex.DeletePath(renamed.Path); err != nil {
		t.Fatalf("delete file failed: %v", err)
	}
	if err := ex.DeletePath(filepath.Join(root, "sub")); err != nil {
		t.Fatalf("delete folder failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "sub")); !os.IsNotExist(err) {
		t.Fatalf("folder should be deleted")
	}
}
