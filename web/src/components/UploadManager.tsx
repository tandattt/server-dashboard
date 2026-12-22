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
  Pause,
  Play,
  FastForward,
} from 'lucide-react';
import { apiFetch, formatBytes, getToken } from '../api';
import { useFeedback } from './Feedback';

export interface QueuedFile {
  file: globalThis.File;
  relPath: string;
}

export type UploadJobStatus = 'uploading' | 'paused' | 'completed' | 'cancelled' | 'error';

export interface UploadJob {
  id: string;
  targetDir: string;
  forceOverwrite: boolean;
  totalFiles: number;
  completedFiles: number;
  skippedFiles: number;
  resumedFiles: number;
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

interface PreflightItemResult {
  relPath: string;
  action: 'skip' | 'resume' | 'upload';
  resumeOffset: number;
  existing: boolean;
}

interface ActiveUploadSummary {
  activeCount: number;
  pausedCount: number;
  overallPercent: number;
  totalLoaded: number;
  totalBytes: number;
  totalSpeedBps: number;
}

interface UploadContextValue {
  jobs: UploadJob[];
  activeSummary: ActiveUploadSummary;
  forceOverwriteMode: boolean;
  setForceOverwriteMode: (v: boolean) => void;
  enqueueUpload: (destDir: string, items: QueuedFile[], forceOverwrite?: boolean) => void;
  pauseJob: (jobId: string) => void;
  resumeJob: (jobId: string) => void;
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

const QUICK_HASH_WINDOW = 64 * 1024; // 64 KB window matching Go ComputeFileQuickHash
const CHUNKED_FILE_THRESHOLD = 1 * 1024 * 1024; // Files >= 1 MB use disk-backed resumable .part chunks
const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB chunks -> fine-grained resume & safe under Cloudflare 100 MB limit
const MICRO_BATCH_MAX_BYTES = 1536 * 1024; // 1.5 MB max for small files so every file commits quickly
const MICRO_BATCH_MAX_FILES = 5;
const SYNC_MODE_STORAGE_KEY = 'nexusops_upload_force_overwrite';

// Pure TypeScript SHA-256 fallback (used when window.crypto.subtle is unavailable on plain HTTP LAN IPs)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Pure(data: Uint8Array): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await window.crypto.subtle.digest('SHA-256', copy.buffer);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {}
  }
  return sha256Pure(bytes);
}

// Bit-for-bit identical to Go storage.ComputeFileQuickHash
export async function computeFileQuickHash(file: globalThis.File): Promise<string> {
  const size = file.size;
  if (size <= 3 * QUICK_HASH_WINDOW) {
    const ab = await file.arrayBuffer();
    return sha256Bytes(new Uint8Array(ab));
  }

  const midStart = Math.floor(size / 2) - QUICK_HASH_WINDOW / 2;
  const [bHead, bMid, bTail] = await Promise.all([
    file.slice(0, QUICK_HASH_WINDOW).arrayBuffer(),
    file.slice(midStart, midStart + QUICK_HASH_WINDOW).arrayBuffer(),
    file.slice(size - QUICK_HASH_WINDOW, size).arrayBuffer(),
  ]);

  const combined = new Uint8Array(8 + QUICK_HASH_WINDOW * 3);
  const dv = new DataView(combined.buffer);
  dv.setBigUint64(0, BigInt(size), false);
  combined.set(new Uint8Array(bHead), 8);
  combined.set(new Uint8Array(bMid), 8 + QUICK_HASH_WINDOW);
  combined.set(new Uint8Array(bTail), 8 + QUICK_HASH_WINDOW * 2);

  return sha256Bytes(combined);
}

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

interface TrackedUploadItem extends QueuedFile {
  quickHash?: string;
  done: boolean;
}

interface JobRuntimeController {
  destDir: string;
  forceOverwrite: boolean;
  items: TrackedUploadItem[];
  totalBytes: number;
  paused: boolean;
  cancelled: boolean;
  running: boolean;
  activeXHR: XMLHttpRequest | null;
  activeChunkUploadId: string | null;
  activeSmallBatch: TrackedUploadItem[];
}

let nextJobSeq = 1;

export const UploadProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { toast } = useFeedback();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [forceOverwriteMode, setForceOverwriteState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SYNC_MODE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const setForceOverwriteMode = useCallback((v: boolean) => {
    setForceOverwriteState(v);
    try {
      localStorage.setItem(SYNC_MODE_STORAGE_KEY, v ? '1' : '0');
    } catch {}
  }, []);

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

  const sendMicroBatchXHR = (
    ctrl: JobRuntimeController,
    destDir: string,
    batch: TrackedUploadItem[],
    onProgress: (loaded: number) => void
  ): Promise<UploadResponse> =>
    new Promise((resolve, reject) => {
      if (ctrl.cancelled) return reject(new Error('CANCELLED'));
      if (ctrl.paused) return reject(new Error('PAUSED'));

      const fd = new FormData();
      for (const item of batch) {
        fd.append('path', item.relPath);
        fd.append('file', item.file, item.file.name);
      }

      const xhr = new XMLHttpRequest();
      ctrl.activeXHR = xhr;
      xhr.open('POST', `/api/storage/upload?dir=${encodeURIComponent(destDir)}`);
      const token = getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && !ctrl.cancelled && !ctrl.paused) {
          onProgress(ev.loaded);
        }
      };

      xhr.onload = () => {
        ctrl.activeXHR = null;
        if (ctrl.cancelled) return reject(new Error('CANCELLED'));
        if (ctrl.paused) return reject(new Error('PAUSED'));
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
        if (ctrl.cancelled) return reject(new Error('CANCELLED'));
        if (ctrl.paused) return reject(new Error('PAUSED'));
        reject(new Error('Lỗi kết nối mạng khi tải tệp lên'));
      };

      xhr.onabort = () => {
        ctrl.activeXHR = null;
        reject(new Error(ctrl.paused ? 'PAUSED' : 'CANCELLED'));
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
      if (ctrl.cancelled) return reject(new Error('CANCELLED'));
      if (ctrl.paused) return reject(new Error('PAUSED'));

      const xhr = new XMLHttpRequest();
      ctrl.activeXHR = xhr;
      xhr.open(
        'POST',
        `/api/storage/upload/chunk?action=append&id=${encodeURIComponent(uploadId)}&offset=${offset}`
      );
      const token = getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && !ctrl.cancelled && !ctrl.paused) {
          onProgress(ev.loaded);
        }
      };

      xhr.onload = () => {
        ctrl.activeXHR = null;
        if (ctrl.cancelled) return reject(new Error('CANCELLED'));
        if (ctrl.paused) return reject(new Error('PAUSED'));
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
        if (ctrl.cancelled) return reject(new Error('CANCELLED'));
        if (ctrl.paused) return reject(new Error('PAUSED'));
        reject(new Error('Mất kết nối mạng khi truyền chunk'));
      };

      xhr.onabort = () => {
        ctrl.activeXHR = null;
        reject(new Error(ctrl.paused ? 'PAUSED' : 'CANCELLED'));
      };

      xhr.send(blob);
    });

  const uploadResumableFile = async (
    ctrl: JobRuntimeController,
    item: TrackedUploadItem,
    onFileProgress: (loadedInFile: number, wasResumed: boolean) => void
  ): Promise<{ overwritten: boolean; skipped: boolean; resumedFrom: number }> => {
    if (!item.quickHash) {
      item.quickHash = await computeFileQuickHash(item.file);
    }

    const initRes = await apiFetch<{
      ok: boolean;
      uploadId: string;
      resumeOffset: number;
      skipped: boolean;
    }>('/api/storage/upload/chunk?action=init', {
      method: 'POST',
      body: JSON.stringify({
        dir: ctrl.destDir,
        relPath: item.relPath,
        totalSize: item.file.size,
        quickHash: item.quickHash,
        forceOverwrite: ctrl.forceOverwrite,
      }),
    });

    if (initRes.skipped) {
      onFileProgress(item.file.size, false);
      return { overwritten: false, skipped: true, resumedFrom: 0 };
    }

    const uploadId = initRes.uploadId;
    const resumedFrom = Math.max(0, initRes.resumeOffset || 0);
    ctrl.activeChunkUploadId = uploadId;

    try {
      let offset = resumedFrom;
      const total = item.file.size;
      if (resumedFrom > 0) {
        onFileProgress(resumedFrom, true);
      }

      while (offset < total) {
        if (ctrl.cancelled) throw new Error('CANCELLED');
        if (ctrl.paused) throw new Error('PAUSED');

        const end = Math.min(offset + CHUNK_SIZE, total);
        const slice = item.file.slice(offset, end);

        let attempt = 0;
        while (true) {
          try {
            await sendRawChunkXHR(ctrl, uploadId, offset, slice, (inChunk) => {
              onFileProgress(Math.min(total, offset + inChunk), resumedFrom > 0);
            });
            break;
          } catch (err: any) {
            if (ctrl.cancelled || err?.message === 'CANCELLED') throw new Error('CANCELLED');
            if (ctrl.paused || err?.message === 'PAUSED') throw new Error('PAUSED');
            attempt += 1;
            if (attempt >= 3) throw err;
            await new Promise((r) => window.setTimeout(r, 1000 * attempt));
          }
        }

        offset = end;
        onFileProgress(offset, resumedFrom > 0);
      }

      const doneRes = await apiFetch<{ ok: boolean; file?: { overwritten?: boolean } }>(
        `/api/storage/upload/chunk?action=complete&id=${encodeURIComponent(uploadId)}`,
        { method: 'POST' }
      );
      ctrl.activeChunkUploadId = null;
      return { overwritten: !!doneRes.file?.overwritten, skipped: false, resumedFrom };
    } catch (err: any) {
      if (ctrl.activeChunkUploadId) {
        const uid = ctrl.activeChunkUploadId;
        ctrl.activeChunkUploadId = null;
        // On PAUSE or network error: keep=1 preserves .nexus-resume-*.part on disk!
        // On explicit CANCEL: keep=0 deletes .nexus-resume-*.part immediately!
        const keep = ctrl.cancelled && !ctrl.paused ? '0' : '1';
        apiFetch(`/api/storage/upload/chunk?action=abort&id=${encodeURIComponent(uid)}&keep=${keep}`, {
          method: 'POST',
        }).catch(() => {});
      }
      throw err;
    }
  };

  const runJobWorker = useCallback(
    async (jobId: string) => {
      const ctrl = controllersRef.current.get(jobId);
      if (!ctrl || ctrl.running) return;
      ctrl.running = true;
      ctrl.paused = false;

      const totalBytes = ctrl.totalBytes;
      let completedBytes = ctrl.items.filter((it) => it.done).reduce((acc, it) => acc + it.file.size, 0);
      let completedFiles = ctrl.items.filter((it) => it.done).length;
      let skippedFiles = 0;
      let resumedFiles = 0;
      let uploadedFiles = 0;
      let overwrittenFiles = 0;
      const allErrors: string[] = [];

      updateJob(jobId, {
        status: 'uploading',
        error: undefined,
        completedFiles,
        loadedBytes: completedBytes,
        percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 0,
      });

      let lastSpeedTs = performance.now();
      let lastSpeedBytes = completedBytes;
      let smoothedSpeed = 0;

      const reportProgress = (inFlightLoaded: number, currentName?: string) => {
        if (ctrl.cancelled || ctrl.paused) return;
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
        // Step 1: Compute fast quickHash & run Preflight Smart Sync check on pending items
        const pending = ctrl.items.filter((it) => !it.done);
        const PREFLIGHT_CHUNK = 150;
        const preflightMap = new Map<string, PreflightItemResult>();

        for (let i = 0; i < pending.length; i += PREFLIGHT_CHUNK) {
          if (ctrl.cancelled) throw new Error('CANCELLED');
          if (ctrl.paused) throw new Error('PAUSED');
          const slice = pending.slice(i, i + PREFLIGHT_CHUNK);
          updateJob(jobId, { currentFileName: `Đang kiểm tra thay đổi (${Math.min(pending.length, i + slice.length)}/${pending.length})...` });

          await Promise.all(
            slice.map(async (it) => {
              if (!it.quickHash) {
                it.quickHash = await computeFileQuickHash(it.file);
              }
            })
          );

          const pfRes = await apiFetch<{ ok: boolean; results: PreflightItemResult[] }>(
            '/api/storage/upload/preflight',
            {
              method: 'POST',
              body: JSON.stringify({
                dir: ctrl.destDir,
                forceOverwrite: ctrl.forceOverwrite,
                items: slice.map((it) => ({
                  relPath: it.relPath,
                  size: it.file.size,
                  quickHash: it.quickHash || '',
                })),
              }),
            }
          );
          for (const r of pfRes.results || []) {
            preflightMap.set(r.relPath, r);
          }
        }

        // Instantly mark "skip" (unchanged) files as done!
        for (const it of pending) {
          const pf = preflightMap.get(it.relPath);
          if (!ctrl.forceOverwrite && pf?.action === 'skip') {
            it.done = true;
            completedBytes += it.file.size;
            completedFiles += 1;
            skippedFiles += 1;
          }
        }

        if (skippedFiles > 0) {
          lastSpeedBytes = completedBytes;
          lastSpeedTs = performance.now();
          updateJob(jobId, {
            completedFiles,
            skippedFiles,
            loadedBytes: completedBytes,
            percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 100,
          });
        }

        // Step 2: Separate remaining pending items into small (<1MB) micro-batches & resumable (>=1MB) files
        const stillPending = ctrl.items.filter((it) => !it.done);
        const smallPending = stillPending.filter((it) => it.file.size < CHUNKED_FILE_THRESHOLD);
        const largePending = stillPending.filter((it) => it.file.size >= CHUNKED_FILE_THRESHOLD);

        // Upload small files in crisp micro-batches so every completed file is saved on disk immediately
        let idx = 0;
        while (idx < smallPending.length) {
          if (ctrl.cancelled) throw new Error('CANCELLED');
          if (ctrl.paused) throw new Error('PAUSED');

          const batch: TrackedUploadItem[] = [];
          let batchBytes = 0;
          while (
            idx < smallPending.length &&
            (batch.length === 0 ||
              (batch.length < MICRO_BATCH_MAX_FILES &&
                batchBytes + smallPending[idx].file.size <= MICRO_BATCH_MAX_BYTES))
          ) {
            batch.push(smallPending[idx]);
            batchBytes += smallPending[idx].file.size;
            idx += 1;
          }

          const label = batch.length === 1 ? batch[0].relPath : `${batch[0].relPath} (+${batch.length - 1} tệp)`;
          updateJob(jobId, { currentFileName: label });
          ctrl.activeSmallBatch = batch;

          try {
            const res = await sendMicroBatchXHR(ctrl, ctrl.destDir, batch, (loaded) => {
              reportProgress(Math.min(loaded, batchBytes));
            });
            ctrl.activeSmallBatch = [];

            for (const b of batch) b.done = true;
            completedBytes += batchBytes;
            completedFiles += batch.length;
            uploadedFiles += res.uploaded || 0;
            overwrittenFiles += res.overwritten || 0;
            if (res.errors?.length) allErrors.push(...res.errors);
          } catch (batchErr) {
            ctrl.activeSmallBatch = [];
            // Reconcile any files from this in-flight micro-batch that already finished writing on the server
            try {
              await new Promise((r) => window.setTimeout(r, 120));
              await Promise.all(
                batch.map(async (it) => {
                  if (!it.quickHash) it.quickHash = await computeFileQuickHash(it.file);
                })
              );
              const checkRes = await apiFetch<{ ok: boolean; results: PreflightItemResult[] }>(
                '/api/storage/upload/preflight',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    dir: ctrl.destDir,
                    forceOverwrite: false,
                    items: batch.map((it) => ({
                      relPath: it.relPath,
                      size: it.file.size,
                      quickHash: it.quickHash || '',
                    })),
                  }),
                }
              );
              const landed = new Set(
                (checkRes.results || []).filter((r) => r.action === 'skip').map((r) => r.relPath)
              );
              if (landed.size > 0) {
                for (const b of batch) {
                  if (landed.has(b.relPath) && !b.done) {
                    b.done = true;
                    completedBytes += b.file.size;
                    completedFiles += 1;
                  }
                }
                updateJob(jobId, {
                  completedFiles,
                  loadedBytes: completedBytes,
                  percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 99,
                });
              }
            } catch {}
            throw batchErr;
          }

          updateJob(jobId, {
            completedFiles,
            loadedBytes: completedBytes,
            percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 99,
          });
          notifyCompleted(ctrl.destDir);
        }

        // Upload >= 1MB files individually with 4 MB disk-backed resumable .part streaming
        for (const item of largePending) {
          if (ctrl.cancelled) throw new Error('CANCELLED');
          if (ctrl.paused) throw new Error('PAUSED');

          const pf = preflightMap.get(item.relPath);
          const resumeHint = !ctrl.forceOverwrite && pf?.action === 'resume' && pf.resumeOffset > 0;
          updateJob(jobId, {
            currentFileName: resumeHint
              ? `${item.relPath} (nối tiếp từ ${Math.round((pf!.resumeOffset / item.file.size) * 100)}%)`
              : item.relPath,
          });

          let countedResumed = false;
          const res = await uploadResumableFile(ctrl, item, (inFileLoaded, wasResumed) => {
            if (wasResumed && !countedResumed) {
              countedResumed = true;
              resumedFiles += 1;
              lastSpeedBytes = completedBytes + inFileLoaded;
              lastSpeedTs = performance.now();
              updateJob(jobId, { resumedFiles });
            }
            reportProgress(inFileLoaded);
          });

          item.done = true;
          completedBytes += item.file.size;
          completedFiles += 1;
          if (res.skipped) {
            skippedFiles += 1;
          } else {
            uploadedFiles += 1;
            if (res.overwritten) overwrittenFiles += 1;
          }

          updateJob(jobId, {
            completedFiles,
            skippedFiles,
            resumedFiles,
            loadedBytes: completedBytes,
            percent: totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 99,
          });
          notifyCompleted(ctrl.destDir);
        }

        updateJob(jobId, {
          completedFiles: ctrl.items.length,
          skippedFiles,
          resumedFiles,
          loadedBytes: totalBytes,
          percent: 100,
          speedBps: 0,
          etaSec: null,
          status: 'completed',
        });

        const destLabel = ctrl.destDir.split('/').pop() || ctrl.destDir;
        const notes: string[] = [];
        if (uploadedFiles > 0) notes.push(`tải mới/cập nhật ${uploadedFiles}`);
        if (resumedFiles > 0) notes.push(`nối tiếp ${resumedFiles}`);
        if (skippedFiles > 0) notes.push(`bỏ qua ${skippedFiles} tệp không đổi`);
        if (overwrittenFiles > 0) notes.push(`ghi đè ${overwrittenFiles}`);
        toast.success(
          `Đồng bộ xong → ${destLabel}`,
          notes.length > 0 ? notes.join(' • ') : ctrl.destDir
        );
        if (allErrors.length > 0) {
          toast.warning(`Có ${allErrors.length} tệp lỗi`, allErrors.slice(0, 2).join('; '));
        }
        notifyCompleted(ctrl.destDir);
        controllersRef.current.delete(jobId);
      } catch (err: any) {
        if (ctrl.paused || err?.message === 'PAUSED') {
          updateJob(jobId, { status: 'paused', speedBps: 0, etaSec: null });
          notifyCompleted(ctrl.destDir);
        } else if (ctrl.cancelled || err?.message === 'CANCELLED') {
          updateJob(jobId, { status: 'cancelled', speedBps: 0, etaSec: null });
          controllersRef.current.delete(jobId);
          notifyCompleted(ctrl.destDir);
        } else {
          const msg = err?.message || 'Lỗi tải tệp lên';
          // Keep controller so user can click "Tiếp tục" right after network comes back!
          updateJob(jobId, { status: 'error', error: msg, speedBps: 0, etaSec: null });
          toast.error('Tải lên bị gián đoạn (đã giữ dữ liệu tải dở để nối tiếp)', msg);
        }
      } finally {
        ctrl.running = false;
      }
    },
    [notifyCompleted, toast, updateJob]
  );

  const enqueueUpload = useCallback(
    (destDir: string, items: QueuedFile[], forceOverwriteOverride?: boolean) => {
      if (!items.length || !destDir) return;

      const useForce = forceOverwriteOverride ?? forceOverwriteMode;
      const jobId = `up-${Date.now()}-${nextJobSeq++}`;
      const totalBytes = items.reduce((acc, it) => acc + it.file.size, 0);

      const tracked: TrackedUploadItem[] = items.map((it) => ({
        file: it.file,
        relPath: it.relPath,
        done: false,
      }));

      const ctrl: JobRuntimeController = {
        destDir,
        forceOverwrite: useForce,
        items: tracked,
        totalBytes,
        paused: false,
        cancelled: false,
        running: false,
        activeXHR: null,
        activeChunkUploadId: null,
        activeSmallBatch: [],
      };
      controllersRef.current.set(jobId, ctrl);

      const newJob: UploadJob = {
        id: jobId,
        targetDir: destDir,
        forceOverwrite: useForce,
        totalFiles: items.length,
        completedFiles: 0,
        skippedFiles: 0,
        resumedFiles: 0,
        currentFileName: items[0].relPath,
        totalBytes,
        loadedBytes: 0,
        percent: 0,
        speedBps: 0,
        etaSec: null,
        status: 'uploading',
        startedAt: Date.now(),
      };

      setJobs((prev) => [newJob, ...prev]);
      runJobWorker(jobId);
    },
    [forceOverwriteMode, runJobWorker]
  );

  const pauseJob = useCallback(
    (jobId: string) => {
      const ctrl = controllersRef.current.get(jobId);
      if (!ctrl || ctrl.paused || ctrl.cancelled) return;
      ctrl.paused = true;
      if (ctrl.activeXHR) {
        try {
          ctrl.activeXHR.abort();
        } catch {}
        ctrl.activeXHR = null;
      }
      if (ctrl.activeChunkUploadId) {
        const uid = ctrl.activeChunkUploadId;
        ctrl.activeChunkUploadId = null;
        apiFetch(`/api/storage/upload/chunk?action=abort&id=${encodeURIComponent(uid)}&keep=1`, {
          method: 'POST',
        }).catch(() => {});
      }
      updateJob(jobId, { status: 'paused', speedBps: 0, etaSec: null });
      toast.info('Đã tạm dừng tải lên', 'Toàn bộ dữ liệu đã tải được giữ nguyên trên đĩa để bạn bấm Tiếp tục bất cứ lúc nào.');
    },
    [toast, updateJob]
  );

  const resumeJob = useCallback(
    (jobId: string) => {
      const ctrl = controllersRef.current.get(jobId);
      if (!ctrl || ctrl.running) return;
      runJobWorker(jobId);
    },
    [runJobWorker]
  );

  const cancelJob = useCallback(
    (jobId: string) => {
      const ctrl = controllersRef.current.get(jobId);
      if (ctrl) {
        ctrl.cancelled = true;
        ctrl.paused = false;
        if (ctrl.activeXHR) {
          try {
            ctrl.activeXHR.abort();
          } catch {}
          ctrl.activeXHR = null;
        }
        if (ctrl.activeChunkUploadId) {
          const uid = ctrl.activeChunkUploadId;
          ctrl.activeChunkUploadId = null;
          apiFetch(`/api/storage/upload/chunk?action=abort&id=${encodeURIComponent(uid)}&keep=0`, {
            method: 'POST',
          }).catch(() => {});
        }
        controllersRef.current.delete(jobId);
      }
      updateJob(jobId, { status: 'cancelled', speedBps: 0, etaSec: null });
      toast.info('Đã hủy tải lên & xóa tệp tạm đang ghi dở', 'Các tệp đã hoàn tất trước đó vẫn được giữ nguyên.');
    },
    [toast, updateJob]
  );

  const dismissJob = useCallback((jobId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    controllersRef.current.delete(jobId);
  }, []);

  const clearFinishedJobs = useCallback(() => {
    setJobs((prev) => prev.filter((j) => j.status === 'uploading' || j.status === 'paused'));
  }, []);

  const activeSummary = useMemo<ActiveUploadSummary>(() => {
    const active = jobs.filter((j) => j.status === 'uploading');
    const paused = jobs.filter((j) => j.status === 'paused');
    const tracked = [...active, ...paused];
    if (tracked.length === 0) {
      return {
        activeCount: 0,
        pausedCount: 0,
        overallPercent: 0,
        totalLoaded: 0,
        totalBytes: 0,
        totalSpeedBps: 0,
      };
    }
    const totalBytes = tracked.reduce((acc, j) => acc + j.totalBytes, 0);
    const totalLoaded = tracked.reduce((acc, j) => acc + j.loadedBytes, 0);
    const totalSpeedBps = active.reduce((acc, j) => acc + j.speedBps, 0);
    const overallPercent = totalBytes > 0 ? Math.min(99, Math.round((totalLoaded / totalBytes) * 100)) : 0;
    return {
      activeCount: active.length,
      pausedCount: paused.length,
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
      forceOverwriteMode,
      setForceOverwriteMode,
      enqueueUpload,
      pauseJob,
      resumeJob,
      cancelJob,
      dismissJob,
      clearFinishedJobs,
      subscribeCompletion,
    }),
    [
      jobs,
      activeSummary,
      forceOverwriteMode,
      setForceOverwriteMode,
      enqueueUpload,
      pauseJob,
      resumeJob,
      cancelJob,
      dismissJob,
      clearFinishedJobs,
      subscribeCompletion,
    ]
  );

  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
};

// Detailed upload queue panel rendered inside StorageView
export const StorageUploadQueuePanel: React.FC = () => {
  const { jobs, pauseJob, resumeJob, cancelJob, dismissJob, clearFinishedJobs } = useUploadManager();
  if (jobs.length === 0) return null;

  const hasFinished = jobs.some((j) => j.status !== 'uploading' && j.status !== 'paused');

  return (
    <div className="bg-slate-900/90 border border-cyan-500/35 rounded-2xl p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-white">
          <Upload className="w-4 h-4 text-cyan-400" />
          <span>Tiến trình Tải lên & Đồng bộ Thông minh ({jobs.length})</span>
          <span className="text-[11px] font-normal text-slate-400 hidden sm:inline">
            • Tự lưu dữ liệu từng mốc 4 MB để nối tiếp nhanh khi tạm dừng / rớt mạng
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

      <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
        {jobs.map((job) => {
          const isRunning = job.status === 'uploading';
          const isPaused = job.status === 'paused';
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
                  : isPaused
                    ? 'bg-amber-950/25 border-amber-500/35'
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
                  ) : isPaused ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : isErr ? (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  ) : (
                    <Ban className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}

                  <div className="min-w-0">
                    <div className="font-medium text-slate-100 truncate">
                      {isRunning
                        ? `Đang tải: ${job.currentFileName}`
                        : isPaused
                          ? `Đang tạm dừng (đã lưu ${job.percent}%) — ${job.currentFileName}`
                          : isDone
                            ? `Hoàn tất đồng bộ ${job.totalFiles} tệp`
                            : isCancelled
                              ? `Đã hủy & xóa tạm (${job.completedFiles}/${job.totalFiles} tệp đã xong vẫn giữ)`
                              : `Gián đoạn (đã lưu ${job.percent}%): ${job.error || 'Lỗi mạng'}`}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono truncate flex flex-wrap items-center gap-1.5">
                      <span>
                        Đích: {job.targetDir} • {job.completedFiles}/{job.totalFiles} tệp
                      </span>
                      {job.skippedFiles > 0 && (
                        <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          <FastForward className="w-2.5 h-2.5 inline mr-0.5" />
                          Bỏ qua {job.skippedFiles} giống hệt
                        </span>
                      )}
                      {job.resumedFiles > 0 && (
                        <span className="px-1.5 py-0.2 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                          Nối tiếp {job.resumedFiles} tệp
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="text-right font-mono text-[11px] mr-1">
                    <div className="text-cyan-200 font-semibold">
                      {formatBytes(job.loadedBytes)} / {formatBytes(job.totalBytes)} ({job.percent}%)
                    </div>
                    {isRunning && (
                      <div className="text-slate-400">
                        {job.speedBps > 0 ? `${formatBytes(job.speedBps)}/s` : 'Đang kiểm tra...'}
                        {etaTxt ? ` • ${etaTxt}` : ''}
                      </div>
                    )}
                  </div>

                  {isRunning && (
                    <>
                      <button
                        onClick={() => pauseJob(job.id)}
                        className="px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/35 text-[11px] font-semibold text-amber-200 flex items-center gap-1 cursor-pointer"
                        title="Tạm dừng và giữ toàn bộ % đã tải để nối tiếp sau"
                      >
                        <Pause className="w-3 h-3" />
                        <span>Tạm dừng</span>
                      </button>
                      <button
                        onClick={() => cancelJob(job.id)}
                        className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/35 text-[11px] font-semibold text-rose-200 cursor-pointer"
                        title="Hủy bỏ và xóa tệp tạm .part đang tải dở"
                      >
                        Hủy
                      </button>
                    </>
                  )}

                  {(isPaused || isErr) && (
                    <>
                      <button
                        onClick={() => resumeJob(job.id)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-500/40 text-[11px] font-bold text-emerald-200 flex items-center gap-1 cursor-pointer"
                        title="Tiếp tục tải từ đúng vị trí % đang dừng"
                      >
                        <Play className="w-3 h-3" />
                        <span>Tiếp tục</span>
                      </button>
                      <button
                        onClick={() => cancelJob(job.id)}
                        className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/35 text-[11px] font-semibold text-rose-200 cursor-pointer"
                        title="Hủy bỏ và xóa tệp tạm .part đang tải dở"
                      >
                        Xóa tạm
                      </button>
                    </>
                  )}

                  {(isDone || isCancelled) && (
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
                      : isPaused
                        ? 'bg-amber-400'
                        : isErr
                          ? 'bg-rose-400'
                          : isCancelled
                            ? 'bg-slate-500'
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
  const { jobs, activeSummary, pauseJob, resumeJob, dismissJob } = useUploadManager();
  const [minimized, setMinimized] = useState(false);

  if (!visible || jobs.length === 0) return null;

  const primaryJob =
    jobs.find((j) => j.status === 'uploading') ||
    jobs.find((j) => j.status === 'paused') ||
    jobs[0];
  const isUploading = activeSummary.activeCount > 0;
  const isPaused = !isUploading && activeSummary.pausedCount > 0;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] bg-slate-900/95 backdrop-blur-md border border-cyan-500/40 rounded-2xl shadow-2xl overflow-hidden">
      <div className="px-3.5 py-2.5 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs font-semibold text-white">
          {isUploading ? (
            <Upload className="w-3.5 h-3.5 text-cyan-400 animate-bounce shrink-0" />
          ) : isPaused ? (
            <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : primaryJob.status === 'completed' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          )}
          <span className="truncate">
            {isUploading
              ? `Đang tải ngầm (${activeSummary.overallPercent}%)`
              : isPaused
                ? `Tạm dừng tải (${activeSummary.overallPercent}%)`
                : primaryJob.status === 'completed'
                  ? 'Đồng bộ tệp hoàn tất'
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
          {!isUploading && !isPaused && (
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
            const paused = job.status === 'paused' || job.status === 'error';
            const eta = running ? formatEta(job.etaSec) : '';
            return (
              <div key={job.id} className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-slate-200 truncate">{job.currentFileName}</span>
                  {running ? (
                    <button
                      onClick={() => pauseJob(job.id)}
                      className="text-amber-300 hover:text-amber-200 font-semibold shrink-0 cursor-pointer"
                    >
                      Tạm dừng
                    </button>
                  ) : paused ? (
                    <button
                      onClick={() => resumeJob(job.id)}
                      className="text-emerald-300 hover:text-emerald-200 font-semibold shrink-0 cursor-pointer"
                    >
                      Tiếp tục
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
                        : job.status === 'paused'
                          ? 'bg-amber-400'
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
