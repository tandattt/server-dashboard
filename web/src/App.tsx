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
  LogOut,
  Server,
  Wifi,
  WifiOff,
  Lock,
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
import { apiFetch, getToken, setToken, clearToken, wsUrl, formatRate } from './api';
import { OverviewView } from './components/OverviewView';
import { AppsView } from './components/AppsView';
import { DockerView } from './components/DockerView';
import { PortsTunnelsView } from './components/PortsTunnelsView';
import { ProcessesServicesView } from './components/ProcessesServicesView';
import { StorageView } from './components/StorageView';
import { TerminalView } from './components/TerminalView';
import { ScreenStreamView } from './components/ScreenStreamView';
import { SettingsAuditView } from './components/SettingsAuditView';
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
  | 'settings';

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
};

function getTabFromLocation(): TabKey {
  const seg = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!seg || seg === 'overview') return 'overview';
  if (seg in TAB_TO_PATH) return seg as TabKey;
  return 'overview';
}

export function App() {
  const { activeSummary: uploadSummary } = useUploadManager();
  const [authed, setAuthed] = useState<boolean>(!!getToken());
  const [username, setUsername] = useState('admin');
  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [lockoutSec, setLockoutSec] = useState(0);

  const initialTab = getTabFromLocation();
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<TabKey>>(() => new Set<TabKey>([initialTab]));
  const [wsLive, setWsLive] = useState(false);

  const navigateTab = useCallback((tab: TabKey, replaceHistory = false) => {
    setActiveTab(tab);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    const targetPath = TAB_TO_PATH[tab] || '/';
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

  // Cross-tab context (jump directly to Terminal or File Browser at a specific project directory)
  const [terminalCwd, setTerminalCwd] = useState('/home/tdat/src');
  const [storagePath, setStoragePath] = useState('/home/tdat/src');
  const [screenEnabled, setScreenEnabled] = useState<boolean>(false);

  useEffect(() => {
    const onUnauth = () => setAuthed(false);
    window.addEventListener('nexus-unauthorized', onUnauth);
    return () => window.removeEventListener('nexus-unauthorized', onUnauth);
  }, []);

  const loadOverview = useCallback(async () => {
    if (!getToken()) return;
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
    } catch (e) {
      console.error(e);
    }
  }, []);

  // Connect live metrics WebSocket
  useEffect(() => {
    if (!authed) return;
    loadOverview();
    apiFetch<{ username: string }>('/api/auth/me')
      .then((r) => setUsername(r.username))
      .catch(() => {});
    apiFetch<{ enabled: boolean }>('/api/screen/status')
      .then((r) => setScreenEnabled(!!r.enabled))
      .catch(() => {});

    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let disposed = false;

    const connect = () => {
      if (disposed || !getToken()) return;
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
      const res = await apiFetch<{ token: string; username: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      setToken(res.token);
      setUsername(res.username);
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

  const handleLogout = () => {
    clearToken();
    setLoginPass('');
    setAuthed(false);
  };

  if (!authed) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-cyan-400 to-indigo-500 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <Server className="w-6 h-6 text-slate-950" />
            </div>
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

  const navItems: { id: TabKey; label: string; icon: React.ReactNode; badge?: string | number }[] = [
    { id: 'overview', label: 'Tổng quan Server', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'apps', label: 'Hệ sinh thái Ứng dụng', icon: <Layers className="w-4 h-4" />, badge: apps.length || undefined },
    { id: 'docker', label: 'Docker Containers', icon: <Box className="w-4 h-4" />, badge: dockerStatus?.available ? dockerStatus.running : undefined },
    { id: 'ports', label: 'Ports & Sockets', icon: <Radio className="w-4 h-4" />, badge: portSummary?.listeningTcp },
    { id: 'tunnels', label: 'Cloudflare & Gateways', icon: <Globe className="w-4 h-4" />, badge: tunnelsTotal || undefined },
    { id: 'processes', label: 'Tiến trình & Systemd', icon: <Activity className="w-4 h-4" /> },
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
    },
    { id: 'terminal', label: 'Web Terminal (PTY)', icon: <Terminal className="w-4 h-4" /> },
    {
      id: 'screen',
      label: 'Stream Màn Hình',
      icon: <Monitor className="w-4 h-4" />,
      badge: screenEnabled ? 'ON' : 'OFF',
    },
    { id: 'settings', label: 'Bảo mật & Audit Log', icon: <Shield className="w-4 h-4" /> },
  ];

  return (
    <div className="h-screen overflow-hidden bg-slate-950 text-slate-100 flex flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="w-full md:w-64 md:h-full bg-slate-900/90 border-b md:border-b-0 md:border-r border-slate-800/90 flex flex-col justify-between shrink-0 overflow-hidden">
        <div className="flex flex-col min-h-0 flex-1">
          <div className="p-4 border-b border-slate-800/90 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 to-indigo-500 flex items-center justify-center shadow-md shadow-cyan-500/20">
                <Server className="w-5 h-5 text-slate-950" />
              </div>
              <div>
                <div className="text-sm font-bold text-white leading-tight">NexusOps</div>
                <div className="text-[11px] text-slate-400 font-mono truncate max-w-[140px]">
                  {snapshot?.hostname || 'tdat-server'}
                </div>
              </div>
            </div>
          </div>

          <nav className="p-2.5 space-y-1 flex md:flex-col overflow-x-auto md:overflow-y-auto flex-1 min-h-0">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => navigateTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer shrink-0 md:shrink ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    {item.icon}
                    <span>{item.label}</span>
                  </div>
                  {item.badge !== undefined && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300">
                      {item.badge}
                    </span>
                  )}
                </button>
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
              onNavigate={(t) => navigateTab(t as TabKey)}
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
            <ProcessesServicesView />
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

        {visitedTabs.has('screen') && (
          <div className={activeTab === 'screen' ? 'h-full min-h-0 flex flex-col' : 'hidden'}>
            <ScreenStreamView
              isActive={activeTab === 'screen'}
              onStreamStateChange={setScreenEnabled}
            />
          </div>
        )}

        {visitedTabs.has('settings') && (
          <div className={activeTab === 'settings' ? 'block' : 'hidden'}>
            <SettingsAuditView currentUsername={username} />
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
