import React, { useState, useEffect, useRef } from 'react';
import {
  Box,
  Play,
  Square,
  RotateCw,
  Trash2,
  ScrollText,
  Info,
  RefreshCw,
  HardDrive,
  Network,
  Layers,
  Copy,
  Check,
  X,
  Pause,
  ArrowDown,
  Search,
  Hammer,
} from 'lucide-react';
import {
  ContainerSummary,
  DockerAccessStatus,
  ImageSummary,
  VolumeSummary,
  NetworkSummary,
} from '../types';
import { apiFetch, formatBytes, wsUrl } from '../api';
import { useFeedback } from './Feedback';

export const DockerView: React.FC = () => {
  const { toast, confirmDialog } = useFeedback();
  const [subTab, setSubTab] = useState<'containers' | 'images' | 'volumes' | 'networks'>('containers');
  const [containers, setContainers] = useState<ContainerSummary[]>([]);
  const [status, setStatus] = useState<DockerAccessStatus | null>(null);
  const [images, setImages] = useState<ImageSummary[]>([]);
  const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
  const [networks, setNetworks] = useState<NetworkSummary[]>([]);
  const [withStats, setWithStats] = useState(true);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [busyActions, setBusyActions] = useState<
    Record<string, { action: string; progress: number | null; message?: string }>
  >({});
  const progressTimersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    return () => {
      Object.values(progressTimersRef.current).forEach((timer) => window.clearInterval(timer));
    };
  }, []);

  const [drawerTitle, setDrawerTitle] = useState('');
  const [drawerContent, setDrawerContent] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'logs' | 'inspect'>('inspect');

  // Realtime Docker logs state
  const [logContainerId, setLogContainerId] = useState<string | null>(null);
  const [logLive, setLogLive] = useState(false);
  const [logPaused, setLogPaused] = useState(false);
  const [logAutoScroll, setLogAutoScroll] = useState(true);
  const [logFilter, setLogFilter] = useState('');
  const logPausedRef = useRef(false);
  const logBoxRef = useRef<HTMLPreElement | null>(null);
  const logWsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    logPausedRef.current = logPaused;
  }, [logPaused]);

  const loadContainers = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ containers: ContainerSummary[]; status: DockerAccessStatus }>(
        `/api/docker/containers?stats=${withStats}`
      );
      setContainers(res.containers || []);
      setStatus(res.status);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const loadResources = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        status: DockerAccessStatus;
        images: ImageSummary[];
        volumes: VolumeSummary[];
        networks: NetworkSummary[];
      }>('/api/docker/resources');
      setStatus(res.status);
      setImages(res.images || []);
      setVolumes(res.volumes || []);
      setNetworks(res.networks || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'containers') loadContainers();
    else loadResources();
  }, [subTab, withStats]);

  const doAction = async (id: string, name: string, action: string) => {
    const busyKey = action === 'rebuild-stack' ? `stack:${name}` : id;
    if (busyActions[busyKey]) return;
    if (action === 'remove') {
      const ok = await confirmDialog({
        title: 'Xóa vĩnh viễn Container',
        target: name,
        message:
          'Container này sẽ bị dừng và xóa khỏi Docker Engine. Dữ liệu bên trong container không gắn Volume ngoài sẽ bị mất.',
        confirmText: 'Xóa Container',
        variant: 'danger',
      });
      if (!ok) return;
    } else if (action === 'stop') {
      const ok = await confirmDialog({
        title: 'Dừng Container đang chạy',
        target: name,
        message: 'Ứng dụng gắn với container này sẽ tạm ngừng phục vụ cho đến khi bạn bật lại.',
        confirmText: 'Dừng Container',
        variant: 'warning',
      });
      if (!ok) return;
    } else if (action === 'rebuild') {
      const ok = await confirmDialog({
        title: 'Rebuild & Khởi chạy lại Container',
        target: name,
        message:
          'Hệ thống sẽ chạy docker compose up -d --build --force-recreate --no-deps cho service này. Quá trình build có thể mất từ vài chục giây đến vài phút.',
        confirmText: 'Rebuild ngay',
        variant: 'primary',
      });
      if (!ok) return;
    } else if (action === 'rebuild-stack') {
      const ok = await confirmDialog({
        title: 'Rebuild cả cụm Docker Compose',
        target: name,
        message:
          'Hệ thống sẽ chạy docker compose up -d --build --force-recreate cho toàn bộ các service trong cụm Compose này. Quá trình build có thể mất từ vài chục giây đến vài phút.',
        confirmText: 'Rebuild cả cụm',
        variant: 'primary',
      });
      if (!ok) return;
    }

    const isBuildAction = action === 'rebuild' || action === 'rebuild-stack';
    let timer: number | undefined;
    if (isBuildAction) {
      setBusyActions((prev) => ({
        ...prev,
        [busyKey]: { action, progress: null, message: 'Đang khởi tạo build...' },
      }));
    } else {
      setBusyActions((prev) => ({ ...prev, [busyKey]: { action, progress: 10 } }));
      timer = window.setInterval(() => {
        setBusyActions((prev) => {
          const cur = prev[busyKey];
          if (!cur || cur.progress === null || cur.progress >= 92) return prev;
          const step = cur.progress < 50 ? 11 : cur.progress < 75 ? 6 : 2;
          return { ...prev, [busyKey]: { ...cur, progress: Math.min(92, cur.progress + step) } };
        });
      }, 180);
      progressTimersRef.current[busyKey] = timer;
    }

    try {
      const res = await apiFetch<{ ok: boolean; async?: boolean; jobId?: string }>(
        '/api/docker/container/action',
        {
          method: 'POST',
          body: JSON.stringify({ id, action }),
        }
      );

      if (isBuildAction && res?.async && res.jobId) {
        const jobId = res.jobId;
        while (true) {
          await new Promise((resolve) => window.setTimeout(resolve, 1000));
          const job = await apiFetch<{
            status: 'running' | 'done' | 'error';
            percent?: number;
            hasPercent?: boolean;
            message?: string;
            error?: string;
          }>(`/api/docker/rebuild/status?id=${encodeURIComponent(jobId)}`);
          setBusyActions((prev) => ({
            ...prev,
            [busyKey]: {
              action,
              progress: job.hasPercent && typeof job.percent === 'number' ? job.percent : null,
              message: job.message,
            },
          }));
          if (job.status === 'done') {
            break;
          }
          if (job.status === 'error') {
            throw new Error(job.error || 'Rebuild thất bại');
          }
        }
      }

      if (timer !== undefined) {
        window.clearInterval(timer);
        delete progressTimersRef.current[busyKey];
      }
      setBusyActions((prev) => ({ ...prev, [busyKey]: { action, progress: 100 } }));
      toast.success(
        action === 'rebuild-stack' ? 'Đã Rebuild cả cụm Compose' : `Đã thực thi ${action.toUpperCase()}`,
        action === 'rebuild-stack' ? `Compose: ${name}` : `Container: ${name}`
      );
      await loadContainers();
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    } catch (e: any) {
      if (timer !== undefined) {
        window.clearInterval(timer);
        delete progressTimersRef.current[busyKey];
      }
      toast.error(
        action === 'rebuild-stack'
          ? `Không thể rebuild cụm "${name}"`
          : `Không thể ${action} container "${name}"`,
        e.message
      );
    } finally {
      setBusyActions((prev) => {
        const next = { ...prev };
        delete next[busyKey];
        return next;
      });
    }
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    setLogContainerId(null);
    setLogLive(false);
    logWsRef.current?.close();
    logWsRef.current = null;
  };

  // Live WebSocket stream for container logs
  useEffect(() => {
    if (!drawerOpen || drawerMode !== 'logs' || !logContainerId) {
      logWsRef.current?.close();
      logWsRef.current = null;
      setLogLive(false);
      return;
    }

    const ws = new WebSocket(wsUrl('/api/ws/docker/logs', { id: logContainerId, tail: '250' }));
    logWsRef.current = ws;

    ws.onopen = () => setLogLive(true);
    ws.onmessage = (ev) => {
      if (logPausedRef.current) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'log' && typeof msg.data === 'string') {
          setDrawerContent((prev) => {
            const next = prev + msg.data;
            // Keep latest ~260 KB to keep browser snappy on high-volume containers
            return next.length > 260000 ? next.slice(next.length - 220000) : next;
          });
        } else if (msg.type === 'error' && msg.error) {
          setDrawerContent((prev) => `${prev}\n[Lỗi stream log]: ${msg.error}\n`);
        }
      } catch {}
    };
    ws.onclose = () => setLogLive(false);

    return () => {
      ws.close();
      if (logWsRef.current === ws) logWsRef.current = null;
    };
  }, [drawerOpen, drawerMode, logContainerId]);

  // Keep newest logs pinned at the bottom automatically (running bottom-up!)
  useEffect(() => {
    if (!drawerOpen || drawerMode !== 'logs' || !logAutoScroll) return;
    const el = logBoxRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [drawerContent, drawerOpen, drawerMode, logAutoScroll, logFilter]);

  const showLogs = (c: ContainerSummary) => {
    setDrawerMode('logs');
    setDrawerTitle(`Live Logs — ${c.name} (${c.shortId})`);
    setDrawerContent('');
    setLogFilter('');
    setLogPaused(false);
    setLogAutoScroll(true);
    setLogContainerId(c.id);
    setDrawerOpen(true);
  };

  const showInspect = async (c: ContainerSummary) => {
    try {
      const res = await apiFetch<{ inspect: any }>(`/api/docker/container/inspect?id=${c.id}`);
      setLogContainerId(null);
      setDrawerMode('inspect');
      setDrawerTitle(`Docker Inspect — ${c.name}`);
      setDrawerContent(JSON.stringify(res.inspect, null, 2));
      setDrawerOpen(true);
    } catch (e: any) {
      toast.error(`Không thể đọc cấu hình Inspect của "${c.name}"`, e.message);
    }
  };

  const pruneImages = async () => {
    const ok = await confirmDialog({
      title: 'Dọn dẹp Docker Images thừa',
      message:
        'Toàn bộ các Docker Images không còn gắn với container nào (dangling) sẽ bị xóa để giải phóng dung lượng ổ cứng.',
      confirmText: 'Dọn dẹp ngay',
      variant: 'warning',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ spaceReclaimed: number }>('/api/docker/images/prune', { method: 'POST' });
      toast.success('Đã dọn dẹp Docker Images', `Giải phóng ${formatBytes(res.spaceReclaimed)} dung lượng ổ cứng.`);
      loadResources();
    } catch (e: any) {
      toast.error('Dọn dẹp Images thất bại', e.message);
    }
  };

  const deleteImage = async (id: string) => {
    const ok = await confirmDialog({
      title: 'Xóa Docker Image',
      target: id.replace('sha256:', '').slice(0, 16),
      message: 'Bạn có chắc chắn muốn xóa Docker Image này khỏi máy chủ?',
      confirmText: 'Xóa Image',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/docker/image?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast.success('Đã xóa Docker Image thành công');
      loadResources();
    } catch (e: any) {
      toast.error('Không thể xóa Docker Image', e.message);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Box className="w-5 h-5 text-sky-400" />
            <span>Quản trị Docker Engine</span>
            {status?.available && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-mono">
                v{status.serverVersion} • {status.running}/{status.containers} running
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Giao tiếp trực tiếp qua Unix Domain Socket <code className="text-slate-300">/var/run/docker.sock</code>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-xs">
            {[
              { id: 'containers', label: `Containers (${status?.containers ?? 0})` },
              { id: 'images', label: `Images (${status?.images ?? 0})` },
              { id: 'volumes', label: 'Volumes' },
              { id: 'networks', label: 'Networks' },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id as any)}
                className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer transition ${
                  subTab === t.id ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {subTab === 'containers' && (
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer bg-slate-950 border border-slate-800 px-3 py-1.5 rounded-xl">
              <input
                type="checkbox"
                checked={withStats}
                onChange={(e) => setWithStats(e.target.checked)}
                className="accent-cyan-500"
              />
              <span>Live CPU/RAM Stats</span>
            </label>
          )}

          <button
            onClick={() => (subTab === 'containers' ? loadContainers() : loadResources())}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>
      </div>

      {/* Socket Permission Guide if Locked */}
      {status && !status.available && (
        <div className="bg-slate-900/90 border border-amber-500/40 rounded-2xl p-6 space-y-3">
          <div className="text-amber-300 font-bold text-sm">
            Chưa thể truy cập trực tiếp vào Docker Daemon ({status.socketPath})
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Trên máy chủ này, Docker được cài qua Snap nên <code className="text-cyan-300">/var/run/docker.sock</code> đang thuộc quyền{' '}
            <code className="text-amber-300">root:root</code>. Bạn chỉ cần chạy 1 trong 2 lệnh dưới đây trong Web Terminal (hoặc terminal máy) để mở toàn bộ quyền quản lý Container, Stats, Logs, Images:
          </p>
          {status.fixHint && (
            <div className="flex items-center justify-between gap-3 bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 font-mono text-xs text-cyan-300">
              <span className=" select-all">{status.fixHint}</span>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(status.fixHint!);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 shrink-0 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Containers Tab */}
      {status?.available && subTab === 'containers' && (() => {
        type DisplayBlock =
          | { type: 'single'; container: ContainerSummary }
          | { type: 'group'; project: string; items: ContainerSummary[]; anchor?: ContainerSummary };

        const groupedByProject = new Map<string, ContainerSummary[]>();
        for (const c of containers) {
          if (c.composeProject) {
            const list = groupedByProject.get(c.composeProject) || [];
            list.push(c);
            groupedByProject.set(c.composeProject, list);
          }
        }

        const blocks: DisplayBlock[] = [];
        const emittedProjects = new Set<string>();
        for (const c of containers) {
          if (c.composeProject) {
            const groupItems = groupedByProject.get(c.composeProject) || [];
            if (groupItems.length >= 2) {
              if (!emittedProjects.has(c.composeProject)) {
                emittedProjects.add(c.composeProject);
                const anchor =
                  groupItems.find((item) => item.composeWorkdir && item.state === 'running') ||
                  groupItems.find((item) => item.composeWorkdir);
                blocks.push({ type: 'group', project: c.composeProject, items: groupItems, anchor });
              }
              continue;
            }
          }
          blocks.push({ type: 'single', container: c });
        }

        const renderContainerCard = (c: ContainerSummary, inGroup = false, groupBusy = false) => {
          const running = c.state === 'running';
          const busy = busyActions[c.id];
          const isBusy = Boolean(busy) || groupBusy;
          const isAction = (act: string) => busy?.action === act;
          return (
            <div
              key={c.id}
              className={`bg-slate-900/75 border rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 ${
                inGroup ? 'border-indigo-500/25' : 'border-slate-800/90'
              }`}
            >
              <div className="min-w-[240px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`w-2.5 h-2.5 rounded-full ${running ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                  <span className="text-sm font-bold text-white">{c.name}</span>
                  <span className="text-xs font-mono text-slate-400">({c.shortId})</span>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                      running ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {c.status}
                  </span>
                  {c.composeProject && (
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 font-mono">
                      compose: {c.composeProject}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-400 font-mono mt-1 truncate">
                  Image: <span className="text-slate-200">{c.image}</span> • Cmd: {c.command}
                </div>
                {c.ports?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {c.ports.map((p, idx) => (
                      <span
                        key={idx}
                        className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300"
                      >
                        {p.PublicPort ? `${p.IP || '0.0.0.0'}:${p.PublicPort} → ` : ''}
                        {p.PrivatePort}/{p.Type}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Live Container Telemetry */}
              {running && c.hasStats && (
                <div className="grid grid-cols-3 gap-3 bg-slate-950/80 border border-slate-800 rounded-xl px-4 py-2.5 text-xs font-mono shrink-0">
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">CPU</div>
                    <div className="text-cyan-400 font-bold">{c.cpuPercent.toFixed(1)}%</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">RAM</div>
                    <div className="text-emerald-400 font-bold">{formatBytes(c.memUsage)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Net I/O</div>
                    <div className="text-slate-300">
                      ↓{formatBytes(c.netRx, 0)} ↑{formatBytes(c.netTx, 0)}
                    </div>
                  </div>
                </div>
              )}

              {/* Controls */}
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {!running ? (
                  <button
                    disabled={isBusy}
                    onClick={() => doAction(c.id, c.name, 'start')}
                    className="relative overflow-hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-75 disabled:cursor-wait text-emerald-300 text-xs font-medium cursor-pointer"
                  >
                    {isAction('start') && (
                      <span
                        className="absolute inset-y-0 left-0 bg-emerald-400/25 transition-all duration-150"
                        style={{ width: `${busy!.progress}%` }}
                      />
                    )}
                    <Play className={`w-3.5 h-3.5 relative z-10 ${isAction('start') ? 'animate-pulse' : ''}`} />
                    <span className="relative z-10">
                      {isAction('start') ? `Start ${busy!.progress}%` : 'Start'}
                    </span>
                  </button>
                ) : (
                  <>
                    <button
                      disabled={isBusy}
                      onClick={() => doAction(c.id, c.name, 'restart')}
                      className="relative overflow-hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-75 disabled:cursor-wait text-amber-300 text-xs font-medium cursor-pointer"
                    >
                      {isAction('restart') && (
                        <span
                          className="absolute inset-y-0 left-0 bg-amber-400/25 transition-all duration-150"
                          style={{ width: `${busy!.progress}%` }}
                        />
                      )}
                      <RotateCw className={`w-3.5 h-3.5 relative z-10 ${isAction('restart') ? 'animate-spin' : ''}`} />
                      <span className="relative z-10">
                        {isAction('restart') ? `Restart ${busy!.progress}%` : 'Restart'}
                      </span>
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => doAction(c.id, c.name, 'stop')}
                      className="relative overflow-hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-75 disabled:cursor-wait text-rose-300 text-xs font-medium cursor-pointer"
                    >
                      {isAction('stop') && (
                        <span
                          className="absolute inset-y-0 left-0 bg-rose-400/25 transition-all duration-150"
                          style={{ width: `${busy!.progress}%` }}
                        />
                      )}
                      <Square className={`w-3.5 h-3.5 relative z-10 ${isAction('stop') ? 'animate-pulse' : ''}`} />
                      <span className="relative z-10">
                        {isAction('stop') ? `Stop ${busy!.progress}%` : 'Stop'}
                      </span>
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => doAction(c.id, c.name, c.state === 'paused' ? 'unpause' : 'pause')}
                      className="relative overflow-hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-75 disabled:cursor-wait text-slate-300 text-xs cursor-pointer"
                      title="Pause / Unpause"
                    >
                      {(isAction('pause') || isAction('unpause')) && (
                        <span
                          className="absolute inset-y-0 left-0 bg-slate-400/25 transition-all duration-150"
                          style={{ width: `${busy!.progress}%` }}
                        />
                      )}
                      <Pause className={`w-3.5 h-3.5 relative z-10 ${isAction('pause') || isAction('unpause') ? 'animate-pulse' : ''}`} />
                      {(isAction('pause') || isAction('unpause')) && (
                        <span className="relative z-10 font-mono text-[10px]">{busy!.progress}%</span>
                      )}
                    </button>
                  </>
                )}
                {c.composeWorkdir && c.composeService && (
                  <button
                    disabled={isBusy}
                    onClick={() => doAction(c.id, c.name, 'rebuild')}
                    className="relative overflow-hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-75 disabled:cursor-wait text-cyan-300 text-xs font-medium cursor-pointer"
                    title={`Build lại image & khởi chạy lại service "${c.composeService}" (${c.composeWorkdir})`}
                  >
                    {isAction('rebuild') && busy!.progress !== null && (
                      <span
                        className="absolute inset-y-0 left-0 bg-cyan-400/25 transition-all duration-150"
                        style={{ width: `${busy!.progress}%` }}
                      />
                    )}
                    <Hammer className={`w-3.5 h-3.5 relative z-10 ${isAction('rebuild') ? 'animate-bounce' : ''}`} />
                    <span className="relative z-10">
                      {isAction('rebuild')
                        ? busy!.progress !== null
                          ? `Rebuild ${busy!.progress}%`
                          : 'Đang build...'
                        : 'Rebuild'}
                    </span>
                  </button>
                )}
                <button
                  onClick={() => showLogs(c)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
                >
                  <ScrollText className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Logs</span>
                </button>
                <button
                  onClick={() => showInspect(c)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
                >
                  <Info className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Inspect</span>
                </button>
                <button
                  disabled={isBusy}
                  onClick={() => doAction(c.id, c.name, 'remove')}
                  className="relative overflow-hidden inline-flex items-center gap-1 p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-500/20 disabled:opacity-75 disabled:cursor-wait text-slate-400 hover:text-rose-300 cursor-pointer"
                  title="Xóa container"
                >
                  {isAction('remove') && (
                    <span
                      className="absolute inset-y-0 left-0 bg-rose-400/25 transition-all duration-150"
                      style={{ width: `${busy!.progress}%` }}
                    />
                  )}
                  <Trash2 className={`w-3.5 h-3.5 relative z-10 ${isAction('remove') ? 'animate-pulse text-rose-300' : ''}`} />
                  {isAction('remove') && (
                    <span className="relative z-10 font-mono text-[10px] text-rose-300">{busy!.progress}%</span>
                  )}
                </button>
              </div>
            </div>
          );
        };

        return (
          <div className="space-y-3">
            {blocks.map((block) => {
              if (block.type === 'single') {
                return renderContainerCard(block.container, false, false);
              }
              const stackBusy = busyActions[`stack:${block.project}`];
              const isStackBusy = Boolean(stackBusy);
              return (
                <div
                  key={`compose-group:${block.project}`}
                  className="rounded-2xl bg-indigo-950/15 border border-indigo-500/20 p-2.5"
                >
                  {/* Mobile / tablet compact header */}
                  <div className="flex lg:hidden items-center justify-between gap-2 pb-2 mb-2 border-b border-indigo-500/20 px-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-indigo-400 font-bold text-sm">{'{ }'}</span>
                      <span className="text-xs font-mono font-semibold text-indigo-200 truncate">
                        {block.project}
                      </span>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono shrink-0">
                        {block.items.length} services
                      </span>
                    </div>
                    {block.anchor && (
                      <button
                        disabled={isStackBusy}
                        onClick={() => doAction(block.anchor!.id, block.project, 'rebuild-stack')}
                        className="relative overflow-hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 disabled:opacity-75 disabled:cursor-wait text-indigo-200 text-xs font-semibold shrink-0 cursor-pointer"
                        title={`Rebuild toàn bộ cụm Compose "${block.project}" (${block.anchor.composeWorkdir})`}
                      >
                        {isStackBusy && (
                          <span
                            className="absolute inset-y-0 left-0 bg-indigo-400/30 transition-all duration-150"
                            style={{ width: `${stackBusy!.progress}%` }}
                          />
                        )}
                        <Hammer className={`w-3.5 h-3.5 relative z-10 ${isStackBusy ? 'animate-bounce' : ''}`} />
                        <span className="relative z-10">
                          {isStackBusy ? `Rebuild ${stackBusy!.progress}%` : 'Rebuild cụm'}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Desktop curly-brace grouped layout */}
                  <div className="flex items-stretch">
                    {/* Left opening brace { with Rebuild icon overlaid on its middle tip */}
                    <div className="hidden lg:flex items-stretch shrink-0 mr-1.5 relative">
                      <svg
                        viewBox="0 0 22 100"
                        preserveAspectRatio="none"
                        className="w-5 h-full text-indigo-400/70"
                        aria-hidden="true"
                      >
                        <path
                          d="M 20 2 C 10 2, 10 10, 10 20 L 10 42 C 10 47, 6 50, 2 50 C 6 50, 10 53, 10 58 L 10 80 C 10 90, 10 98, 20 98"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                      {block.anchor && (
                        <button
                          disabled={isStackBusy}
                          onClick={() => doAction(block.anchor!.id, block.project, 'rebuild-stack')}
                          className="group absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1 z-20 overflow-hidden inline-flex items-center justify-center h-8 px-2 rounded-xl bg-slate-950/95 hover:bg-indigo-600/90 border border-indigo-400/60 hover:border-indigo-300 disabled:opacity-80 disabled:cursor-wait text-indigo-300 hover:text-white text-xs font-semibold shadow-lg shadow-black/70 transition-all duration-200 cursor-pointer"
                          title={`Rebuild cả cụm "${block.project}" (${block.items.length} services)`}
                        >
                          {isStackBusy && (
                            <span
                              className="absolute inset-y-0 left-0 bg-indigo-400/35 transition-all duration-150"
                              style={{ width: `${stackBusy!.progress}%` }}
                            />
                          )}
                          <Hammer className={`w-3.5 h-3.5 shrink-0 relative z-10 ${isStackBusy ? 'animate-bounce' : ''}`} />
                          <span
                            className={`relative z-10 whitespace-nowrap overflow-hidden transition-all duration-200 ${
                              isStackBusy
                                ? 'max-w-[90px] opacity-100 ml-1.5'
                                : 'max-w-0 opacity-0 group-hover:max-w-[110px] group-hover:opacity-100 group-hover:ml-1.5'
                            }`}
                          >
                            {isStackBusy ? `${stackBusy!.progress}%` : `Rebuild cụm`}
                          </span>
                        </button>
                      )}
                    </div>

                    {/* Stacked containers belonging to the same Compose project */}
                    <div className="flex-1 min-w-0 space-y-2">
                      {block.items.map((c) => renderContainerCard(c, true, isStackBusy))}
                    </div>

                    {/* Right closing brace } */}
                    <div className="hidden lg:flex items-stretch shrink-0 ml-1.5" aria-hidden="true">
                      <svg
                        viewBox="0 0 20 100"
                        preserveAspectRatio="none"
                        className="w-5 h-full text-indigo-400/60"
                      >
                        <path
                          d="M 2 2 C 11 2, 11 10, 11 20 L 11 42 C 11 47, 15 50, 18 50 C 15 50, 11 53, 11 58 L 11 80 C 11 90, 11 98, 2 98"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Images Tab */}
      {status?.available && subTab === 'images' && (
        <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex justify-between items-center">
            <span className="text-xs text-slate-400">Tổng số {images.length} Docker Images</span>
            <button
              onClick={pruneImages}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Dọn dẹp Images thừa (Prune)</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2">Repository : Tag</th>
                  <th className="py-2">Image ID</th>
                  <th className="py-2 text-right">Kích thước</th>
                  <th className="py-2 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {images.map((img) => (
                  <tr key={img.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 font-mono text-slate-100">{img.repoTags.join(', ')}</td>
                    <td className="py-2.5 font-mono text-slate-400">{img.shortId}</td>
                    <td className="py-2.5 font-mono text-right text-cyan-400">{formatBytes(img.size)}</td>
                    <td className="py-2.5 text-right">
                      <button
                        onClick={() => deleteImage(img.id)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 cursor-pointer"
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Volumes Tab */}
      {status?.available && subTab === 'volumes' && (
        <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2">Tên Volume</th>
                <th className="py-2">Driver</th>
                <th className="py-2">Mountpoint</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {volumes.map((v) => (
                <tr key={v.name}>
                  <td className="py-2.5 font-mono font-semibold text-slate-200">{v.name}</td>
                  <td className="py-2.5 text-slate-400">{v.driver}</td>
                  <td className="py-2.5 font-mono text-slate-400 truncate max-w-md">{v.mountpoint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Networks Tab */}
      {status?.available && subTab === 'networks' && (
        <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2">Network</th>
                <th className="py-2">ID</th>
                <th className="py-2">Driver</th>
                <th className="py-2">Subnet</th>
                <th className="py-2 text-right">Containers kết nối</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {networks.map((n) => (
                <tr key={n.id}>
                  <td className="py-2.5 font-mono font-semibold text-slate-200">{n.name}</td>
                  <td className="py-2.5 font-mono text-slate-400">{n.id}</td>
                  <td className="py-2.5 text-slate-300">{n.driver}</td>
                  <td className="py-2.5 font-mono text-cyan-400">{n.subnet || '--'}</td>
                  <td className="py-2.5 font-mono text-right text-emerald-400">{n.containers}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Logs / Inspect Modal */}
      {drawerOpen && (
        <div
          onClick={closeDrawer}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-5xl h-[85vh] flex flex-col shadow-2xl overflow-hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-sm font-bold text-white font-mono truncate">{drawerTitle}</h3>
                {drawerMode === 'logs' && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      logPaused
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                        : logLive
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        logPaused ? 'bg-amber-400' : logLive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                      }`}
                    />
                    {logPaused ? 'TẠM DỪNG' : logLive ? 'REALTIME' : 'ĐÃ ĐÓNG'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {drawerMode === 'logs' && (
                  <>
                    <div className="relative">
                      <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={logFilter}
                        onChange={(e) => setLogFilter(e.target.value)}
                        placeholder="Lọc dòng log..."
                        className="pl-7 pr-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 w-36 sm:w-44 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <button
                      onClick={() => setLogPaused((p) => !p)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 cursor-pointer transition ${
                        logPaused
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                      }`}
                    >
                      {logPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                      <span>{logPaused ? 'Tiếp tục' : 'Tạm dừng'}</span>
                    </button>
                    <button
                      onClick={() => setDrawerContent('')}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                    >
                      Xóa
                    </button>
                  </>
                )}
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(drawerContent);
                    toast.success('Đã copy nội dung vào Clipboard');
                  }}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Copy toàn bộ"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={closeDrawer}
                  className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="relative flex-1 min-h-0 flex flex-col bg-slate-950/95">
              <pre
                ref={logBoxRef}
                onScroll={(e) => {
                  if (drawerMode !== 'logs') return;
                  const el = e.currentTarget;
                  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
                  if (atBottom !== logAutoScroll) {
                    setLogAutoScroll(atBottom);
                  }
                }}
                className="p-4 text-xs font-mono text-slate-200 overflow-auto flex-1 whitespace-pre-wrap leading-relaxed flex flex-col"
              >
                <div className={drawerMode === 'logs' ? 'mt-auto' : ''}>
                  {(() => {
                    if (!drawerContent) {
                      return drawerMode === 'logs'
                        ? '(Đang chờ dòng log mới từ container...)'
                        : '(Không có dữ liệu)';
                    }
                    if (drawerMode === 'logs' && logFilter.trim()) {
                      const q = logFilter.trim().toLowerCase();
                      const filtered = drawerContent
                        .split('\n')
                        .filter((line) => line.toLowerCase().includes(q))
                        .join('\n');
                      return filtered || `(Không có dòng log nào khớp "${logFilter}")`;
                    }
                    return drawerContent;
                  })()}
                </div>
              </pre>

              {drawerMode === 'logs' && !logAutoScroll && (
                <button
                  onClick={() => {
                    setLogAutoScroll(true);
                    if (logBoxRef.current) {
                      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
                    }
                  }}
                  className="absolute bottom-4 right-5 px-3 py-1.5 rounded-full bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs shadow-xl flex items-center gap-1.5 cursor-pointer transition"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  <span>Cuộn xuống mới nhất</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
