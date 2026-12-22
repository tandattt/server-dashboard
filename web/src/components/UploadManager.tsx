import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  CheckCircle2,
  XCircle,
  X,
  FolderOpen,
  ChevronDown,
  ChevronUp,
  Ban,
} from 'lucide-react';
import { apiFetch, formatBytes, getToken } from '../api';
import { useFeedback } from './Feedback';

export interface QueuedFile {
  file: globalThis.File;
  relPath: string;
}

export type UploadJobStatus = 'uploading' | 'completed' | 'cancelled' | 'error';

export interface UploadJob {
  id: string;
  targetDir: string;
  totalFiles: number;
  completedFiles: number;
  currentFileName: string;
  totalBytes: number;
  loadedBytes: number;
  percent: number;
  speedBps: number;
  etaSec: number | null;
  status: UploadJobStatus;
  error?: string;
  startedAt: number;
}

interface UploadResponse {
  ok: boolean;
  uploaded: number;
  overwritten: number;
  totalBytes: number;
  errors?: string[];
}

interface ActiveUploadSummary {
  activeCount: number;
  overallPercent: number;
  totalLoaded: number;
  totalBytes: number;
  totalSpeedBps: number;
}

interface UploadContextValue {
  jobs: UploadJob[];
  activeSummary: ActiveUploadSummary;
  enqueueUpload: (destDir: string, items: QueuedFile[]) => void;
  cancelJob: (jobId: string) => void;
  dismissJob: (jobId: string) => void;
  clearFinishedJobs: () => void;
  subscribeCompletion: (cb: (destDir: string) => void) => () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function useUploadManager(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) {
    throw new Error('useUploadManager must be used inside UploadProvider');
  }
  return ctx;
}

const LARGE_FILE_THRESHOLD = 20 * 1024 * 1024; // Files > 20 MB stream via chunked endpoint
const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB per chunk (well below Cloudflare 100 MB limit)
const SMALL_BATCH_MAX_BYTES = 24 * 1024 * 1024;
const SMALL_BATCH_MAX_FILES = 40;

function formatEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '';
  const s = Math.ceil(sec);
  if (s < 60) return `còn ${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `còn ${m}p ${remS}s`;
  const h = Math.floor(m / 60);
  return `còn ${h}h ${m % 60}p`;
}

interface JobRuntimeController {
  cancelled: boolean;
  activeXHR: XMLHttpRequest | null;
  activeChunkUploadId: string | null;
}

let nextJobSeq = 1;

export const UploadProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { toast } = useFeedback();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const controllersRef = useRef<Map<string, JobRuntimeController>>(new Map());
  const completionListenersRef = useRef<Set<(destDir: string) => void>>(new Set());

  const subscribeCompletion = useCallback((cb: (destDir: string) => void) => {
    completionListenersRef.current.add(cb);
    return () => {
      completionListenersRef.current.delete(cb);
    };
  }, []);

  const notifyCompleted = useCallback((destDir: string) => {
    completionListenersRef.current.forEach((cb) => {
      try {
        cb(destDir);
      } catch {}
    });
  }, []);

  // Warn before closing/reloading browser tab if an upload is actively running
  const hasUploading = useMemo(() => jobs.some((j) => j.status === 'uploading'), [jobs]);
  useEffect(() => {
    if (!hasUploading) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUploading]);

  const updateJob = useCallback((jobId: string, patch: Partial<UploadJob>) => {
    setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, ...patch } : j)));
  }, []);

  const cancelJob = useCallback(
    (jobId: string) => {
      const ctrl = controllersRef.current.get(jobId);
      if (ctrl) {
        ctrl.cancelled = true;
        if (ctrl.activeXHR) {
          try {
            ctrl.activeXHR.abort();
          } catch {}
          ctrl.activeXHR = null;
        }
        if (ctrl.activeChunkUploadId) {
          const uid = ctrl.activeChunkUploadId;
          ctrl.activeChunkUploadId = null;
          apiFetch(`/api/storage/upload/chunk?action=abort&id=${encodeURIComponent(uid)}`, {
            method: 'POST',
          }).catch(() => {});
        }
      }
      updateJob(jobId, { status: 'cancelled', speedBps: 0, etaSec: null });
      toast.info('Đã hủy tiến trình tải lên');
    },
    [toast, updateJob]
  );

  const dismissJob = useCallback((jobId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    controllersRef.current.delete(jobId);
  }, []);

  const clearFinishedJobs = useCallback(() => {
    setJobs((prev) => prev.filter((j) => j.status === 'uploading'));
  }, []);

  const sendSmallBatchXHR = (
    ctrl: JobRuntimeController,
    destDir: string,
    batch: QueuedFile[],
    onProgress: (loaded: number) => void
  ): Promise<UploadResponse> =>
    new Promise((resolve, reject) => {
      if (ctrl.cancelled) {
        reject(new Error('CANCELLED'));
        return;
      }
      const fd = new FormData();
      for (const item of batch) {
        fd.append('path', item.relPath);
        fd.append('file', item.file, item.file.name);
      }

      const xhr = new XMLHttpRequest();
      ctrl.activeXHR = xhr;
      xhr.open('POST', `/api/storage/upload?dir=${encodeURIComponent(destDir)}`);
      const token = getToken();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && !ctrl.cancelled) {
          onProgress(ev.loaded);
        }
      };

      xhr.onload = () => {
        ctrl.activeXHR = null;
        if (ctrl.cancelled) {
          reject(new Error('CANCELLED'));
          return;
        }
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

      xhr.onerror = () => {
        ctrl.activeXHR = null;
        reject(new Error(ctrl.cancelled ? 'CANCELLED' : 'Lỗi kết nối mạng khi tải tệp lên'));
      };

      xhr.onabort = () => {
        ctrl.activeXHR = null;
        reject(new Error('CANCELLED'));
      };

      xhr.send(fd);
    });

  const sendRawChunkXHR = (
    ctrl: JobRuntimeController,
    uploadId: string,
    offset: number,
    blob: Blob,
    onProgress: (loaded: number) => void
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      if (ctrl.cancelled) {
        reject(new Error('CANCELLED'));
        return;
      }
      const xhr = new XMLHttpRequest();
      ctrl.activeXHR = xhr;
      xhr.open(
        'POST',
        `/api/storage/upload/chunk?action=append&id=${encodeURIComponent(uploadId)}&offset=${offset}`
      );
      const token = getToken();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && !ctrl.cancelled) {
          onProgress(ev.loaded);
        }
      };

      xhr.onload = () => {
        ctrl.activeXHR = null;
        if (ctrl.cancelled) {
          reject(new Error('CANCELLED'));
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          let errMsg = `HTTP ${xhr.status}`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed?.error) errMsg = parsed.error;
          } catch {}
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => {
        ctrl.activeXHR = null;
        reject(new Error(ctrl.cancelled ? 'CANCELLED' : 'Mất kết nối mạng khi truyền chunk'));
      };

      xhr.onabort = () => {
        ctrl.activeXHR = null;
        reject(new Error('CANCELLED'));
      };

      xhr.send(blob);
    });

  const uploadLargeFileChunked = async (
    ctrl: JobRuntimeController,
    destDir: string,
    item: QueuedFile,
    onFileProgress: (loadedInFile: number) => void
  ): Promise<{ overwritten: boolean }> => {
    const initRes = await apiFetch<{ ok: boolean; uploadId: string }>(
      '/api/storage/upload/chunk?action=init',
      {
        method: 'POST',
        body: JSON.stringify({
          dir: destDir,
          relPath: item.relPath,
          totalSize: item.file.size,
        }),
      }
    );
    const uploadId = initRes.uploadId;
    ctrl.activeChunkUploadId = uploadId;

    try {
      let offset = 0;
      const total = item.file.size;

      while (offset < total) {
        if (ctrl.cancelled) throw new Error('CANCELLED');
        const end = Math.min(offset + CHUNK_SIZE, total);
        const slice = item.file.slice(offset, end);

        let attempt = 0;
        while (true) {
          try {
            await sendRawChunkXHR(ctrl, uploadId, offset, slice, (inChunk) => {
              onFileProgress(Math.min(total, offset + inChunk));
            });
            break;
          } catch (err: any) {
            if (ctrl.cancelled || err?.message === 'CANCELLED') {
              throw new Error('CANCELLED');
            }
            attempt += 1;
            if (attempt >= 3) throw err;
            // Wait briefly and retry this exact chunk (backend rewinds cleanly to offset)
            await new Promise((r) => window.setTimeout(r, 1200 * attempt));
          }
        }

        offset = end;
        onFileProgress(offset);
      }

      const doneRes = await apiFetch<{ ok: boolean; file?: { overwritten?: boolean } }>(
        `/api/storage/upload/chunk?action=complete&id=${encodeURIComponent(uploadId)}`,
        { method: 'POST' }
      );
      ctrl.activeChunkUploadId = null;
      return { overwritten: !!doneRes.file?.overwritten };
    } catch (err) {
      if (ctrl.activeChunkUploadId) {
        const uid = ctrl.activeChunkUploadId;
        ctrl.activeChunkUploadId = null;
        apiFetch(`/api/storage/upload/chunk?action=abort&id=${encodeURIComponent(uid)}`, {
          method: 'POST',
        }).catch(() => {});
      }
      throw err;
    }
  };

  const enqueueUpload = useCallback(
    (destDir: string, items: QueuedFile[]) => {
      if (!items.length || !destDir) return;

      const jobId = `up-${Date.now()}-${nextJobSeq++}`;
      const totalBytes = items.reduce((acc, it) => acc + it.file.size, 0);
      const startedAt = Date.now();

      const ctrl: JobRuntimeController = {
        cancelled: false,
        activeXHR: null,
        activeChunkUploadId: null,
      };
      controllersRef.current.set(jobId, ctrl);

      const newJob: UploadJob = {
        id: jobId,
        targetDir: destDir,
        totalFiles: items.length,
        completedFiles: 0,
        currentFileName: items[0].relPath,
        totalBytes,
        loadedBytes: 0,
        percent: 0,
        speedBps: 0,
        etaSec: null,
        status: 'uploading',
        startedAt,
      };

      setJobs((prev) => [newJob, ...prev]);

      // Run upload asynchronously in background (completely independent of current sidebar tab!)
      (async () => {
        const smallItems: QueuedFile[] = [];
        const largeItems: QueuedFile[] = [];
        for (const it of items) {
          if (it.file.size > LARGE_FILE_THRESHOLD) {
            largeItems.push(it);
          } else {
            smallItems.push(it);
          }
        }

        const smallBatches: QueuedFile[][] = [];
        let curBatch: QueuedFile[] = [];
        let curBytes = 0;
        for (const it of smallItems) {
          if (
            curBatch.length > 0 &&
            (curBatch.length >= SMALL_BATCH_MAX_FILES || curBytes + it.file.size > SMALL_BATCH_MAX_BYTES)
          ) {
            smallBatches.push(curBatch);
            curBatch = [];
            curBytes = 0;
          }
          curBatch.push(it);
          curBytes += it.file.size;
        }
        if (curBatch.length > 0) smallBatches.push(curBatch);

        let completedBytes = 0;
        let completedFiles = 0;
        let totalUploaded = 0;
        let totalOverwritten = 0;
        const allErrors: string[] = [];

        // Smoothed speed tracker
        let lastSpeedTs = performance.now();
        let lastSpeedBytes = 0;
        let smoothedSpeed = 0;

        const reportProgress = (inFlightLoaded: number, currentName?: string) => {
          if (ctrl.cancelled) return;
          const overallLoaded = Math.min(totalBytes, completedBytes + inFlightLoaded);
          const pct = totalBytes > 0 ? Math.min(99, Math.round((overallLoaded / totalBytes) * 100)) : 100;

          const now = performance.now();
          const dtSec = (now - lastSpeedTs) / 1000;
          if (dtSec >= 0.35) {
            const instSpeed = Math.max(0, (overallLoaded - lastSpeedBytes) / dtSec);
            smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.65 + instSpeed * 0.35 : instSpeed;
            lastSpeedTs = now;
            lastSpeedBytes = overallLoaded;
          }
          const remBytes = Math.max(0, totalBytes - overallLoaded);
          const eta = smoothedSpeed > 1024 ? remBytes / smoothedSpeed : null;

          updateJob(jobId, {
            loadedBytes: overallLoaded,
            percent: pct,
            speedBps: smoothedSpeed,
            etaSec: eta,
            ...(currentName ? { currentFileName: currentName } : {}),
          });
        };

        try {
          // 1. Process small-file batches
          for (const batch of smallBatches) {
            if (ctrl.cancelled) throw new Error('CANCELLED');
            const batchBytes = batch.reduce((acc, it) => acc + it.file.size, 0);
            const label =
              batch.length === 1 ? batch[0].relPath : `${batch[0].relPath} (+${batch.length - 1} tệp)`;
            updateJob(jobId, { currentFileName: label });

            const res = await sendSmallBatchXHR(ctrl, destDir, batch, (loaded) => {
              reportProgress(Math.min(loaded, batchBytes));
            });

            completedBytes += batchBytes;
            completedFiles += batch.length;
            totalUploaded += res.uploaded || 0;
            totalOverwritten += res.overwritten || 0;
            if (res.errors?.length) allErrors.push(...res.errors);
            updateJob(jobId, {
              completedFiles,
              loadedBytes: completedBytes,
              percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 99,
            });
          }

          // 2. Process heavy files via 16 MB chunked streaming
          for (const item of largeItems) {
            if (ctrl.cancelled) throw new Error('CANCELLED');
            updateJob(jobId, { currentFileName: item.relPath });

            const res = await uploadLargeFileChunked(ctrl, destDir, item, (inFileLoaded) => {
              reportProgress(inFileLoaded, item.relPath);
            });

            completedBytes += item.file.size;
            completedFiles += 1;
            totalUploaded += 1;
            if (res.overwritten) totalOverwritten += 1;

            updateJob(jobId, {
              completedFiles,
              loadedBytes: completedBytes,
              percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 99,
            });
            // Refresh directory listing incrementally after each large file finishes!
            notifyCompleted(destDir);
          }

          updateJob(jobId, {
            completedFiles: items.length,
            loadedBytes: totalBytes,
            percent: 100,
            speedBps: 0,
            etaSec: null,
            status: 'completed',
          });

          const destLabel = destDir.split('/').pop() || destDir;
          if (totalUploaded > 0) {
            const overwriteNote = totalOverwritten > 0 ? ` (ghi đè ${totalOverwritten} tệp trùng)` : '';
            toast.success(`Tải ngầm hoàn tất: ${totalUploaded} tệp → ${destLabel}${overwriteNote}`, destDir);
          }
          if (allErrors.length > 0) {
            toast.warning(`Có ${allErrors.length} tệp lỗi`, allErrors.slice(0, 2).join('; '));
          }
          notifyCompleted(destDir);
        } catch (err: any) {
          if (ctrl.cancelled || err?.message === 'CANCELLED') {
            updateJob(jobId, { status: 'cancelled', speedBps: 0, etaSec: null });
          } else {
            const msg = err?.message || 'Lỗi tải tệp lên';
            updateJob(jobId, { status: 'error', error: msg, speedBps: 0, etaSec: null });
            toast.error('Tải tệp lên thất bại', msg);
          }
        } finally {
          controllersRef.current.delete(jobId);
        }
      })();
    },
    [notifyCompleted, toast, updateJob]
  );

  const activeSummary = useMemo<ActiveUploadSummary>(() => {
    const active = jobs.filter((j) => j.status === 'uploading');
    if (active.length === 0) {
      return { activeCount: 0, overallPercent: 0, totalLoaded: 0, totalBytes: 0, totalSpeedBps: 0 };
    }
    const totalBytes = active.reduce((acc, j) => acc + j.totalBytes, 0);
    const totalLoaded = active.reduce((acc, j) => acc + j.loadedBytes, 0);
    const totalSpeedBps = active.reduce((acc, j) => acc + j.speedBps, 0);
    const overallPercent = totalBytes > 0 ? Math.min(99, Math.round((totalLoaded / totalBytes) * 100)) : 0;
    return {
      activeCount: active.length,
      overallPercent,
      totalLoaded,
      totalBytes,
      totalSpeedBps,
    };
  }, [jobs]);

  const value = useMemo<UploadContextValue>(
    () => ({
      jobs,
      activeSummary,
      enqueueUpload,
      cancelJob,
      dismissJob,
      clearFinishedJobs,
      subscribeCompletion,
    }),
    [jobs, activeSummary, enqueueUpload, cancelJob, dismissJob, clearFinishedJobs, subscribeCompletion]
  );

  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
};

// Detailed upload queue panel rendered inside StorageView
export const StorageUploadQueuePanel: React.FC = () => {
  const { jobs, cancelJob, dismissJob, clearFinishedJobs } = useUploadManager();
  if (jobs.length === 0) return null;

  const hasFinished = jobs.some((j) => j.status !== 'uploading');

  return (
    <div className="bg-slate-900/90 border border-cyan-500/35 rounded-2xl p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-white">
          <Upload className="w-4 h-4 text-cyan-400" />
          <span>Tiến trình Tải lên Chạy ngầm ({jobs.length})</span>
          <span className="text-[11px] font-normal text-slate-400 hidden sm:inline">
            • Bạn có thể chuyển sang menu khác, tiến trình vẫn tiếp tục chạy
          </span>
        </div>
        {hasFinished && (
          <button
            onClick={clearFinishedJobs}
            className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            Xóa mục đã xong
          </button>
        )}
      </div>

      <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
        {jobs.map((job) => {
          const isRunning = job.status === 'uploading';
          const isDone = job.status === 'completed';
          const isErr = job.status === 'error';
          const isCancelled = job.status === 'cancelled';
          const etaTxt = isRunning ? formatEta(job.etaSec) : '';

          return (
            <div
              key={job.id}
              className={`rounded-xl border p-2.5 space-y-1.5 text-xs ${
                isRunning
                  ? 'bg-cyan-950/35 border-cyan-500/35'
                  : isDone
                    ? 'bg-emerald-950/25 border-emerald-500/30'
                    : isErr
                      ? 'bg-rose-950/30 border-rose-500/35'
                      : 'bg-slate-950/70 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {isRunning ? (
                    <Upload className="w-3.5 h-3.5 text-cyan-400 animate-bounce shrink-0" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : isErr ? (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  ) : (
                    <Ban className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  )}

                  <div className="min-w-0">
                    <div className="font-medium text-slate-100 truncate">
                      {isRunning
                        ? `Đang tải: ${job.currentFileName}`
                        : isDone
                          ? `Hoàn tất ${job.totalFiles} tệp`
                          : isCancelled
                            ? `Đã hủy tải lên (${job.completedFiles}/${job.totalFiles} tệp)`
                            : `Lỗi: ${job.error || 'Không thể tải lên'}`}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono truncate">
                      Đích: {job.targetDir} • {job.completedFiles}/{job.totalFiles} tệp
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right font-mono text-[11px]">
                    <div className="text-cyan-200 font-semibold">
                      {formatBytes(job.loadedBytes)} / {formatBytes(job.totalBytes)} ({job.percent}%)
                    </div>
                    {isRunning && (
                      <div className="text-slate-400">
                        {job.speedBps > 0 ? `${formatBytes(job.speedBps)}/s` : 'Đang kết nối...'}
                        {etaTxt ? ` • ${etaTxt}` : ''}
                      </div>
                    )}
                  </div>

                  {isRunning ? (
                    <button
                      onClick={() => cancelJob(job.id)}
                      className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/35 text-[11px] font-semibold text-rose-200 cursor-pointer"
                      title="Hủy tải lên và xóa tệp tạm"
                    >
                      Hủy
                    </button>
                  ) : (
                    <button
                      onClick={() => dismissJob(job.id)}
                      className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                      title="Ẩn thông báo này"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    isDone
                      ? 'bg-emerald-400'
                      : isErr
                        ? 'bg-rose-400'
                        : isCancelled
                          ? 'bg-amber-400'
                          : 'bg-gradient-to-r from-cyan-400 to-emerald-400'
                  }`}
                  style={{ width: `${job.percent}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// Floating bottom-right mini tray shown when user navigates away from StorageView while uploads exist
export const FloatingUploadTray: React.FC<{
  visible: boolean;
  onOpenStorageAt: (dir: string) => void;
}> = ({ visible, onOpenStorageAt }) => {
  const { jobs, activeSummary, cancelJob, dismissJob } = useUploadManager();
  const [minimized, setMinimized] = useState(false);

  if (!visible || jobs.length === 0) return null;

  const primaryJob = jobs.find((j) => j.status === 'uploading') || jobs[0];
  const isUploading = activeSummary.activeCount > 0;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] bg-slate-900/95 backdrop-blur-md border border-cyan-500/40 rounded-2xl shadow-2xl overflow-hidden">
      <div className="px-3.5 py-2.5 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs font-semibold text-white">
          {isUploading ? (
            <Upload className="w-3.5 h-3.5 text-cyan-400 animate-bounce shrink-0" />
          ) : primaryJob.status === 'completed' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          )}
          <span className="truncate">
            {isUploading
              ? `Đang tải ngầm (${activeSummary.overallPercent}%)`
              : primaryJob.status === 'completed'
                ? 'Tải tệp lên hoàn tất'
                : 'Tải lên đã dừng'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => onOpenStorageAt(primaryJob.targetDir)}
            className="px-2 py-0.5 rounded-md bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
            title="Quay lại thư mục đang tải lên"
          >
            <FolderOpen className="w-3 h-3" />
            <span>Xem</span>
          </button>
          <button
            onClick={() => setMinimized((m) => !m)}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
          >
            {minimized ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {!isUploading && (
            <button
              onClick={() => jobs.forEach((j) => dismissJob(j.id))}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              title="Đóng khay thông báo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {!minimized && (
        <div className="p-3 space-y-2 max-h-48 overflow-y-auto">
          {jobs.slice(0, 3).map((job) => {
            const running = job.status === 'uploading';
            const eta = running ? formatEta(job.etaSec) : '';
            return (
              <div key={job.id} className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-slate-200 truncate">{job.currentFileName}</span>
                  {running ? (
                    <button
                      onClick={() => cancelJob(job.id)}
                      className="text-rose-300 hover:text-rose-200 font-semibold shrink-0 cursor-pointer"
                    >
                      Hủy
                    </button>
                  ) : (
                    <span className="font-mono text-slate-400 shrink-0">{job.percent}%</span>
                  )}
                </div>
                <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      job.status === 'completed'
                        ? 'bg-emerald-400'
                        : job.status === 'error'
                          ? 'bg-rose-400'
                          : 'bg-gradient-to-r from-cyan-400 to-emerald-400'
                    }`}
                    style={{ width: `${job.percent}%` }}
                  />
                </div>
                <div className="flex justify-between font-mono text-[10px] text-slate-400">
                  <span>
                    {formatBytes(job.loadedBytes)} / {formatBytes(job.totalBytes)}
                  </span>
                  <span>
                    {running && job.speedBps > 0 ? `${formatBytes(job.speedBps)}/s` : ''}
                    {eta ? ` • ${eta}` : ''}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
