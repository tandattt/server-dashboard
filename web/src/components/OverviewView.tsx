import React from 'react';
import {
  AlertTriangle,
  Activity,
  HardDrive,
  Network,
  Layers,
  Globe,
  ShieldCheck,
  Zap,
  Copy,
  Check,
  ExternalLink,
  Cpu,
  Flame,
  ArrowRight,
  MemoryStick,
  CircleAlert,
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
} from '../types';
import { formatBytes, formatRate, formatUptime } from '../api';
import { RadialGauge, MultiAreaChart } from './Charts';

interface Props {
  snapshot: Snapshot | null;
  history: HistoryPoint[];
  dockerStatus: DockerAccessStatus | null;
  portSummary: ConnectionSummary | null;
  apps: AppProject[];
  tunnelsTotal: number;
  tunnelsHealthy: number;
  agents: AgentStatus[];
  topProcesses: ProcessInfo[];
  topMemProcesses?: ProcessInfo[];
  onNavigate: (tab: string) => void;
  onInspectProcess?: (opts: { sort: 'cpu' | 'mem'; pids: number[] }) => void;
}

function HostInfo({ snapshot }: { snapshot: Snapshot }) {
  const [open, setOpen] = React.useState(false);
  const container = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const headingId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [open]);

  const power = snapshot.power.acOnline
    ? 'Nguồn AC'
    : snapshot.power.hasBattery ? 'Đang dùng pin' : 'Không rõ';
  const memory = snapshot.memoryHardware;
  const maxCapacity = memory?.maxCapacity;
  const extraCapacity = maxCapacity && memory?.installed && maxCapacity >= memory.installed
    ? maxCapacity - memory.installed
    : undefined;
  const details = [
    ['Máy chủ', snapshot.hostname],
    ['Hệ điều hành', snapshot.platform || snapshot.os || 'Không rõ'],
    ['Kernel', [snapshot.kernel, snapshot.arch].filter(Boolean).join(' · ') || 'Không rõ'],
    ['CPU', `${snapshot.cpuModel} · ${snapshot.cpuCores} luồng${snapshot.cpuMhz > 0 ? ` · ${Math.round(snapshot.cpuMhz)} MHz` : ''}`],
    ['Uptime', formatUptime(snapshot.uptimeSec)],
    ['Tiến trình', snapshot.processCount],
    ['Nguồn điện', snapshot.power.hasBattery && snapshot.power.batteryPercent >= 0 ? `${power} · Pin ${snapshot.power.batteryPercent}%` : power],
  ];

  return (
    <div ref={container} className="relative min-w-0 max-w-full">
      <div className="flex items-center gap-2">
        <span className="size-2 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
        <h2 className="min-w-0 truncate text-base font-bold tracking-tight text-white">{snapshot.hostname}</h2>
        <button
          ref={trigger}
          type="button"
          aria-label="Thông tin chi tiết máy chủ"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
          className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-cyan-300 aria-expanded:bg-cyan-400/10 aria-expanded:text-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-400"
        >
          <CircleAlert className="size-4" aria-hidden="true" />
        </button>
      </div>
      <p className="ml-4 truncate text-xs text-slate-400">
        {[snapshot.platform, formatUptime(snapshot.uptimeSec)].filter(Boolean).join(' · ')}
      </p>

      {open && (
        <section
          id={panelId}
          aria-labelledby={headingId}
          className="absolute left-0 top-full z-20 mt-2 max-h-[min(32rem,65dvh)] w-[min(24rem,calc(100vw-3.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-slate-700 bg-slate-900 p-3.5 shadow-xl shadow-black/50"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 id={headingId} className="text-sm font-semibold text-white">Thông tin máy chủ</h3>
            <button
              type="button"
              aria-label="Đóng thông tin máy chủ"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
              className="grid size-7 cursor-pointer place-items-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-400"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            {details.map(([label, value]) => (
              <React.Fragment key={label}>
                <dt className="text-slate-400">{label}</dt>
                <dd className="wrap-break-word text-slate-200">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
          <div className="mt-3 border-t border-slate-800 pt-3">
            <h4 className="flex items-center gap-2 text-xs font-semibold text-white">
              <MemoryStick className="size-4 text-cyan-400" aria-hidden="true" />
              Bộ nhớ RAM
            </h4>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs text-slate-200">
              <dt className="text-slate-400">Loại RAM</dt>
              <dd>{memory?.types?.join(' / ') || 'Không đọc được từ máy chủ'}</dd>
              <dt className="text-slate-400">Đang dùng / Tổng</dt>
              <dd>{snapshot.memTotal > 0 ? `${formatBytes(snapshot.memUsed)} / ${formatBytes(snapshot.memTotal)}` : '—'}</dd>
              <dt className="text-slate-400">Còn khả dụng</dt>
              <dd className="font-semibold text-emerald-400">{snapshot.memTotal > 0 ? formatBytes(snapshot.memAvailable) : '—'}</dd>
              <dt className="text-slate-400">Khe trống theo BIOS</dt>
              <dd>{memory?.emptySlots !== undefined ? `${memory.emptySlots} / ${memory.reportedSlots}` : 'Không xác định'}</dd>
              <dt className="text-slate-400">RAM tối đa theo BIOS</dt>
              <dd>{maxCapacity ? formatBytes(maxCapacity) : 'Không xác định'}</dd>
              {extraCapacity !== undefined && (
                <>
                  <dt className="text-slate-400">Dư địa theo BIOS</dt>
                  <dd>{formatBytes(extraCapacity)}</dd>
                </>
              )}
            </dl>
            {memory?.reportedSlots !== undefined && (
              <p className="mt-2 text-[11px] text-slate-500">BIOS có thể tính cả RAM hàn trên bo mạch.</p>
            )}
          </div>
          <div className="mt-3 border-t border-slate-800 pt-3">
            <h4 className="flex items-center gap-2 text-xs font-semibold text-white">
              <HardDrive className="size-4 text-cyan-400" aria-hidden="true" />
              Lưu trữ
            </h4>
            {snapshot.drives?.length ? (
              <ul className="mt-2 space-y-1.5 text-xs">
                {snapshot.drives.map((drive) => (
                  <li key={drive.name} className="wrap-break-word text-slate-400">
                    <span className="font-medium text-slate-200">{drive.model || drive.name}</span>
                    {' · '}{[drive.model && drive.name, drive.type, formatBytes(drive.capacity)].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-slate-400">Không đọc được thông tin ổ đĩa.</p>
            )}
            {!!snapshot.disks?.length && (
              <ul aria-label="Dung lượng các phân vùng đã gắn" className="mt-2 space-y-1.5 text-xs">
                {snapshot.disks.map((disk) => (
                  <li key={disk.mountpoint} className="wrap-break-word text-slate-400">
                    <span className="font-mono text-slate-200">{disk.mountpoint}</span>
                    {' · '}{disk.fstype} · Dùng {formatBytes(disk.used)} / {formatBytes(disk.total)}
                    {' · '}<span className="text-emerald-400">Trống {formatBytes(disk.free)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

export const OverviewView: React.FC<Props> = ({
  snapshot,
  history,
  dockerStatus,
  portSummary,
  apps,
  tunnelsTotal,
  tunnelsHealthy,
  agents,
  topProcesses,
  topMemProcesses,
  onNavigate,
  onInspectProcess,
}) => {
  const [copiedFix, setCopiedFix] = React.useState(false);

  if (!snapshot) {
    return (
      <div className="p-8 text-center text-slate-400">
        Đang đồng bộ thông số phần cứng thời gian thực...
      </div>
    );
  }

  const runningApps = apps.filter((a) => a.status === 'running' || a.status === 'partial');
  const peakCorePct = snapshot.perCore?.length ? Math.max(...snapshot.perCore) : snapshot.cpuPercent;
  const isCpuHeavy = snapshot.cpuPercent >= 70 || peakCorePct >= 85;
  const isMemHeavy = snapshot.memPercent >= 78;
  const topCpuList = [...(topProcesses || [])]
    .sort((a, b) => b.cpuPercent - a.cpuPercent)
    .slice(0, 3);
  const topMemList = [...(topMemProcesses?.length ? topMemProcesses : topProcesses || [])]
    .sort((a, b) => b.rssBytes - a.rssBytes)
    .slice(0, 3);

  const jumpToProcesses = (sort: 'cpu' | 'mem', pids: number[]) => {
    if (onInspectProcess) {
      onInspectProcess({ sort, pids });
    } else {
      onNavigate('processes');
    }
  };

  const copyFix = (cmd: string) => {
    navigator.clipboard.writeText(cmd);
    setCopiedFix(true);
    setTimeout(() => setCopiedFix(false), 2000);
  };

  return (
    <div className="space-y-6">
      {/* System Alerts & Docker Socket Notice */}
      {(snapshot.alerts?.length > 0 || (dockerStatus && dockerStatus.permissionErr)) && (
        <div className="space-y-2.5">
          {snapshot.alerts?.map((al, i) => (
            <div
              key={i}
              className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-sm ${
                al.severity === 'critical'
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="font-semibold">[{al.category}]</span>
              <span>{al.message}</span>
            </div>
          ))}

          {dockerStatus && dockerStatus.permissionErr && dockerStatus.fixHint && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border bg-cyan-500/10 border-cyan-500/30 text-cyan-100 text-sm">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>
                  Backend đang chạy dưới user <code className="text-cyan-300 font-mono">{snapshot.currentUser}</code> chưa có quyền đọc trực tiếp{' '}
                  <code className="text-cyan-300 font-mono">/var/run/docker.sock</code>. Cấp quyền 1 dòng để bật full điều khiển Docker API:
                </span>
              </div>
              <button
                onClick={() => copyFix(dockerStatus.fixHint!)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-cyan-500/30 text-xs font-mono text-cyan-300 cursor-pointer"
              >
                {copiedFix ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedFix ? 'Đã sao chép!' : 'Copy lệnh cấp quyền'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Host Summary Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-900/95 to-cyan-950/30 border border-slate-800 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <HostInfo snapshot={snapshot} />

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => onNavigate('apps')}
            className="px-3.5 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 text-left cursor-pointer transition"
          >
            <div className="text-[11px] text-slate-400">Ứng dụng Server</div>
            <div className="text-sm font-bold text-emerald-400">
              {runningApps.length} / {apps.length} đang chạy
            </div>
          </button>

          <button
            onClick={() => onNavigate('ports')}
            className="px-3.5 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 text-left cursor-pointer transition"
          >
            <div className="text-[11px] text-slate-400">Port đang mở</div>
            <div className="text-sm font-bold text-cyan-400">
              {portSummary ? `${portSummary.listeningTcp} TCP • ${portSummary.listeningUdp} UDP` : '--'}
            </div>
          </button>

          <button
            onClick={() => onNavigate('tunnels')}
            className="px-3.5 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 text-left cursor-pointer transition"
          >
            <div className="text-[11px] text-slate-400">Cloudflare Domains</div>
            <div className="text-sm font-bold text-indigo-400">
              {tunnelsHealthy} / {tunnelsTotal} Online
            </div>
          </button>
        </div>
      </div>

      {/* 4 Hero Radial Gauges */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <RadialGauge
          label="Tải CPU"
          value={snapshot.cpuPercent}
          subtitle={`Load: ${snapshot.load1} / ${snapshot.load5} / ${snapshot.load15}`}
          footer={`${snapshot.cpuCores} Cores • ${Math.round(snapshot.cpuMhz)} MHz`}
          warnAt={75}
          critAt={90}
        />
        <RadialGauge
          label="Bộ nhớ RAM"
          value={snapshot.memPercent}
          subtitle={`${formatBytes(snapshot.memUsed)} / ${formatBytes(snapshot.memTotal)}`}
          footer={`Khả dụng: ${formatBytes(snapshot.memAvailable)} • Cache: ${formatBytes(snapshot.memCached)}`}
          warnAt={78}
          critAt={90}
        />
        <RadialGauge
          label="Bộ nhớ Swap"
          value={snapshot.swapPercent}
          subtitle={`${formatBytes(snapshot.swapUsed)} / ${formatBytes(snapshot.swapTotal)}`}
          footer={`Trống: ${formatBytes(snapshot.swapFree)}`}
          warnAt={75}
          critAt={90}
        />
        <RadialGauge
          label="Nhiệt độ Phần cứng"
          value={snapshot.maxTempC}
          unit="°C"
          max={105}
          warnAt={75}
          critAt={86}
          subtitle={
            snapshot.thermals?.length > 0
              ? snapshot.thermals.map((t) => `${t.label}: ${t.tempC}°C`).join(' • ')
              : 'Thermal Sensor Active'
          }
          footer={snapshot.power.acOnline ? 'Nguồn AC ổn định' : 'Mất nguồn AC!'}
        />
      </div>

      {/* Live Real-time Time-Series Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <MultiAreaChart
          title="Biểu đồ Tài nguyên Thời gian thực (CPU / RAM / Swap)"
          subtitle="Cập nhật trực tiếp mỗi 2 giây qua WebSocket"
          data={history}
          maxY={100}
          series={[
            { key: 'cpu', label: 'CPU', color: '#06b6d4' },
            { key: 'mem', label: 'RAM', color: '#10b981' },
            { key: 'swap', label: 'Swap', color: '#f59e0b' },
          ]}
        />
        <MultiAreaChart
          title="Băng thông Mạng & Đọc/Ghi Ổ cứng (I/O Throughput)"
          subtitle="Tốc độ truyền tải thực tế trên toàn hệ thống"
          data={history}
          valueFormatter={(v) => formatRate(v)}
          series={[
            { key: 'netRx', label: 'Net RX', color: '#38bdf8' },
            { key: 'netTx', label: 'Net TX', color: '#a855f7' },
            { key: 'diskRead', label: 'Disk Read', color: '#34d399' },
            { key: 'diskWrite', label: 'Disk Write', color: '#fb7185' },
          ]}
        />
      </div>

      {/* Per-core CPU Matrix + Storage + Agents */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 8-Core CPU Matrix */}
        <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-cyan-400" />
              <span>Chi tiết từng luồng CPU ({snapshot.perCore?.length || 0} Threads)</span>
            </h3>
            <span className="text-xs font-mono text-slate-400">{snapshot.cpuPercent}% Avg</span>
          </div>

          {/* Top CPU & Top RAM Consumers Split Box */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* Left Half: Top CPU */}
            <div
              className={`rounded-xl border p-2.5 space-y-2 transition ${
                isCpuHeavy
                  ? 'bg-rose-500/10 border-rose-500/35'
                  : 'bg-slate-950/75 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold min-w-0">
                  <Flame
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isCpuHeavy ? 'text-rose-400 animate-pulse' : 'text-amber-400'
                    }`}
                  />
                  <span className={`truncate ${isCpuHeavy ? 'text-rose-200' : 'text-slate-300'}`}>
                    {isCpuHeavy ? 'Đang làm nặng CPU' : 'Chiếm CPU nhất'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => jumpToProcesses('cpu', topCpuList.map((p) => p.pid))}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-cyan-400 hover:text-cyan-300 hover:underline cursor-pointer shrink-0"
                >
                  <span>Chi tiết</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              {topCpuList.length > 0 ? (
                <div className="space-y-1">
                  {topCpuList.map((proc) => (
                    <button
                      key={proc.pid}
                      type="button"
                      onClick={() => jumpToProcesses('cpu', [proc.pid])}
                      title={`${proc.name} (PID ${proc.pid}) • ${proc.command || ''}`}
                      className="w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800/90 border border-slate-800/70 text-left text-xs transition cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-mono font-semibold text-[11px] text-slate-100 truncate">
                          {proc.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">PID {proc.pid}</div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                          proc.cpuPercent >= 50
                            ? 'bg-rose-500/20 text-rose-300'
                            : proc.cpuPercent >= 20
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-cyan-500/15 text-cyan-300'
                        }`}
                      >
                        {proc.cpuPercent.toFixed(1)}%
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 px-1">CPU đang rảnh.</div>
              )}
            </div>

            {/* Right Half: Top RAM */}
            <div
              className={`rounded-xl border p-2.5 space-y-2 transition ${
                isMemHeavy
                  ? 'bg-amber-500/10 border-amber-500/35'
                  : 'bg-slate-950/75 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold min-w-0">
                  <MemoryStick
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isMemHeavy ? 'text-amber-400 animate-pulse' : 'text-emerald-400'
                    }`}
                  />
                  <span className={`truncate ${isMemHeavy ? 'text-amber-200' : 'text-slate-300'}`}>
                    {isMemHeavy ? 'Đang làm đầy RAM' : 'Chiếm RAM nhất'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => jumpToProcesses('mem', topMemList.map((p) => p.pid))}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-400 hover:text-emerald-300 hover:underline cursor-pointer shrink-0"
                >
                  <span>Chi tiết</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              {topMemList.length > 0 ? (
                <div className="space-y-1">
                  {topMemList.map((proc) => (
                    <button
                      key={proc.pid}
                      type="button"
                      onClick={() => jumpToProcesses('mem', [proc.pid])}
                      title={`${proc.name} (PID ${proc.pid}) • ${formatBytes(proc.rssBytes)} (${proc.memPercent.toFixed(1)}%) • ${proc.command || ''}`}
                      className="w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800/90 border border-slate-800/70 text-left text-xs transition cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-mono font-semibold text-[11px] text-slate-100 truncate">
                          {proc.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">PID {proc.pid}</div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                          proc.memPercent >= 20
                            ? 'bg-rose-500/20 text-rose-300'
                            : proc.memPercent >= 10
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {formatBytes(proc.rssBytes)}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 px-1">Chưa có dữ liệu RAM.</div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {snapshot.perCore?.map((pct, idx) => (
              <div key={idx} className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-2.5">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-400 font-mono">Core #{idx}</span>
                  <span className="font-mono font-semibold text-slate-200">{pct.toFixed(1)}%</span>
                </div>
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      pct >= 85 ? 'bg-rose-500' : pct >= 60 ? 'bg-amber-400' : 'bg-cyan-400'
                    }`}
                    style={{ width: `${Math.min(100, pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Disk Partitions & Network Interfaces */}
        <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4 space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-emerald-400" />
                <span>Phân vùng Ổ cứng</span>
              </h3>
              <button
                onClick={() => onNavigate('storage')}
                className="text-xs text-cyan-400 hover:underline cursor-pointer"
              >
                Chi tiết thư mục →
              </button>
            </div>
            <div className="space-y-2.5">
              {snapshot.disks?.map((d) => (
                <div key={d.mountpoint} className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-mono font-semibold text-slate-200">
                      {d.mountpoint} <span className="text-slate-500">({d.device} • {d.fstype})</span>
                    </span>
                    <span className={d.usedPercent >= 85 ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                      {d.usedPercent}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden my-1.5">
                    <div
                      className={`h-full rounded-full ${
                        d.usedPercent >= 90 ? 'bg-rose-500' : d.usedPercent >= 80 ? 'bg-amber-500' : 'bg-emerald-500'
                      }`}
                      style={{ width: `${Math.min(100, d.usedPercent)}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Đã dùng: {formatBytes(d.used)}</span>
                    <span>Còn trống: {formatBytes(d.free)} / {formatBytes(d.total)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-2">
              <Network className="w-4 h-4 text-sky-400" />
              <span>Card mạng hoạt động</span>
            </h3>
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {snapshot.interfaces?.slice(0, 5).map((nic) => (
                <div
                  key={nic.name}
                  className="flex items-center justify-between text-xs bg-slate-950/60 border border-slate-800/70 rounded-lg px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${nic.isUp ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                      <span className="font-mono font-semibold text-slate-200">{nic.name}</span>
                      {nic.addresses?.[0] && (
                        <span className="text-[11px] text-slate-400 font-mono truncate">
                          ({nic.addresses[0].split('/')[0]})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-right shrink-0">
                    <span className="text-sky-400">↓{formatRate(nic.rxBytesSec)}</span>{' '}
                    <span className="text-purple-400">↑{formatRate(nic.txBytesSec)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Core Infrastructure Daemons */}
        <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>Dịch vụ Hạ tầng Cốt lõi</span>
            </h3>
            <button
              onClick={() => onNavigate('processes')}
              className="text-xs text-cyan-400 hover:underline cursor-pointer"
            >
              Quản lý Systemd →
            </button>
          </div>
          <div className="space-y-2">
            {agents.map((ag) => (
              <div
                key={ag.unit}
                className="flex items-center justify-between gap-2 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-200 truncate">{ag.name}</div>
                  <div className="text-[11px] text-slate-400 truncate">{ag.description}</div>
                </div>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full font-mono font-medium shrink-0 border ${
                    ag.active
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                  }`}
                >
                  {ag.state}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Row: Active Server Applications + Top Resource Processes */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-400" />
              <span>Hệ sinh thái Ứng dụng đang chạy (/home/tdat/src & container)</span>
            </h3>
            <button
              onClick={() => onNavigate('apps')}
              className="text-xs text-cyan-400 hover:underline cursor-pointer"
            >
              Xem tất cả ({apps.length}) →
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {apps.slice(0, 8).map((app) => (
              <div
                key={app.id}
                onClick={() => onNavigate('apps')}
                className="bg-slate-950/70 hover:bg-slate-950 border border-slate-800/80 rounded-xl p-3 cursor-pointer transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-100 truncate">{app.name}</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                      app.status === 'running'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : app.status === 'partial'
                        ? 'bg-amber-500/15 text-amber-400'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {app.status === 'running' ? 'ONLINE' : app.status.toUpperCase()}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  {app.ports?.map((p) => (
                    <span
                      key={p.port}
                      className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${
                        p.online ? 'bg-cyan-500/10 text-cyan-300' : 'bg-slate-800 text-slate-500'
                      }`}
                    >
                      :{p.port}
                    </span>
                  ))}
                  {app.publicDomains?.[0] && (
                    <span className="text-[11px] text-indigo-300 flex items-center gap-0.5 truncate">
                      <Globe className="w-3 h-3 shrink-0" />
                      {app.publicDomains[0]}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-slate-900/75 border border-slate-800/90 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-rose-400" />
              <span>Top Tiến trình tiêu thụ Tài nguyên</span>
            </h3>
            <button
              onClick={() => onNavigate('processes')}
              className="text-xs text-cyan-400 hover:underline cursor-pointer"
            >
              Mở Process Manager →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="pb-2 font-medium">PID</th>
                  <th className="pb-2 font-medium">Tiến trình</th>
                  <th className="pb-2 font-medium">User</th>
                  <th className="pb-2 font-medium text-right">CPU%</th>
                  <th className="pb-2 font-medium text-right">RAM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {topProcesses.map((p) => (
                  <tr key={p.pid} className="hover:bg-slate-800/30">
                    <td className="py-2 font-mono text-slate-400">{p.pid}</td>
                    <td className="py-2 font-medium text-slate-200 max-w-[180px] truncate" title={p.command}>
                      {p.name}
                    </td>
                    <td className="py-2 text-slate-400">{p.user}</td>
                    <td className="py-2 font-mono text-right text-cyan-400 font-semibold">
                      {p.cpuPercent.toFixed(1)}%
                    </td>
                    <td className="py-2 font-mono text-right text-emerald-400">
                      {formatBytes(p.rssBytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
