import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Folder,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  ArrowUp,
  HardDrive,
  Terminal,
  Download,
  Upload,
  FolderPlus,
  FilePlus,
  Pencil,
  Trash2,
  Save,
  X,
  Check,
  Search,
  RefreshCw,
  AlertTriangle,
  FolderUp,
} from 'lucide-react';
import { RootSummary, BrowseResponse, FileEntry } from '../types';
import { apiFetch, formatBytes, getToken, rawFileUrl } from '../api';
import { useFeedback } from './Feedback';

interface Props {
  initialPath?: string;
  onOpenTerminalAt: (dir: string) => void;
}

interface QueuedFile {
  file: globalThis.File;
  relPath: string;
}

interface UploadProgressState {
  targetDir: string;
  totalFiles: number;
  totalBytes: number;
  loadedBytes: number;
  percent: number;
}

interface UploadResponse {
  ok: boolean;
  uploaded: number;
  overwritten: number;
  totalBytes: number;
  errors?: string[];
}

// Recursively extract files and folder structures from drag-and-drop DataTransfer
async function extractDroppedFiles(dt: DataTransfer): Promise<QueuedFile[]> {
  const results: QueuedFile[] = [];

  const readAllEntries = (reader: any): Promise<any[]> =>
    new Promise((resolve, reject) => {
      const all: any[] = [];
      const pump = () => {
        reader.readEntries(
          (batch: any[]) => {
            if (!batch || batch.length === 0) {
              resolve(all);
            } else {
              all.push(...batch);
              pump();
            }
          },
          (err: any) => reject(err)
        );
      };
      pump();
    });

  const walkEntry = async (entry: any, prefix: string): Promise<void> => {
    if (!entry) return;
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        entry.file(
          (f: globalThis.File) => {
            results.push({ file: f, relPath: prefix ? `${prefix}/${f.name}` : f.name });
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      try {
        const children = await readAllEntries(reader);
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        for (const child of children) {
          await walkEntry(child, nextPrefix);
        }
      } catch {
        // Ignore unreadable subfolder
      }
    }
  };

  if (dt.items && dt.items.length > 0) {
    const entries: any[] = [];
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i] as any;
      if (item.kind === 'file') {
        const entry = item.webkitGetAsEntry?.();
        if (entry) {
          entries.push(entry);
        }
      }
    }
    if (entries.length > 0) {
      for (const entry of entries) {
        await walkEntry(entry, '');
      }
      return results;
    }
  }

  // Fallback for browsers without webkitGetAsEntry
  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      const rel = (f as any).webkitRelativePath || f.name;
      results.push({ file: f, relPath: rel });
    }
  }

  return results;
}

function uploadBatchXHR(
  destDir: string,
  batch: QueuedFile[],
  onProgress: (loadedBytes: number) => void
): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const item of batch) {
      fd.append('path', item.relPath);
      fd.append('file', item.file, item.file.name);
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/storage/upload?dir=${encodeURIComponent(destDir)}`);
    const token = getToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      let data: any = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = { error: xhr.responseText };
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as UploadResponse);
      } else {
        reject(new Error(data?.error || `HTTP ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error('Lỗi kết nối mạng khi tải tệp lên'));
    xhr.send(fd);
  });
}

export const StorageView: React.FC<Props> = ({ initialPath, onOpenTerminalAt }) => {
  const { toast, confirmDialog } = useFeedback();
  const [roots, setRoots] = useState<RootSummary[]>([]);
  const [browse, setBrowse] = useState<BrowseResponse | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileEntry | null>(null);
  const [textPreview, setTextPreview] = useState<string>('');
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [forceTextView, setForceTextView] = useState(false);

  // Editor state
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);

  // Multi-select, search, create, rename state
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [filterText, setFilterText] = useState('');
  const [createMode, setCreateMode] = useState<'dir' | 'file' | null>(null);
  const [createName, setCreateName] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Drag & Drop + Upload progress state
  const [dragOverList, setDragOverList] = useState(false);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const isDirty = editing && editContent !== textPreview;

  const loadRoots = useCallback(async () => {
    try {
      const res = await apiFetch<{ roots: RootSummary[] }>('/api/storage/roots');
      setRoots(res.roots || []);
    } catch (e) {
      console.error(e);
    }
  }, []);

  const loadFileContent = useCallback(async (entry: FileEntry, openEditorImmediately = false) => {
    setLoadingPreview(true);
    setPreviewTruncated(false);
    try {
      const res = await apiFetch<{ content: string; truncated?: boolean }>(
        `/api/storage/preview?path=${encodeURIComponent(entry.path)}`
      );
      setTextPreview(res.content);
      setPreviewTruncated(!!res.truncated);
      if (openEditorImmediately && !res.truncated) {
        setEditContent(res.content);
        setEditing(true);
      } else {
        setEditing(false);
      }
    } catch (e: any) {
      setTextPreview(`Không thể đọc tệp: ${e.message}`);
      setEditing(false);
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  const openDir = useCallback(
    async (dirPath: string, keepSelectionPath?: string) => {
      try {
        const res = await apiFetch<BrowseResponse>(`/api/storage/browse?path=${encodeURIComponent(dirPath)}`);
        setBrowse(res);
        setCheckedPaths(new Set());
        setFilterText('');
        setRenamingPath(null);

        if (keepSelectionPath) {
          const found = res.entries?.find((e) => e.path === keepSelectionPath && !e.isDir);
          if (found) {
            setSelectedFile(found);
            if (found.isText || forceTextView) {
              loadFileContent(found);
            }
            return;
          }
        }
        setSelectedFile(null);
        setTextPreview('');
        setEditing(false);
        setForceTextView(false);
      } catch (e: any) {
        toast.error('Không thể truy cập thư mục', e.message);
      }
    },
    [forceTextView, loadFileContent, toast]
  );

  useEffect(() => {
    loadRoots();
    openDir(initialPath || '/home/tdat/src');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  const confirmDiscardIfDirty = async (): Promise<boolean> => {
    if (!isDirty) return true;
    return confirmDialog({
      title: 'Bạn có thay đổi chưa lưu',
      message: 'Nội dung đang chỉnh sửa sẽ bị hủy nếu rời khỏi tệp này.',
      target: selectedFile?.name,
      confirmText: 'Bỏ thay đổi',
      variant: 'warning',
    });
  };

  const handleEntryClick = async (entry: FileEntry) => {
    if (renamingPath === entry.path) return;
    if (!(await confirmDiscardIfDirty())) return;

    if (entry.isDir) {
      openDir(entry.path);
      return;
    }
    setSelectedFile(entry);
    setTextPreview('');
    setEditing(false);
    setForceTextView(false);
    setPreviewTruncated(false);
    if (entry.isText) {
      await loadFileContent(entry);
    }
  };

  const handleStartEdit = () => {
    if (!selectedFile || previewTruncated) return;
    setEditContent(textPreview);
    setEditing(true);
  };

  const handleSaveFile = useCallback(async () => {
    if (!selectedFile || saving) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; entry: FileEntry }>('/api/storage/write', {
        method: 'POST',
        body: JSON.stringify({ path: selectedFile.path, content: editContent }),
      });
      setTextPreview(editContent);
      setEditing(false);
      if (res.entry) {
        setSelectedFile(res.entry);
        setBrowse((prev) =>
          prev
            ? {
                ...prev,
                entries: prev.entries.map((item) => (item.path === res.entry.path ? res.entry : item)),
              }
            : prev
        );
      }
      toast.success('Đã lưu tệp thành công', selectedFile.name);
    } catch (e: any) {
      toast.error('Lưu tệp thất bại', e.message);
    } finally {
      setSaving(false);
    }
  }, [editContent, saving, selectedFile, toast]);

  // Ctrl+S / Cmd+S shortcut while editing
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveFile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, handleSaveFile]);

  // Upload queue with smart batching (stays under Cloudflare 100MB per-request limit)
  const performUpload = async (destDir: string, items: QueuedFile[]) => {
    if (!items.length || !destDir) return;

    const MAX_BATCH_BYTES = 45 * 1024 * 1024;
    const MAX_BATCH_FILES = 50;
    const batches: QueuedFile[][] = [];
    let currentBatch: QueuedFile[] = [];
    let currentBatchBytes = 0;

    for (const item of items) {
      if (
        currentBatch.length > 0 &&
        (currentBatch.length >= MAX_BATCH_FILES || currentBatchBytes + item.file.size > MAX_BATCH_BYTES)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentBatchBytes = 0;
      }
      currentBatch.push(item);
      currentBatchBytes += item.file.size;
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    const totalBytes = items.reduce((acc, it) => acc + it.file.size, 0);
    setUploadProgress({
      targetDir: destDir,
      totalFiles: items.length,
      totalBytes,
      loadedBytes: 0,
      percent: 0,
    });

    let completedBytes = 0;
    let totalUploaded = 0;
    let totalOverwritten = 0;
    const allErrors: string[] = [];

    try {
      for (const batch of batches) {
        const batchBytes = batch.reduce((acc, it) => acc + it.file.size, 0);
        const res = await uploadBatchXHR(destDir, batch, (loadedInBatch) => {
          const clamped = Math.min(loadedInBatch, batchBytes);
          const overallLoaded = completedBytes + clamped;
          const pct = totalBytes > 0 ? Math.min(99, Math.round((overallLoaded / totalBytes) * 100)) : 100;
          setUploadProgress({
            targetDir: destDir,
            totalFiles: items.length,
            totalBytes,
            loadedBytes: overallLoaded,
            percent: pct,
          });
        });
        completedBytes += batchBytes;
        totalUploaded += res.uploaded || 0;
        totalOverwritten += res.overwritten || 0;
        if (res.errors?.length) allErrors.push(...res.errors);
      }

      setUploadProgress({
        targetDir: destDir,
        totalFiles: items.length,
        totalBytes,
        loadedBytes: totalBytes,
        percent: 100,
      });

      const destLabel = destDir.split('/').pop() || destDir;
      if (totalUploaded > 0) {
        const overwriteNote = totalOverwritten > 0 ? ` (ghi đè ${totalOverwritten} tệp trùng)` : '';
        toast.success(`Đã truyền ${totalUploaded} tệp vào ${destLabel}${overwriteNote}`, destDir);
      }
      if (allErrors.length > 0) {
        toast.warning(`Có ${allErrors.length} tệp lỗi`, allErrors.slice(0, 2).join('; '));
      }

      // Refresh current directory & keep open file refreshed if overwritten
      if (browse?.currentPath) {
        await openDir(browse.currentPath, selectedFile?.path);
      }
      loadRoots();
    } catch (e: any) {
      toast.error('Tải tệp lên thất bại', e.message);
    } finally {
      window.setTimeout(() => setUploadProgress(null), 500);
    }
  };

  // Drag & Drop handlers on the main file list pane
  const handleListDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOverList(true);
  };

  const handleListDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleListDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOverList(false);
      setDragOverTarget(null);
    }
  };

  const handleDropToDir = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOverList(false);
    setDragOverTarget(null);

    if (!targetDir) return;
    const files = await extractDroppedFiles(e.dataTransfer);
    if (files.length === 0) {
      toast.warning('Không phát hiện tệp nào', 'Hãy kéo thả tệp hoặc thư mục từ máy của bạn.');
      return;
    }
    await performUpload(targetDir, files);
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || !browse?.currentPath) return;
    const items: QueuedFile[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      const rel = (f as any).webkitRelativePath || f.name;
      items.push({ file: f, relPath: rel });
    }
    e.target.value = '';
    await performUpload(browse.currentPath, items);
  };

  const handleDeletePaths = async (paths: string[], label: string) => {
    if (paths.length === 0) return;
    const ok = await confirmDialog({
      title: paths.length > 1 ? `Xóa ${paths.length} mục đã chọn` : 'Xóa tệp / thư mục',
      message:
        paths.length > 1
          ? 'Toàn bộ các tệp và thư mục được chọn sẽ bị xóa vĩnh viễn khỏi server.'
          : 'Mục này (bao gồm nội dung bên trong nếu là thư mục) sẽ bị xóa vĩnh viễn khỏi server.',
      target: label,
      confirmText: 'Xóa vĩnh viễn',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      const res = await apiFetch<{ deleted: number; errors?: string[] }>('/api/storage/delete', {
        method: 'POST',
        body: JSON.stringify({ paths }),
      });
      toast.success(`Đã xóa ${res.deleted} mục`, label);
      if (res.errors?.length) {
        toast.warning('Một số mục không thể xóa', res.errors.join('; '));
      }
      if (selectedFile && paths.includes(selectedFile.path)) {
        setSelectedFile(null);
        setTextPreview('');
        setEditing(false);
      }
      if (browse?.currentPath) {
        await openDir(browse.currentPath);
      }
      loadRoots();
    } catch (e: any) {
      toast.error('Xóa thất bại', e.message);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = createName.trim();
    if (!trimmed || !browse?.currentPath || !createMode) return;

    try {
      if (createMode === 'dir') {
        await apiFetch('/api/storage/mkdir', {
          method: 'POST',
          body: JSON.stringify({ dir: browse.currentPath, name: trimmed }),
        });
        toast.success('Đã tạo thư mục mới', trimmed);
        setCreateMode(null);
        setCreateName('');
        await openDir(browse.currentPath);
      } else {
        const fullPath = `${browse.currentPath.replace(/\/+$/, '')}/${trimmed}`;
        const res = await apiFetch<{ ok: boolean; entry: FileEntry }>('/api/storage/write', {
          method: 'POST',
          body: JSON.stringify({ path: fullPath, content: '' }),
        });
        toast.success('Đã tạo tệp mới', trimmed);
        setCreateMode(null);
        setCreateName('');
        await openDir(browse.currentPath, res.entry?.path);
        if (res.entry) {
          setSelectedFile(res.entry);
          setForceTextView(true);
          setTextPreview('');
          setEditContent('');
          setEditing(true);
        }
      }
    } catch (err: any) {
      toast.error(createMode === 'dir' ? 'Không thể tạo thư mục' : 'Không thể tạo tệp', err.message);
    }
  };

  const handleRenameSubmit = async (entry: FileEntry) => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === entry.name) {
      setRenamingPath(null);
      return;
    }
    try {
      const res = await apiFetch<{ ok: boolean; entry: FileEntry }>('/api/storage/rename', {
        method: 'POST',
        body: JSON.stringify({ path: entry.path, newName: trimmed }),
      });
      toast.success('Đã đổi tên', `${entry.name} → ${trimmed}`);
      setRenamingPath(null);
      if (browse?.currentPath) {
        const nextSel = selectedFile?.path === entry.path ? res.entry?.path : selectedFile?.path;
        await openDir(browse.currentPath, nextSel);
      }
    } catch (e: any) {
      toast.error('Đổi tên thất bại', e.message);
    }
  };

  const toggleCheck = (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const filteredEntries = (browse?.entries || []).filter((e) =>
    filterText.trim() ? e.name.toLowerCase().includes(filterText.trim().toLowerCase()) : true
  );

  const allChecked =
    filteredEntries.length > 0 && filteredEntries.every((e) => checkedPaths.has(e.path));

  const toggleAllChecked = () => {
    if (allChecked) {
      setCheckedPaths(new Set());
    } else {
      setCheckedPaths(new Set(filteredEntries.map((e) => e.path)));
    }
  };

  const canShowText = !!selectedFile && (selectedFile.isText || forceTextView);

  return (
    <div className="space-y-5">
      {/* Hidden native pickers for button-based upload */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={handleFileInputChange}
      />

      {/* Storage Bookmarks (also act as drag-drop targets!) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {roots
          .filter((r) => r.exists)
          .map((r) => {
            const isDropTarget = dragOverTarget === r.path;
            return (
              <button
                key={r.path}
                onClick={async () => {
                  if (await confirmDiscardIfDirty()) openDir(r.path);
                }}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes('Files')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  setDragOverTarget(r.path);
                }}
                onDragLeave={() => {
                  if (dragOverTarget === r.path) setDragOverTarget(null);
                }}
                onDrop={(e) => handleDropToDir(e, r.path)}
                className={`text-left p-3.5 rounded-2xl border transition cursor-pointer ${
                  isDropTarget
                    ? 'bg-cyan-500/25 border-cyan-400 ring-2 ring-cyan-400/50 scale-[1.01]'
                    : browse?.currentPath.startsWith(r.path)
                      ? 'bg-cyan-950/35 border-cyan-500/40'
                      : 'bg-slate-900/75 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="text-xs font-mono font-bold text-emerald-400">
                    {isDropTarget ? 'Thả để tải lên' : formatBytes(r.totalBytes)}
                  </span>
                </div>
                <div className="text-xs font-semibold text-slate-100 mt-2 truncate">{r.label}</div>
                <div className="text-[11px] text-slate-400 font-mono mt-0.5">{r.fileCount} tệp</div>
              </button>
            );
          })}
      </div>

      {/* Upload Progress Banner */}
      {uploadProgress && (
        <div className="bg-cyan-950/50 border border-cyan-500/40 rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-cyan-200 font-medium min-w-0">
              <Upload className="w-4 h-4 text-cyan-400 animate-bounce shrink-0" />
              <span className="truncate">
                Đang truyền {uploadProgress.totalFiles} tệp vào{' '}
                <code className="text-white">{uploadProgress.targetDir}</code>...
              </span>
            </div>
            <span className="font-mono text-cyan-300 shrink-0">
              {formatBytes(uploadProgress.loadedBytes)} / {formatBytes(uploadProgress.totalBytes)} ({uploadProgress.percent}%)
            </span>
          </div>
          <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-150"
              style={{ width: `${uploadProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Split Explorer & Editor/Previewer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Directory Listing with Windows-style Drag & Drop */}
        <div
          onDragEnter={handleListDragEnter}
          onDragOver={handleListDragOver}
          onDragLeave={handleListDragLeave}
          onDrop={(e) => handleDropToDir(e, dragOverTarget || browse?.currentPath || '')}
          className={`relative lg:col-span-6 bg-slate-900/75 border rounded-2xl flex flex-col max-h-[70vh] transition ${
            dragOverList && !dragOverTarget
              ? 'border-cyan-400 ring-2 ring-cyan-400/40'
              : 'border-slate-800'
          }`}
        >
          {/* Drop Overlay when dragging onto the current directory */}
          {dragOverList && !dragOverTarget && browse?.currentPath && (
            <div className="pointer-events-none absolute inset-0 z-20 bg-slate-950/80 backdrop-blur-[2px] rounded-2xl border-2 border-dashed border-cyan-400 flex flex-col items-center justify-center p-6 text-center gap-2">
              <div className="w-12 h-12 rounded-2xl bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center">
                <Upload className="w-6 h-6 text-cyan-300" />
              </div>
              <div className="text-sm font-bold text-white">
                Thả tệp hoặc thư mục vào đây để truyền lên Server
              </div>
              <div className="text-xs font-mono text-cyan-300 max-w-full truncate">
                {browse.currentPath}
              </div>
              <div className="text-[11px] text-slate-400">
                Hỗ trợ chọn nhiều tệp cùng lúc • Tự động ghi đè nếu trùng tên • Có thể thả thẳng vào thư mục con
              </div>
            </div>
          )}

          {/* Path & Action Toolbar */}
          <div className="p-3 border-b border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {browse?.parentPath && (
                  <button
                    onClick={async () => {
                      if (await confirmDiscardIfDirty()) openDir(browse.parentPath!);
                    }}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0"
                    title="Lên thư mục cha"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                )}
                <span className="text-xs font-mono text-cyan-300 truncate" title={browse?.currentPath}>
                  {browse?.currentPath}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => browse?.currentPath && openDir(browse.currentPath, selectedFile?.path)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Làm mới thư mục"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                {browse?.currentPath && (
                  <button
                    onClick={() => onOpenTerminalAt(browse.currentPath)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Terminal</span>
                  </button>
                )}
              </div>
            </div>

            {/* File Operations Bar */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-medium text-cyan-200 cursor-pointer transition"
                title="Chọn một hoặc nhiều tệp để tải lên (ghi đè nếu trùng)"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Tải tệp lên</span>
              </button>
              <button
                onClick={() => folderInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer transition"
                title="Tải nguyên thư mục lên server"
              >
                <FolderUp className="w-3.5 h-3.5 text-amber-400" />
                <span>Tải thư mục</span>
              </button>
              <button
                onClick={() => {
                  setCreateMode(createMode === 'dir' ? null : 'dir');
                  setCreateName('');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer transition"
              >
                <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                <span>Thư mục mới</span>
              </button>
              <button
                onClick={() => {
                  setCreateMode(createMode === 'file' ? null : 'file');
                  setCreateName('');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer transition"
              >
                <FilePlus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Tệp mới</span>
              </button>

              {checkedPaths.size > 0 && (
                <button
                  onClick={() =>
                    handleDeletePaths(
                      Array.from(checkedPaths),
                      `${checkedPaths.size} mục trong ${browse?.currentPath || ''}`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 text-xs font-medium text-rose-200 cursor-pointer transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa ({checkedPaths.size})</span>
                </button>
              )}

              <div className="relative flex-1 min-w-[130px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Lọc nhanh..."
                  className="w-full pl-8 pr-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            {/* Inline Create Folder / New File Form */}
            {createMode && (
              <form
                onSubmit={handleCreateSubmit}
                className="flex items-center gap-2 bg-slate-950 border border-cyan-500/30 rounded-xl p-2"
              >
                <span className="text-[11px] font-medium text-cyan-300 shrink-0 pl-1">
                  {createMode === 'dir' ? 'Thư mục mới:' : 'Tệp mới:'}
                </span>
                <input
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder={createMode === 'dir' ? 'VD: backup' : 'VD: config.yml'}
                  autoFocus
                  className="flex-1 bg-transparent text-xs font-mono text-white focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
                >
                  Tạo
                </button>
                <button
                  type="button"
                  onClick={() => setCreateMode(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </div>

          {/* Select-all & Hint Bar */}
          <div className="px-4 py-1.5 border-b border-slate-800/70 bg-slate-950/40 flex items-center justify-between text-[11px] text-slate-400">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={toggleAllChecked}
                className="rounded border-slate-700 bg-slate-900 accent-cyan-400 cursor-pointer"
              />
              <span>Chọn tất cả ({filteredEntries.length})</span>
            </label>
            <span className="text-slate-500 truncate ml-2">
              Kéo thả nhiều tệp / thư mục vào đây (tự ghi đè trùng)
            </span>
          </div>

          {/* Entries List */}
          <div className="overflow-y-auto divide-y divide-slate-800/60 flex-1">
            {filteredEntries.length === 0 && (
              <div className="p-10 text-center text-xs text-slate-500">
                Thư mục trống — kéo thả tệp từ máy của bạn vào đây để tải lên.
              </div>
            )}

            {filteredEntries.map((e) => {
              const active = selectedFile?.path === e.path;
              const isChecked = checkedPaths.has(e.path);
              const isFolderDropTarget = e.isDir && dragOverTarget === e.path;
              const isRenaming = renamingPath === e.path;

              return (
                <div
                  key={e.path}
                  onClick={() => handleEntryClick(e)}
                  onDragOver={
                    e.isDir
                      ? (ev) => {
                          if (!ev.dataTransfer.types.includes('Files')) return;
                          ev.preventDefault();
                          ev.stopPropagation();
                          ev.dataTransfer.dropEffect = 'copy';
                          setDragOverTarget(e.path);
                        }
                      : undefined
                  }
                  onDragLeave={
                    e.isDir
                      ? (ev) => {
                          ev.stopPropagation();
                          if (dragOverTarget === e.path) setDragOverTarget(null);
                        }
                      : undefined
                  }
                  onDrop={
                    e.isDir
                      ? (ev) => handleDropToDir(ev, e.path)
                      : undefined
                  }
                  className={`group flex items-center justify-between gap-2 px-4 py-2 text-xs cursor-pointer transition ${
                    isFolderDropTarget
                      ? 'bg-cyan-500/25 ring-1 ring-inset ring-cyan-400 text-white'
                      : active
                        ? 'bg-cyan-500/15 text-cyan-200'
                        : 'hover:bg-slate-800/40 text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onClick={(ev) => toggleCheck(e.path, ev)}
                      onChange={() => {}}
                      className="rounded border-slate-700 bg-slate-900 accent-cyan-400 cursor-pointer shrink-0"
                    />
                    {e.isDir ? (
                      <Folder
                        className={`w-4 h-4 shrink-0 ${
                          isFolderDropTarget ? 'text-cyan-300' : 'text-amber-400'
                        }`}
                      />
                    ) : e.isImage ? (
                      <ImageIcon className="w-4 h-4 text-purple-400 shrink-0" />
                    ) : e.isText ? (
                      <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
                    ) : (
                      <FileIcon className="w-4 h-4 text-slate-500 shrink-0" />
                    )}

                    {isRenaming ? (
                      <div
                        className="flex items-center gap-1 flex-1 min-w-0"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <input
                          value={renameValue}
                          onChange={(ev) => setRenameValue(ev.target.value)}
                          onKeyDown={(ev) => {
                            if (ev.key === 'Enter') handleRenameSubmit(e);
                            if (ev.key === 'Escape') setRenamingPath(null);
                          }}
                          autoFocus
                          className="flex-1 px-2 py-0.5 bg-slate-950 border border-cyan-500 rounded text-xs font-mono text-white focus:outline-none min-w-0"
                        />
                        <button
                          onClick={() => handleRenameSubmit(e)}
                          className="p-1 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                          title="Lưu tên mới"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setRenamingPath(null)}
                          className="p-1 rounded bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                          title="Hủy"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span className="font-mono truncate">{e.name}</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isFolderDropTarget ? (
                      <span className="px-2 py-0.5 rounded-md bg-cyan-400 text-slate-950 font-bold text-[10px]">
                        Thả vào {e.name}/
                      </span>
                    ) : (
                      <>
                        {!isRenaming && (
                          <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1 transition">
                            <button
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setRenamingPath(e.path);
                                setRenameValue(e.name);
                              }}
                              className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-cyan-300 cursor-pointer"
                              title="Đổi tên"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleDeletePaths([e.path], e.name);
                              }}
                              className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                              title="Xóa"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                        <div className="text-[11px] font-mono text-slate-400 w-16 text-right">
                          {e.isDir ? 'DIR' : formatBytes(e.size)}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Live File / Code Editor / Image Preview Pane */}
        <div className="lg:col-span-6 bg-slate-900/75 border border-slate-800 rounded-2xl flex flex-col max-h-[70vh]">
          {!selectedFile ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-xs text-slate-500 text-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-center">
                <FileText className="w-6 h-6 text-slate-400" />
              </div>
              <div className="max-w-sm leading-relaxed">
                Chọn một tệp ở bên trái để xem, <b className="text-slate-300">chỉnh sửa trực tiếp & lưu</b>, hoặc kéo thả nhiều tệp từ máy tính của bạn vào thư mục để truyền qua server.
              </div>
            </div>
          ) : (
            <>
              <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold font-mono text-white truncate">
                      {selectedFile.name}
                    </span>
                    {isDirty && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/30 text-[10px] font-medium text-amber-300 shrink-0">
                        Chưa lưu
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {formatBytes(selectedFile.size)} • {new Date(selectedFile.modTime).toLocaleString('vi-VN')}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {canShowText && !previewTruncated && !loadingPreview && (
                    editing ? (
                      <>
                        <button
                          onClick={handleSaveFile}
                          disabled={saving}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer transition"
                          title="Lưu tệp (Ctrl+S)"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{saving ? 'Đang lưu...' : 'Lưu (Ctrl+S)'}</span>
                        </button>
                        <button
                          onClick={() => {
                            setEditing(false);
                            setEditContent(textPreview);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Hủy</span>
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={handleStartEdit}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-medium text-cyan-200 cursor-pointer transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Sửa tệp</span>
                      </button>
                    )
                  )}

                  <a
                    href={rawFileUrl(selectedFile.path)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Tải về</span>
                  </a>

                  <button
                    onClick={() => handleDeletePaths([selectedFile.path], selectedFile.name)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs text-rose-300 cursor-pointer transition"
                    title="Xóa tệp này"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Xóa</span>
                  </button>
                </div>
              </div>

              {previewTruncated && (
                <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 flex items-center gap-2 text-[11px] text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Tệp lớn hơn 1 MB — chỉ hiển thị 1 MB cuối cùng ở chế độ chỉ đọc để tránh mất dữ liệu khi lưu.
                  </span>
                </div>
              )}

              <div className="flex-1 overflow-auto bg-slate-950/80 rounded-b-2xl flex flex-col">
                {selectedFile.isImage ? (
                  <div className="flex items-center justify-center flex-1 p-4">
                    <img
                      src={rawFileUrl(selectedFile.path)}
                      alt={selectedFile.name}
                      className="max-w-full max-h-[54vh] rounded-xl border border-slate-800 object-contain"
                    />
                  </div>
                ) : canShowText ? (
                  editing ? (
                    <textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Tab') {
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart;
                          const end = el.selectionEnd;
                          const next = editContent.slice(0, start) + '  ' + editContent.slice(end);
                          setEditContent(next);
                          requestAnimationFrame(() => {
                            el.selectionStart = el.selectionEnd = start + 2;
                          });
                        }
                      }}
                      spellCheck={false}
                      className="flex-1 w-full min-h-[50vh] p-4 bg-slate-950 text-xs font-mono text-slate-100 leading-relaxed focus:outline-none resize-none"
                    />
                  ) : (
                    <pre className="p-4 text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {loadingPreview ? 'Đang tải nội dung...' : textPreview}
                    </pre>
                  )
                ) : (
                  <div className="p-8 text-center text-xs text-slate-400 space-y-3 my-auto">
                    <div>
                      Tệp ({selectedFile.extension || 'không có đuôi'}) — nhấn <b>"Tải về"</b> để tải xuống.
                    </div>
                    {selectedFile.size <= 1024 * 1024 && (
                      <button
                        onClick={() => {
                          setForceTextView(true);
                          loadFileContent(selectedFile, true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Mở & chỉnh sửa dạng văn bản</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
