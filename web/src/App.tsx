import React, { useState, useEffect, useCallback } from 'react';
import {
  LayoutDashboard,
  Layers,
  Box,
  Radio,
  Globe,
  Activity,
  FolderOpen,
  Terminal,
  Monitor,
  Shield,
  Users,
  LogOut,
  Wifi,
  WifiOff,
  Lock,
  Menu,
  X,
} from 'lucide-react';
import {
  Snapshot,
  HistoryPoint,
  DockerAccessStatus,
  ConnectionSummary,
  AppProject,
  AgentStatus,
  ProcessInfo,
} from './types';
import { apiFetch, wsUrl, formatRate, nodePath, machineId, screenPrefsKey } from './api';
import { CenterLink } from './components/CenterLink';
import { OverviewView } from './components/OverviewView';
import { AppsView } from './components/AppsView';
import { DockerView } from './components/DockerView';
import { PortsTunnelsView } from './components/PortsTunnelsView';
import { ProcessesServicesView } from './components/ProcessesServicesView';
import { StorageView } from './components/StorageView';
import { TerminalView } from './components/TerminalView';
import { ScreenStreamView } from './components/ScreenStreamView';
import { SettingsAuditView } from './components/SettingsAuditView';
import { UsersView } from './components/UsersView';
import { FloatingUploadTray, useUploadManager } from './components/UploadManager';

type TabKey =
  | 'overview'
  | 'apps'
  | 'docker'
  | 'ports'
  | 'tunnels'
  | 'processes'
  | 'storage'
  | 'terminal'
  | 'screen'
  | 'settings'
  | 'users';

const TAB_TO_PATH: Record<TabKey, string> = {
  overview: '/',
  apps: '/apps',
  docker: '/docker',
  ports: '/ports',
  tunnels: '/tunnels',
  processes: '/processes',
  storage: '/storage',
  terminal: '/terminal',
  screen: '/screen',
  settings: '/settings',
  users: '/users',
};

function getTabFromLocation(): TabKey {
  const seg = window.location.pathname.slice(nodePath.length).replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!seg || seg === 'overview') return 'overview';
  if (seg in TAB_TO_PATH) return seg as TabKey;
  return 'overview';
}

function NexusLogo({ size }: { size: number }) {
  return (
    <img
      src="/nexusops.svg"
      alt=""
      width={size}
      height={size}
      className="shrink-0 rounded-[15%] bg-white"
    />
  );
}

export function App() {
  const { activeSummary: uploadSummary } = useUploadManager();
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [authed, setAuthed] = useState<boolean>(false);
  const [isDefaultPass, setIsDefaultPass] = useState<boolean>(false);
  const [username, setUsername] = useState('admin');
  const [userRole, setUserRole] = useState<string>('admin');
  const [connectionError, setConnectionError] = useState('');
  const [userPerms, setUserPerms] = useState<string[]>([]);
  const hasPerm = useCallback(
    (perm: string) => userRole === 'admin' || userPerms.includes(perm),
    [userRole, userPerms]
  );
  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [lockoutSec, setLockoutSec] = useState(0);

  const initialTab = getTabFromLocation();
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<TabKey>>(() => new Set<TabKey>([initialTab]));
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [wsLive, setWsLive] = useState(false);

  const navigateTab = useCallback((tab: TabKey, replaceHistory = false) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    const targetPath = nodePath + TAB_TO_PATH[tab];
    if (window.location.pathname !== targetPath) {
      if (replaceHistory) {
        window.history.replaceState({ tab }, '', targetPath);
      } else {
        window.history.pushState({ tab }, '', targetPath);
      }
    }
  }, []);

  // Sync browser Back / Forward buttons with active sidebar menu
  useEffect(() => {
    const onPopState = () => {
      const nextTab = getTabFromLocation();
      setActiveTab(nextTab);
      setVisitedTabs((prev) => {
        if (prev.has(nextTab)) return prev;
        const next = new Set(prev);
        next.add(nextTab);
        return next;
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Pre-warm heavy data tabs (Apps, Docker, Ports & Tunnels) in background right after login
  // so even the very first click opens in 0ms with zero waiting!
  useEffect(() => {
    if (!authed) return;
    const t = window.setTimeout(() => {
      setVisitedTabs((prev) => {
        const next = new Set(prev);
        next.add('overview');
        next.add('apps');
        next.add('docker');
        next.add('ports');
        return next;
      });
    }, 300);
    return () => window.clearTimeout(t);
  }, [authed]);

  // Live overview state
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [dockerStatus, setDockerStatus] = useState<DockerAccessStatus | null>(null);
  const [portSummary, setPortSummary] = useState<ConnectionSummary | null>(null);
  const [apps, setApps] = useState<AppProject[]>([]);
  const [tunnelsTotal, setTunnelsTotal] = useState(0);
  const [tunnelsHealthy, setTunnelsHealthy] = useState(0);
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  const [topProcesses, setTopProcesses] = useState<ProcessInfo[]>([]);
  const [topMemProcesses, setTopMemProcesses] = useState<ProcessInfo[]>([]);
  const [processFocus, setProcessFocus] = useState<{ sort: 'cpu' | 'mem'; pids: number[]; seq: number } | null>(null);

  // Cross-tab context (jump directly to Terminal or File Browser at a specific project directory)
  const [terminalCwd, setTerminalCwd] = useState('/home/tdat/src');
  const [storagePath, setStoragePath] = useState('/home/tdat/src');
  const [screenEnabled, setScreenEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(screenPrefsKey);
      return raw ? !!JSON.parse(raw).enabled : false;
    } catch {
      return false;
    }
  });
  const [displayAvailable, setDisplayAvailable] = useState<boolean>(true);
  const [displayReason, setDisplayReason] = useState<string>('');

  // Verify HttpOnly session cookie on initial page load
  useEffect(() => {
    const readAccount = () => apiFetch<{
      username: string;
      role?: string;
      permissions?: string[];
      isDefaultPassword?: boolean;
      displayAvailable?: boolean;
      displayReason?: string;
    }>('/api/auth/me');
    readAccount()
      .catch((err) => {
        if (machineId && err.status === 401) return readAccount();
        throw err;
      })
      .then((r) => {
        setUsername(r.username);
        setUserRole(r.role || 'custom');
        setUserPerms(r.permissions || []);
        setIsDefaultPass(!!r.isDefaultPassword);
        if (typeof r.displayAvailable === 'boolean') {
          setDisplayAvailable(r.displayAvailable);
          setDisplayReason(r.displayReason || '');
        }
        setAuthed(true);
      })
      .catch((err) => {
        setConnectionError(err.message);
        setAuthed(false);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  useEffect(() => {
    const onUnauth = () => setAuthed(false);
    window.addEventListener('nexus-unauthorized', onUnauth);
    return () => window.removeEventListener('nexus-unauthorized', onUnauth);
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiFetch('/api/system/overview');
      setSnapshot(res.snapshot);
      if (res.history?.length) setHistory(res.history);
      setDockerStatus(res.dockerStatus);
      setPortSummary(res.portSummary);
      setApps(res.apps || []);
      setTunnelsTotal(res.tunnelsTotal || 0);
      setTunnelsHealthy(res.tunnelsHealthy || 0);
      setAgents(res.agents || []);
      setTopProcesses(res.topProcesses || []);
      setTopMemProcesses(res.topMemProcesses || []);
    } catch (e) {
      console.error(e);
    }
  }, []);

  // Connect live metrics WebSocket
  useEffect(() => {
    if (!authed) return;
    loadOverview();

    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(wsUrl('/api/ws/metrics'));
      ws.onopen = () => setWsLive(true);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'init') {
            setSnapshot(msg.snapshot);
            setHistory(msg.history || []);
          } else if (msg.type === 'tick' && msg.snapshot) {
            const s: Snapshot = msg.snapshot;
            setSnapshot(s);
            setHistory((prev) => {
              const next = [
                ...prev,
                {
                  ts: s.timestamp,
                  cpu: s.cpuPercent,
                  mem: s.memPercent,
                  swap: s.swapPercent,
                  temp: s.maxTempC,
                  netRx: s.totalNetRxSec,
                  netTx: s.totalNetTxSec,
                  diskRead: s.diskReadSec,
                  diskWrite: s.diskWriteSec,
                  load1: s.load1,
                },
              ];
              return next.length > 120 ? next.slice(next.length - 120) : next;
            });
          }
        } catch {}
      };
      ws.onclose = () => {
        setWsLive(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();
    const overviewRefresh = window.setInterval(loadOverview, 20000);

    return () => {
      disposed = true;
      window.clearInterval(overviewRefresh);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [authed, loadOverview]);

  useEffect(() => {
    if (lockoutSec <= 0) return;
    const t = window.setInterval(() => {
      setLockoutSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockoutSec]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn || lockoutSec > 0) return;
    setLoginErr('');
    setLoggingIn(true);
    try {
      const res = await apiFetch<{
        username: string;
        role?: string;
        permissions?: string[];
        isDefaultPassword?: boolean;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      setUsername(res.username);
      setUserRole(res.role || 'custom');
      setUserPerms(res.permissions || []);
      setIsDefaultPass(!!res.isDefaultPassword);
      setLoginPass('');
      setLockoutSec(0);
      setAuthed(true);
    } catch (err: any) {
      if (typeof err?.retryAfter === 'number' && err.retryAfter > 0) {
        setLockoutSec(err.retryAfter);
      }
      setLoginErr(err.message || 'Đăng nhập thất bại');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    setLoginPass('');
    setAuthed(false);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
      </div>
    );
  }

  if (machineId && !authed) {
    return <div className="grid min-h-screen place-content-center gap-4 p-6 text-center text-sm text-slate-300">
      <p>{connectionError || 'Phiên kết nối đã kết thúc.'}</p>
      <button className="cursor-pointer text-cyan-300" onClick={() => location.reload()}>Kết nối lại</button>
    </div>;
  }

  if (!authed) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-6">
          <div className="flex items-center gap-3">
            <NexusLogo size={44} />
            <div>
              <h1 className="text-xl font-bold text-white tracking-tight">NexusOps Control</h1>
              <p className="text-xs text-slate-400">Trung tâm Quan sát & Điều hành Server</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Tài khoản quản trị</label>
              <input
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                placeholder="Nhập tài khoản"
                autoComplete="username"
                disabled={lockoutSec > 0}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm text-white focus:outline-none focus:border-cyan-500 disabled:opacity-50"
                autoFocus
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Mật khẩu</label>
              <input
                type="password"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                placeholder="Nhập mật khẩu"
                autoComplete="current-password"
                disabled={lockoutSec > 0}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm text-white focus:outline-none focus:border-cyan-500 disabled:opacity-50"
              />
            </div>

            {loginErr && (
              <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-300">
                {loginErr}
                {lockoutSec > 0 && (
                  <div className="mt-1 font-mono text-amber-300">
                    Mở khóa sau: {Math.floor(lockoutSec / 60)}:{String(lockoutSec % 60).padStart(2, '0')}
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn || lockoutSec > 0}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <Lock className="w-4 h-4" />
              <span>
                {lockoutSec > 0
                  ? `Đang tạm khóa (${Math.floor(lockoutSec / 60)}:${String(lockoutSec % 60).padStart(2, '0')})`
                  : loggingIn
                    ? 'Đang xác thực...'
                    : 'Đăng nhập Hệ thống'}
              </span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  const allNavItems: {
    id: TabKey;
    label: string;
    icon: React.ReactNode;
    badge?: string | number;
    perm?: string;
    locked?: boolean;
    lockReason?: string;
  }[] = [
    { id: 'overview', label: 'Tổng quan Server', icon: <LayoutDashboard className="w-4 h-4" />, perm: 'overview.view' },
    { id: 'apps', label: 'Hệ sinh thái Ứng dụng', icon: <Layers className="w-4 h-4" />, badge: apps.length || undefined, perm: 'apps.view' },
    { id: 'docker', label: 'Docker Containers', icon: <Box className="w-4 h-4" />, badge: dockerStatus?.available ? dockerStatus.running : undefined, perm: 'docker.view' },
    { id: 'ports', label: 'Ports & Sockets', icon: <Radio className="w-4 h-4" />, badge: portSummary?.listeningTcp, perm: 'ports.view' },
    { id: 'tunnels', label: 'Cloudflare & Gateways', icon: <Globe className="w-4 h-4" />, badge: tunnelsTotal || undefined, perm: 'tunnels.view' },
    { id: 'processes', label: 'Tiến trình & Systemd', icon: <Activity className="w-4 h-4" />, perm: 'processes.view' },
    {
      id: 'storage',
      label: 'Dung lượng & Tệp / Ảnh',
      icon: <FolderOpen className="w-4 h-4" />,
      badge:
        uploadSummary.activeCount > 0
          ? `↑${uploadSummary.overallPercent}%`
          : uploadSummary.pausedCount > 0
            ? `⏸${uploadSummary.overallPercent}%`
            : undefined,
      perm: 'storage.view',
    },
    { id: 'terminal', label: 'Web Terminal (PTY)', icon: <Terminal className="w-4 h-4" />, perm: 'terminal.access' },
    {
      id: 'screen',
      label: 'Stream Màn Hình',
      icon: <Monitor className="w-4 h-4" />,
      badge: displayAvailable ? (screenEnabled ? 'ON' : 'OFF') : undefined,
      perm: 'screen.view',
      locked: !displayAvailable,
      lockReason: displayReason || 'Máy chủ hiện không phát hiện màn hình kết nối',
    },
    { id: 'settings', label: 'Bảo mật & Audit Log', icon: <Shield className="w-4 h-4" /> },
    { id: 'users', label: 'Quản lý Tài khoản', icon: <Users className="w-4 h-4" />, perm: 'users.manage' },
  ];

  const navItems = allNavItems.filter((item) => !item.perm || hasPerm(item.perm));

  const activeNavItem = navItems.find((n) => n.id === activeTab);

  return (
    <div className="h-screen overflow-hidden bg-slate-950 text-slate-100 flex flex-col md:flex-row">
      {/* Mobile Slim Top Header with Right Hamburger (☰) Button */}
      <header className="md:hidden shrink-0 h-12 px-3 bg-slate-900/95 border-b border-slate-800/90 flex items-center justify-between gap-2 z-30">
        <div className="flex items-center gap-2 min-w-0">
          <NexusLogo size={28} />
          <div className="min-w-0">
            <div className="text-xs font-bold text-white leading-tight truncate">
              {activeNavItem?.label || 'NexusOps'}
            </div>
            <div className="text-[10px] text-slate-400 font-mono truncate">
              {snapshot?.hostname || (machineId ? 'Đang kết nối…' : 'tdat-server')}
            </div>
          </div>
        </div>

        <button
          onClick={() => setMobileMenuOpen(true)}
          className="relative p-2 rounded-xl bg-slate-800/90 hover:bg-slate-800 text-slate-100 border border-slate-700 cursor-pointer shrink-0"
          aria-label="Mở menu điều hướng"
        >
          <Menu className="w-5 h-5" />
          {(uploadSummary.activeCount > 0 || screenEnabled) && (
            <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-cyan-400 ring-2 ring-slate-900" />
          )}
        </button>
      </header>

      {/* Mobile Slide-Over Menu Drawer */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="md:hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[84vw] h-full bg-slate-900 border-l border-slate-800 flex flex-col justify-between shadow-2xl"
          >
            <div className="flex flex-col min-h-0 flex-1">
              <div className="p-3.5 border-b border-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <NexusLogo size={32} />
                  <div>
                    <div className="text-sm font-bold text-white leading-tight">NexusOps</div>
                    <div className="text-[11px] text-slate-400 font-mono truncate max-w-[140px]">
                      {snapshot?.hostname || (machineId ? 'Đang kết nối…' : 'tdat-server')}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <nav className="p-2.5 space-y-1 flex-1 overflow-y-auto">
                {navItems.map((item) => {
                  const active = activeTab === item.id;
                  return (
                    <div key={item.id} className="relative group">
                      <button
                        type="button"
                        disabled={item.locked}
                        onClick={() => {
                          if (!item.locked) navigateTab(item.id);
                        }}
                        title={item.locked ? item.lockReason : undefined}
                        className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                          item.locked
                            ? 'opacity-45 cursor-not-allowed text-slate-400 border border-slate-800/60 bg-slate-900/40'
                            : active
                            ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 cursor-pointer'
                            : 'text-slate-300 hover:text-white hover:bg-slate-800/60 border border-transparent cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          {item.icon}
                          <span>{item.label}</span>
                        </div>
                        {item.locked ? (
                          <Lock className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                        ) : item.badge !== undefined ? (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300">
                            {item.badge}
                          </span>
                        ) : null}
                      </button>
                      {item.locked && item.lockReason && (
                        <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute left-1 right-1 bottom-full mb-1.5 z-50 px-2.5 py-2 rounded-xl bg-slate-950 border border-amber-500/40 shadow-2xl text-[11px] text-amber-200 leading-snug">
                          <div className="font-semibold text-amber-300 mb-0.5 flex items-center gap-1">
                            <Lock className="w-3 h-3 shrink-0" />
                            <span>Tính năng đang khóa</span>
                          </div>
                          <div>{item.lockReason}</div>
                          <div className="w-2.5 h-2.5 bg-slate-950 border-r border-b border-amber-500/40 rotate-45 absolute left-6 -bottom-1.5" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </nav>
            </div>

            <div className="p-3.5 border-t border-slate-800 space-y-3 shrink-0">
              {snapshot && (
                <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 grid grid-cols-3 gap-2 text-[11px] font-mono text-center">
                  <div>
                    <div className="text-slate-500 text-[10px]">CPU</div>
                    <div className="text-cyan-400 font-bold">{snapshot.cpuPercent}%</div>
                  </div>
                  <div>
                    <div className="text-slate-500 text-[10px]">RAM</div>
                    <div className="text-emerald-400 font-bold">{snapshot.memPercent}%</div>
                  </div>
                  <div>
                    <div className="text-slate-500 text-[10px]">Net</div>
                    <div className="text-sky-400 truncate">↓{formatRate(snapshot.totalNetRxSec)}</div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between text-xs px-1">
                <div className="flex items-center gap-1.5">
                  {wsLive ? (
                    <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span className="text-slate-300">{username}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {!machineId && userRole === 'admin' && <CenterLink />}
                  <button
                    onClick={() => {
                      setMobileMenuOpen(false);
                      handleLogout();
                    }}
                    className="flex items-center gap-1 text-rose-400 hover:text-rose-300 font-medium cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Thoát</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex md:w-64 md:h-full bg-slate-900/90 md:border-r border-slate-800/90 flex-col justify-between shrink-0 overflow-hidden">
        <div className="flex flex-col min-h-0 flex-1">
          <div className="p-4 border-b border-slate-800/90 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <NexusLogo size={36} />
              <div>
                <div className="text-sm font-bold text-white leading-tight">NexusOps</div>
                <div className="text-[11px] text-slate-400 font-mono truncate max-w-[140px]">
                  {snapshot?.hostname || (machineId ? 'Đang kết nối…' : 'tdat-server')}
                </div>
              </div>
            </div>
          </div>

          <nav className="p-2.5 space-y-1 flex md:flex-col overflow-x-auto md:overflow-y-auto flex-1 min-h-0">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <div key={item.id} className="relative group shrink-0 md:shrink">
                  <button
                    type="button"
                    disabled={item.locked}
                    onClick={() => {
                      if (!item.locked) navigateTab(item.id);
                    }}
                    title={item.locked ? item.lockReason : undefined}
                    className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                      item.locked
                        ? 'opacity-45 cursor-not-allowed text-slate-400 border border-slate-800/60 bg-slate-900/40'
                        : active
                        ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 cursor-pointer'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      {item.icon}
                      <span>{item.label}</span>
                    </div>
                    {item.locked ? (
                      <Lock className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                    ) : item.badge !== undefined ? (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                  {item.locked && item.lockReason && (
                    <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute left-1 right-1 bottom-full mb-1.5 z-50 px-2.5 py-2 rounded-xl bg-slate-950 border border-amber-500/40 shadow-2xl text-[11px] text-amber-200 leading-snug">
                      <div className="font-semibold text-amber-300 mb-0.5 flex items-center gap-1">
                        <Lock className="w-3 h-3 shrink-0" />
                        <span>Tính năng đang khóa</span>
                      </div>
                      <div>{item.lockReason}</div>
                      <div className="w-2.5 h-2.5 bg-slate-950 border-r border-b border-amber-500/40 rotate-45 absolute left-6 -bottom-1.5" />
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Bottom Live Telemetry Mini Card */}
        <div className="hidden md:block p-3.5 border-t border-slate-800/90 space-y-3">
          {snapshot && (
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 space-y-1.5 text-[11px] font-mono">
              <div className="flex justify-between">
                <span className="text-slate-400">CPU:</span>
                <span className="text-cyan-400 font-bold">{snapshot.cpuPercent}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">RAM:</span>
                <span className="text-emerald-400 font-bold">{snapshot.memPercent}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Net:</span>
                <span className="text-sky-400">
                  ↓{formatRate(snapshot.totalNetRxSec)}
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between text-xs px-1">
            <div className="flex items-center gap-1.5">
              {wsLive ? (
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span className="text-slate-400">{username}</span>
            </div>
            <div className="flex items-center gap-1.5">
              {!machineId && userRole === 'admin' && <CenterLink />}
              <button
                onClick={handleLogout}
                className="flex items-center gap-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                title="Đăng xuất"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Thoát</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area — Keep-Alive visited tabs for 0ms instant switching without reload flash */}
      <main
        className={
          activeTab === 'screen'
            ? 'flex-1 min-w-0 min-h-0 h-full p-1.5 md:p-2 overflow-hidden flex flex-col'
            : 'flex-1 min-w-0 min-h-0 h-full p-4 md:p-6 overflow-y-auto'
        }
      >
        {visitedTabs.has('overview') && (
          <div className={activeTab === 'overview' ? 'block' : 'hidden'}>
            <OverviewView
              snapshot={snapshot}
              history={history}
              dockerStatus={dockerStatus}
              portSummary={portSummary}
              apps={apps}
              tunnelsTotal={tunnelsTotal}
              tunnelsHealthy={tunnelsHealthy}
              agents={agents}
              topProcesses={topProcesses}
              topMemProcesses={topMemProcesses}
              onNavigate={(t) => navigateTab(t as TabKey)}
              onInspectProcess={(opts) => {
                setProcessFocus({ ...opts, seq: Date.now() });
                navigateTab('processes');
              }}
            />
          </div>
        )}

        {visitedTabs.has('apps') && (
          <div className={activeTab === 'apps' ? 'block' : 'hidden'}>
            <AppsView
              onOpenTerminalAt={(dir) => {
                setTerminalCwd(dir);
                navigateTab('terminal');
              }}
              onBrowseFolder={(dir) => {
                setStoragePath(dir);
                navigateTab('storage');
              }}
            />
          </div>
        )}

        {visitedTabs.has('docker') && (
          <div className={activeTab === 'docker' ? 'block' : 'hidden'}>
            <DockerView />
          </div>
        )}

        {(visitedTabs.has('ports') || visitedTabs.has('tunnels')) && (
          <div className={activeTab === 'ports' || activeTab === 'tunnels' ? 'block' : 'hidden'}>
            <PortsTunnelsView initialMode={activeTab === 'tunnels' ? 'tunnels' : 'ports'} />
          </div>
        )}

        {visitedTabs.has('processes') && (
          <div className={activeTab === 'processes' ? 'block' : 'hidden'}>
            <ProcessesServicesView focusRequest={processFocus} />
          </div>
        )}

        {visitedTabs.has('storage') && (
          <div className={activeTab === 'storage' ? 'block' : 'hidden'}>
            <StorageView
              initialPath={storagePath}
              onOpenTerminalAt={(dir) => {
                setTerminalCwd(dir);
                navigateTab('terminal');
              }}
            />
          </div>
        )}

        {visitedTabs.has('terminal') && (
          <div className={activeTab === 'terminal' ? 'block' : 'hidden'}>
            <TerminalView initialCwd={terminalCwd} isActive={activeTab === 'terminal'} />
          </div>
        )}

        {visitedTabs.has('screen') && hasPerm('screen.view') && displayAvailable && (
          <div className={activeTab === 'screen' ? 'h-full min-h-0 flex flex-col' : 'hidden'}>
            <ScreenStreamView
              isActive={activeTab === 'screen'}
              canControl={hasPerm('screen.control')}
              onStreamStateChange={setScreenEnabled}
            />
          </div>
        )}

        {visitedTabs.has('settings') && (
          <div className={activeTab === 'settings' ? 'block' : 'hidden'}>
            <SettingsAuditView
              currentUsername={username}
              isDefaultPassword={isDefaultPass}
              onPasswordUpdated={(u, isDef) => {
                setUsername(u);
                setIsDefaultPass(isDef);
              }}
              onLoggedOutAll={() => setAuthed(false)}
            />
          </div>
        )}

        {visitedTabs.has('users') && hasPerm('users.manage') && (
          <div className={activeTab === 'users' ? 'block' : 'hidden'}>
            <UsersView currentUsername={username} />
          </div>
        )}
      </main>

      <FloatingUploadTray
        visible={activeTab !== 'storage'}
        onOpenStorageAt={(dir) => {
          setStoragePath(dir);
          navigateTab('storage');
        }}
      />
    </div>
  );
}
