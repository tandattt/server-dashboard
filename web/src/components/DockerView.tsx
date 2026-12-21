import React, { useState, useEffect } from 'react';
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
} from 'lucide-react';
import {
  ContainerSummary,
  DockerAccessStatus,
  ImageSummary,
  VolumeSummary,
  NetworkSummary,
} from '../types';
import { apiFetch, formatBytes } from '../api';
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

  const [drawerTitle, setDrawerTitle] = useState('');
  const [drawerContent, setDrawerContent] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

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
    }
    try {
      await apiFetch('/api/docker/container/action', {
        method: 'POST',
        body: JSON.stringify({ id, action }),
      });
      toast.success(`Đã thực thi ${action.toUpperCase()}`, `Container: ${name}`);
      await loadContainers();
    } catch (e: any) {
      toast.error(`Không thể ${action} container "${name}"`, e.message);
    }
  };

  const showLogs = async (c: ContainerSummary) => {
    try {
      const res = await apiFetch<{ logs: string }>(`/api/docker/container/logs?id=${c.id}&tail=300`);
      setDrawerTitle(`Container Logs — ${c.name} (${c.shortId})`);
      setDrawerContent(res.logs || '(Container chưa có log)');
      setDrawerOpen(true);
    } catch (e: any) {
      toast.error(`Không thể đọc log của "${c.name}"`, e.message);
    }
  };

  const showInspect = async (c: ContainerSummary) => {
    try {
      const res = await apiFetch<{ inspect: any }>(`/api/docker/container/inspect?id=${c.id}`);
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
      {status?.available && subTab === 'containers' && (
        <div className="space-y-3">
          {containers.map((c) => {
            const running = c.state === 'running';
            return (
              <div
                key={c.id}
                className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4"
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
                      onClick={() => doAction(c.id, c.name, 'start')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-medium cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Start</span>
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => doAction(c.id, c.name, 'restart')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-medium cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Restart</span>
                      </button>
                      <button
                        onClick={() => doAction(c.id, c.name, 'stop')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-medium cursor-pointer"
                      >
                        <Square className="w-3.5 h-3.5" />
                        <span>Stop</span>
                      </button>
                      <button
                        onClick={() => doAction(c.id, c.name, c.state === 'paused' ? 'unpause' : 'pause')}
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                        title="Pause / Unpause"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    </>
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
                    onClick={() => doAction(c.id, c.name, 'remove')}
                    className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                    title="Xóa container"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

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
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-5xl max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white font-mono">{drawerTitle}</h3>
              <button
                onClick={() => setDrawerOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="p-5 text-xs font-mono text-slate-200 overflow-auto flex-1 whitespace-pre-wrap bg-slate-950/90">
              {drawerContent}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
