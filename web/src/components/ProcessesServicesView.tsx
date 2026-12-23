import React, { useState, useEffect } from 'react';
import {
  Activity,
  Cog,
  Search,
  RefreshCw,
  Skull,
  StopCircle,
  Play,
  RotateCw,
  ScrollText,
  Star,
  Plus,
  X,
} from 'lucide-react';
import { ProcessInfo, ServiceUnit } from '../types';
import { apiFetch, formatBytes, formatUptime } from '../api';
import { useFeedback } from './Feedback';

interface ProcessesProps {
  focusRequest?: { sort: 'cpu' | 'mem'; pids: number[]; seq: number } | null;
}

export const ProcessesServicesView: React.FC<ProcessesProps> = ({ focusRequest }) => {
  const { toast, confirmDialog } = useFeedback();
  const [subTab, setSubTab] = useState<'processes' | 'services'>('processes');

  // Processes state
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [procSearch, setProcSearch] = useState('');
  const [procSort, setProcSort] = useState<'cpu' | 'mem' | 'pid' | 'uptime'>('cpu');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [highlightMode, setHighlightMode] = useState<'cpu' | 'mem' | null>(null);
  const [highlightPids, setHighlightPids] = useState<number[]>([]);
  const procFrameRef = React.useRef<HTMLDivElement | null>(null);

  // Services state
  const [services, setServices] = useState<ServiceUnit[]>([]);
  const [svcScope, setSvcScope] = useState<'system' | 'user'>('system');
  const [svcSearch, setSvcSearch] = useState('');
  const [onlyFeatured, setOnlyFeatured] = useState(false);
  const [isRoot, setIsRoot] = useState(false);

  // Add User Service modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newExec, setNewExec] = useState('');
  const [newWorkDir, setNewWorkDir] = useState('');
  const [newEnv, setNewEnv] = useState('');
  const [newEnableNow, setNewEnableNow] = useState(true);
  const [creating, setCreating] = useState(false);

  const [loading, setLoading] = useState(false);
  const [logTitle, setLogTitle] = useState('');
  const [logContent, setLogContent] = useState('');
  const [logOpen, setLogOpen] = useState(false);

  const loadProcesses = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ processes: ProcessInfo[] }>(
        `/api/processes?search=${encodeURIComponent(procSearch)}&sort=${procSort}&limit=150`
      );
      setProcesses(res.processes || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const loadServices = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ services: ServiceUnit[]; isRoot: boolean }>(
        `/api/services?scope=${svcScope}&search=${encodeURIComponent(svcSearch)}&featured=${onlyFeatured}`
      );
      setServices(res.services || []);
      setIsRoot(res.isRoot);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!focusRequest) return;
    setSubTab('processes');
    setProcSort(focusRequest.sort);
    setProcSearch('');
    setHighlightMode(focusRequest.sort);
    setHighlightPids(focusRequest.pids || []);

    const timer = window.setTimeout(() => {
      setHighlightMode(null);
      setHighlightPids([]);
    }, 6000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [focusRequest?.seq]);

  useEffect(() => {
    if (highlightPids.length === 0 || subTab !== 'processes') return;
    const firstPid = highlightPids[0];
    const row = procFrameRef.current?.querySelector(`tr[data-pid="${firstPid}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightPids, processes, subTab]);

  useEffect(() => {
    if (subTab === 'processes') {
      loadProcesses();
      if (!autoRefresh) return;
      const t = setInterval(loadProcesses, 3000);
      return () => clearInterval(t);
    } else {
      loadServices();
    }
  }, [subTab, procSearch, procSort, autoRefresh, svcScope, svcSearch, onlyFeatured]);

  const sendSignal = async (p: ProcessInfo, signal: string) => {
    const isKill = signal === 'SIGKILL';
    const ok = await confirmDialog({
      title: isKill ? 'Buộc dừng tiến trình ngay lập tức' : 'Dừng tiến trình an toàn',
      target: `${p.name} (PID ${p.pid})`,
      message: isKill
        ? 'Tín hiệu SIGKILL sẽ buộc tiến trình kết thúc tức thì mà không kịp giải phóng hay lưu dữ liệu tạm.'
        : `Hệ thống sẽ gửi tín hiệu ${signal} tới tiến trình "${p.name}".`,
      confirmText: `Gửi ${signal}`,
      variant: isKill ? 'danger' : 'warning',
    });
    if (!ok) return;
    try {
      await apiFetch('/api/processes/signal', {
        method: 'POST',
        body: JSON.stringify({ pid: p.pid, signal }),
      });
      toast.success(`Đã gửi ${signal}`, `${p.name} (PID ${p.pid})`);
      loadProcesses();
    } catch (e: any) {
      toast.error(`Không thể gửi ${signal} tới PID ${p.pid}`, e.message);
    }
  };

  const controlService = async (unit: string, action: string) => {
    const scopeFlag = svcScope === 'user' ? ' --user' : '';
    const ok = await confirmDialog({
      title: svcScope === 'user' ? 'Điều khiển Dịch vụ User (systemd --user)' : 'Điều khiển Dịch vụ Systemd',
      target: unit,
      message: `Hệ thống sẽ thực thi lệnh "systemctl${scopeFlag} ${action} ${unit}".`,
      confirmText: `${action.toUpperCase()} Service`,
      variant: action === 'stop' ? 'danger' : 'warning',
    });
    if (!ok) return;
    try {
      await apiFetch('/api/services/action', {
        method: 'POST',
        body: JSON.stringify({ unit, action, scope: svcScope }),
      });
      toast.success(`Đã ${action} dịch vụ thành công`, unit);
      loadServices();
    } catch (e: any) {
      toast.error(`Không thể ${action} ${unit}`, e.message);
    }
  };

  const openServiceLogs = async (unit: string) => {
    try {
      const res = await apiFetch<{ logs: string }>(
        `/api/services/logs?scope=${svcScope}&unit=${encodeURIComponent(unit)}&lines=200`
      );
      setLogTitle(`journalctl${svcScope === 'user' ? ' --user' : ''} -u ${unit}`);
      setLogContent(res.logs || '(Không có nhật ký hoặc cần quyền adm/root)');
      setLogOpen(true);
    } catch (e: any) {
      toast.error(`Không thể đọc nhật ký của ${unit}`, e.message);
    }
  };

  const handleCreateUserService = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await apiFetch<{ ok: boolean; unit: string }>('/api/services/user/create', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          description: newDesc,
          execStart: newExec,
          workingDir: newWorkDir,
          environment: newEnv,
          enableNow: newEnableNow,
        }),
      });
      toast.success('Đã tạo dịch vụ User thành công', res.unit);
      setAddOpen(false);
      setNewName('');
      setNewDesc('');
      setNewExec('');
      setNewWorkDir('');
      setNewEnv('');
      setNewEnableNow(true);
      loadServices();
    } catch (err: any) {
      toast.error('Không thể tạo dịch vụ', err.message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Mode Switcher */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
          <button
            onClick={() => setSubTab('processes')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition ${
              subTab === 'processes' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Quản lý Tiến trình (Live Processes)</span>
          </button>
          <button
            onClick={() => setSubTab('services')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition ${
              subTab === 'services' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Cog className="w-3.5 h-3.5" />
            <span>Dịch vụ Hệ thống (Systemd Services)</span>
          </button>
        </div>

        <button
          onClick={() => (subTab === 'processes' ? loadProcesses() : loadServices())}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Làm mới</span>
        </button>
      </div>

      {subTab === 'processes' ? (
        <div
          ref={procFrameRef}
          className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={procSearch}
                onChange={(e) => setProcSearch(e.target.value)}
                placeholder="Lọc theo tên, lệnh, user hoặc PID..."
                className="pl-9 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-cyan-500 w-72"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-0.5">
                {[
                  { id: 'cpu', label: 'Sắp xếp: CPU%' },
                  { id: 'mem', label: 'RAM' },
                  { id: 'pid', label: 'PID' },
                  { id: 'uptime', label: 'Uptime' },
                ].map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setProcSort(s.id as any)}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                      procSort === s.id ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>Auto 3s</span>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2.5">PID</th>
                  <th className="py-2.5">User</th>
                  <th className="py-2.5">Tên tiến trình</th>
                  <th className="py-2.5 text-right">CPU %</th>
                  <th className="py-2.5 text-right">RAM (RSS)</th>
                  <th className="py-2.5 text-right">Threads</th>
                  <th className="py-2.5 text-right">Uptime</th>
                  <th className="py-2.5 pl-4">Lệnh khởi chạy</th>
                  <th className="py-2.5 text-right">Điều khiển</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {processes.map((p) => {
                  const isFocused = highlightPids.includes(p.pid);
                  return (
                  <tr
                    key={p.pid}
                    data-pid={p.pid}
                    className={`transition-colors duration-300 ${
                      isFocused
                        ? highlightMode === 'mem'
                          ? 'bg-emerald-500/20 ring-2 ring-inset ring-emerald-400/85'
                          : 'bg-cyan-500/20 ring-2 ring-inset ring-cyan-400/85'
                        : 'hover:bg-slate-800/30'
                    }`}
                  >
                    <td className="py-2 font-mono text-slate-400">{p.pid}</td>
                    <td className="py-2 text-slate-300">{p.user}</td>
                    <td className="py-2 font-semibold text-white">{p.name}</td>
                    <td className="py-2 font-mono text-right font-bold text-cyan-400">
                      {p.cpuPercent.toFixed(1)}%
                    </td>
                    <td className="py-2 font-mono text-right text-emerald-400">
                      {formatBytes(p.rssBytes)}{' '}
                      <span className="text-slate-500">({p.memPercent.toFixed(1)}%)</span>
                    </td>
                    <td className="py-2 font-mono text-right text-slate-400">{p.threads}</td>
                    <td className="py-2 font-mono text-right text-slate-400">
                      {formatUptime(p.uptimeSec)}
                    </td>
                    <td
                      className="py-2 pl-4 font-mono text-slate-400 max-w-xs truncate"
                      title={p.command}
                    >
                      {p.command}
                    </td>
                    <td className="py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => sendSignal(p, 'SIGTERM')}
                          className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 cursor-pointer"
                          title="Dừng êm (SIGTERM)"
                        >
                          TERM
                        </button>
                        <button
                          onClick={() => sendSignal(p, 'SIGKILL')}
                          className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                          title="Buộc dừng ngay (SIGKILL)"
                        >
                          <Skull className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3">
          {svcScope === 'system' && !isRoot && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
              Xem trạng thái & đọc Journalctl Logs hoạt động bình thường. Để bấm <b>Start / Stop / Restart</b> dịch vụ Systemd, hãy chạy Dashboard qua <code>server-dashboard.service</code> (quyền root).
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-xs">
                <button
                  onClick={() => setSvcScope('system')}
                  className={`px-3 py-1 rounded-lg cursor-pointer font-medium ${
                    svcScope === 'system' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  System Services
                </button>
                <button
                  onClick={() => setSvcScope('user')}
                  className={`px-3 py-1 rounded-lg cursor-pointer font-medium ${
                    svcScope === 'user' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  User Services (--user)
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={svcSearch}
                  onChange={(e) => setSvcSearch(e.target.value)}
                  placeholder={svcScope === 'user' ? 'Tìm dsh-web...' : 'Tìm cloudflared, nginx, docker, ssh, tailscaled...'}
                  className="pl-9 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-cyan-500 w-72"
                />
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyFeatured}
                  onChange={(e) => setOnlyFeatured(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Chỉ hiện dịch vụ cốt lõi</span>
              </label>

              {svcScope === 'user' && (
                <button
                  onClick={() => setAddOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-xs font-semibold text-cyan-200 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Thêm dịch vụ</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2.5">Systemd Unit</th>
                  <th className="py-2.5">Trạng thái</th>
                  <th className="py-2.5">Mô tả</th>
                  <th className="py-2.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {services.map((s) => {
                  const active = s.active === 'active';
                  return (
                    <tr key={s.unit} className="hover:bg-slate-800/30">
                      <td className="py-2.5 font-mono font-semibold text-slate-100 flex items-center gap-1.5">
                        {s.featured && <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400 shrink-0" />}
                        <span>{s.unit}</span>
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full font-mono ${
                            active
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : s.active === 'failed'
                              ? 'bg-rose-500/15 text-rose-400'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {s.active} ({s.sub})
                        </span>
                      </td>
                      <td className="py-2.5 text-slate-400 max-w-md truncate">{s.description}</td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {!active ? (
                            <button
                              onClick={() => controlService(s.unit, 'start')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>Start</span>
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => controlService(s.unit, 'restart')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 cursor-pointer"
                              >
                                <RotateCw className="w-3 h-3" />
                                <span>Restart</span>
                              </button>
                              <button
                                onClick={() => controlService(s.unit, 'stop')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                              >
                                <StopCircle className="w-3 h-3" />
                                <span>Stop</span>
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => openServiceLogs(s.unit)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            <ScrollText className="w-3 h-3 text-cyan-400" />
                            <span>Logs</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {addOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateUserService}
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white">Thêm Dịch vụ User (systemd --user)</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1">Tên dịch vụ (.service tự thêm nếu thiếu) *</label>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="vd: dsh-web"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Mô tả</label>
                <input
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="vd: DeepSeek Harness Web UI"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Lệnh chạy (ExecStart) *</label>
                <input
                  required
                  value={newExec}
                  onChange={(e) => setNewExec(e.target.value)}
                  placeholder="/home/tdat/.nvm/versions/node/v24.16.0/bin/npx -y @deepseek-ai/dsh@0.3.0-rc.4 web --no-open"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Thư mục làm việc (WorkingDirectory)</label>
                <input
                  value={newWorkDir}
                  onChange={(e) => setNewWorkDir(e.target.value)}
                  placeholder="/home/tdat"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Biến môi trường (mỗi dòng KEY=VALUE)</label>
                <textarea
                  rows={2}
                  value={newEnv}
                  onChange={(e) => setNewEnv(e.target.value)}
                  placeholder="PATH=/home/tdat/.nvm/versions/node/v24.16.0/bin:/usr/local/bin:/usr/bin:/bin"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={newEnableNow}
                  onChange={(e) => setNewEnableNow(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>Tự động bật và chạy ngay (enable --now)</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-3.5 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {creating ? 'Đang tạo...' : 'Tạo dịch vụ'}
              </button>
            </div>
          </form>
        </div>
      )}

      {logOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white font-mono">{logTitle}</h3>
              <button
                onClick={() => setLogOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="p-5 text-xs font-mono text-slate-200 overflow-auto flex-1 whitespace-pre-wrap bg-slate-950/90">
              {logContent}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
