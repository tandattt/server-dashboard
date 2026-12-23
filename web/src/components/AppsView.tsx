import React, { useState, useEffect } from 'react';
import {
  Layers,
  Play,
  Square,
  RotateCw,
  FileCode,
  Terminal,
  FolderOpen,
  Globe,
  RefreshCw,
  Search,
  Eye,
  EyeOff,
  ExternalLink,
  Database,
  Code2,
  ScrollText,
  X,
} from 'lucide-react';
import { AppProject, DockerAccessStatus } from '../types';
import { apiFetch, formatBytes } from '../api';
import { useFeedback } from './Feedback';

interface Props {
  onOpenTerminalAt: (dir: string) => void;
  onBrowseFolder: (dir: string) => void;
}

export const AppsView: React.FC<Props> = ({ onOpenTerminalAt, onBrowseFolder }) => {
  const { toast, confirmDialog } = useFeedback();
  const [apps, setApps] = useState<AppProject[]>([]);
  const [dockerStatus, setDockerStatus] = useState<DockerAccessStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'running' | 'stopped' | 'infrastructure'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modal state for logs / config file viewer
  const [modalTitle, setModalTitle] = useState('');
  const [modalContent, setModalContent] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalFileCtx, setModalFileCtx] = useState<{ id: string; file: string; masked: boolean } | null>(null);

  const loadApps = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ apps: AppProject[]; dockerStatus: DockerAccessStatus }>('/api/apps');
      setApps(res.apps || []);
      setDockerStatus(res.dockerStatus);
    } catch (e: any) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadApps();
  }, []);

  const runCompose = async (app: AppProject, action: string) => {
    if (action === 'stop') {
      const ok = await confirmDialog({
        title: 'Dừng ứng dụng Docker Compose',
        target: app.name,
        message: `Toàn bộ container của dự án "${app.name}" sẽ tạm dừng hoạt động.`,
        confirmText: 'Dừng ứng dụng',
        variant: 'warning',
      });
      if (!ok) return;
    }
    setBusyId(`${app.id}:${action}`);
    try {
      const res = await apiFetch<{ output: string }>('/api/apps/action', {
        method: 'POST',
        body: JSON.stringify({
          id: app.id,
          composeFile: app.primaryCompose || '',
          action,
        }),
      });
      setModalFileCtx(null);
      setModalTitle(`Docker Compose [${action.toUpperCase()}] — ${app.name}`);
      setModalContent(res.output || '(Hoàn tất không có log đầu ra)');
      setModalOpen(true);
      if (action !== 'logs' && action !== 'ps') {
        toast.success(`Compose ${action.toUpperCase()} hoàn tất`, app.name);
        await loadApps();
      }
    } catch (e: any) {
      toast.error(`Lỗi Compose ${action.toUpperCase()} (${app.name})`, e.message);
      setModalFileCtx(null);
      setModalTitle(`Lỗi Docker Compose [${action.toUpperCase()}] — ${app.name}`);
      setModalContent(`${e.message}\n\n${e.output || ''}`);
      setModalOpen(true);
    } finally {
      setBusyId(null);
    }
  };

  const openConfigFile = async (app: AppProject, file: string, mask = true) => {
    try {
      const res = await apiFetch<{ content: string; masked: boolean }>(
        `/api/apps/file?id=${encodeURIComponent(app.id)}&file=${encodeURIComponent(file)}&mask=${mask}`
      );
      setModalFileCtx({ id: app.id, file, masked: mask });
      setModalTitle(`${app.name} — ${file}`);
      setModalContent(res.content);
      setModalOpen(true);
    } catch (e: any) {
      toast.error(`Không thể đọc tệp ${file}`, e.message);
    }
  };

  const filtered = apps.filter((a) => {
    if (filter === 'running' && a.status !== 'running' && a.status !== 'partial') return false;
    if (filter === 'stopped' && a.status !== 'stopped') return false;
    if (filter === 'infrastructure' && a.category !== 'infrastructure') return false;

    if (search.trim()) {
      const q = search.toLowerCase();
      const matchName = a.name.toLowerCase().includes(q) || a.path.toLowerCase().includes(q);
      const matchTech = a.techStack?.some((t) => t.toLowerCase().includes(q));
      const matchDom = a.publicDomains?.some((d) => d.toLowerCase().includes(q));
      const matchPort = a.ports?.some((p) => String(p.port).includes(q));
      return matchName || matchTech || matchDom || matchPort;
    }
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/75 border border-slate-800 rounded-2xl p-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Layers className="w-5 h-5 text-cyan-400" />
            <span>Hệ sinh thái Ứng dụng & Docker Compose Stacks ({apps.length})</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Tự động quét từ <code className="text-slate-300">/home/tdat/src</code> &{' '}
            <code className="text-slate-300">/home/tdat/container</code>, đối chiếu Port thực tế và Cloudflare Tunnel
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm app, port, domain, .NET, Next.js..."
              className="pl-9 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-cyan-500 w-64"
            />
          </div>

          <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-xs">
            {[
              { id: 'all', label: 'Tất cả' },
              { id: 'running', label: 'Đang chạy' },
              { id: 'stopped', label: 'Đã dừng' },
              { id: 'infrastructure', label: 'Databases' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setFilter(tab.id as any)}
                className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition ${
                  filter === tab.id ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            onClick={loadApps}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>
      </div>

      {dockerStatus && dockerStatus.permissionErr && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
          Lưu ý: Trạng thái Port, Cloudflare Domain và cấu hình của tất cả ứng dụng vẫn hiển thị đầy đủ. Để bấm nút{' '}
          <b>Compose Up / Restart / Stop</b> ngay trên web, hãy cấp quyền Docker socket hoặc chạy dịch vụ systemd (xem mục Cài đặt).
        </div>
      )}

      {/* Project Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filtered.map((app) => {
          const isInfra = app.category === 'infrastructure';
          return (
            <div
              key={app.id}
              className="bg-slate-900/75 border border-slate-800/90 hover:border-slate-700 rounded-2xl p-5 flex flex-col justify-between gap-4 shadow-lg shadow-black/20 transition"
            >
              <div className="space-y-3">
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {isInfra ? (
                        <Database className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <Code2 className="w-4 h-4 text-cyan-400 shrink-0" />
                      )}
                      <h3 className="text-base font-bold text-white truncate">{app.name}</h3>
                      <span
                        className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold border ${
                          app.status === 'running'
                            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                            : app.status === 'partial'
                            ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                            : app.status === 'stopped'
                            ? 'bg-rose-500/10 text-rose-300 border-rose-500/20'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {app.status === 'running'
                          ? '● ĐANG CHẠY'
                          : app.status === 'partial'
                          ? '◐ CHẠY MỘT PHẦN'
                          : app.status === 'stopped'
                          ? '○ ĐÃ DỪNG'
                          : 'SOURCE / JAR'}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-slate-400 mt-1 truncate">{app.path}</div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-xs font-mono font-semibold text-slate-200">{formatBytes(app.diskBytes)}</div>
                    <div className="text-[11px] text-slate-500">Dung lượng</div>
                  </div>
                </div>

                {/* Tech Stack Badges */}
                {app.techStack?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {app.techStack.map((tech) => (
                      <span
                        key={tech}
                        className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700/70 text-slate-300 font-medium"
                      >
                        {tech}
                      </span>
                    ))}
                    {app.composeServices?.length > 0 && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-cyan-950/60 border border-cyan-800/40 text-cyan-300">
                        Services: {app.composeServices.join(', ')}
                      </span>
                    )}
                  </div>
                )}

                {/* Live Ports & Public Cloudflare Domains */}
                {(app.ports?.length > 0 || app.publicDomains?.length > 0) && (
                  <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 space-y-2">
                    {app.ports?.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] text-slate-400 font-medium">Ports:</span>
                        {app.ports.map((p) => (
                          <a
                            key={p.port}
                            href={`http://${window.frameElement?.getAttribute('data-host') || window.location.hostname}:${p.port}`}
                            target="_blank"
                            rel="noreferrer"
                            className={`inline-flex items-center gap-1.5 text-xs font-mono px-2.5 py-1 rounded-lg border transition ${
                              p.online
                                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                                : 'bg-slate-900 border-slate-800 text-slate-500'
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${p.online ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                            <span>:{p.port}</span>
                            {p.online && <span className="text-[10px] text-slate-400">{p.latencyMs}ms</span>}
                            {p.httpStatus ? <span className="text-[10px] text-cyan-400">HTTP {p.httpStatus}</span> : null}
                          </a>
                        ))}
                      </div>
                    )}

                    {app.publicDomains?.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] text-slate-400 font-medium">Domains:</span>
                        {app.publicDomains.map((dom) => (
                          <a
                            key={dom}
                            href={`https://${dom}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30 text-indigo-300 transition"
                          >
                            <Globe className="w-3 h-3" />
                            <span>{dom}</span>
                            <ExternalLink className="w-3 h-3 opacity-70" />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Domain-specific Extras (e.g. Camera AI alerts, PicVault external storage) */}
                {app.extras && app.extras.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {app.extras.map((ex, i) => (
                      <div
                        key={i}
                        className="text-xs px-2.5 py-1 rounded-lg bg-purple-500/10 border border-purple-500/25 text-purple-200"
                      >
                        <span className="text-purple-400">{ex.label}:</span>{' '}
                        <span className="font-semibold">{ex.value}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick Inspectable Config Files */}
                {app.configFiles?.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 mr-1">Cấu hình:</span>
                    {app.configFiles.map((cf) => (
                      <button
                        key={cf}
                        onClick={() => openConfigFile(app, cf, true)}
                        className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300 cursor-pointer transition"
                      >
                        <FileCode className="w-3 h-3 text-cyan-400" />
                        <span>{cf}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Action Footer */}
              <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {app.primaryCompose && (
                    <>
                      <button
                        disabled={busyId !== null}
                        onClick={() => runCompose(app, 'up')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Up</span>
                      </button>
                      <button
                        disabled={busyId !== null}
                        onClick={() => runCompose(app, 'restart')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Restart</span>
                      </button>
                      <button
                        disabled={busyId !== null}
                        onClick={() => runCompose(app, 'stop')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Square className="w-3.5 h-3.5" />
                        <span>Stop</span>
                      </button>
                      <button
                        disabled={busyId !== null}
                        onClick={() => runCompose(app, 'logs')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <ScrollText className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Logs</span>
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => onBrowseFolder(app.path)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                    title="Duyệt tệp & xem ảnh/log trong thư mục này"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
                    <span>Files</span>
                  </button>
                  <button
                    onClick={() => onOpenTerminalAt(app.path)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-xs font-medium cursor-pointer"
                    title="Mở Web Terminal trực tiếp tại thư mục dự án này"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Terminal</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Config / Compose Output Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white font-mono">{modalTitle}</h3>
              <div className="flex items-center gap-2">
                {modalFileCtx &&
                  (modalFileCtx.file.startsWith('.env') ||
                    modalFileCtx.file.toLowerCase().includes('appsettings')) && (
                    <button
                      onClick={() => {
                        const targetApp = apps.find((a) => a.id === modalFileCtx.id);
                        if (targetApp) openConfigFile(targetApp, modalFileCtx.file, !modalFileCtx.masked);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      {modalFileCtx.masked ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      <span>{modalFileCtx.masked ? 'Hiện Secret' : 'Ẩn Secret'}</span>
                    </button>
                  )}
                <button
                  onClick={() => setModalOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <pre className="p-5 text-xs font-mono text-slate-200 overflow-auto flex-1 whitespace-pre-wrap leading-relaxed bg-slate-950/80">
              {modalContent}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
