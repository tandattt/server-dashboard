import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Copy, Cpu, HardDrive, Info, LogOut, MemoryStick, Plus, Server, Trash2, X } from 'lucide-react';

type Machine = {
  id: string; name: string; hostname: string; platform: string;
  online: boolean; offlineAt?: number; cpu: number; ram: number;
};

type MachineSnapshot = {
  hostname?: string;
  platform?: string;
  kernel?: string;
  cpuModel?: string;
  cpuCores?: number;
  cpuMhz?: number;
  uptimeSec?: number;
  processCount?: number;
  maxTempC?: number;
  power?: { acOnline?: boolean };
  memTotal?: number;
  memUsed?: number;
  memAvailable?: number;
  memoryHardware?: {
    types?: string[];
    reportedSlots?: number;
    emptySlots?: number;
    maxCapacity?: number;
    installed?: number;
  };
  drives?: {
    name: string;
    model?: string;
    type?: string;
    transport?: string;
    capacity: number;
  }[];
  disks?: {
    mountpoint: string;
    fstype: string;
    used: number;
    free: number;
    total: number;
  }[];
};

function formatBytes(bytes?: number) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

function formatUptime(sec?: number) {
  if (!sec || sec <= 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const field = 'mt-1.5 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm outline-none focus:border-cyan-400';
const action = 'inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50';
const icon = 'inline-flex size-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white';

function elapsed(time: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds >= 86400) return Math.floor(seconds / 86400) + ' ngày';
  if (seconds >= 3600) return Math.floor(seconds / 3600) + ' giờ';
  if (seconds >= 60) return Math.floor(seconds / 60) + ' phút';
  return seconds + ' giây';
}

function Meter({ label, value, color }: { label: string; value?: number; color: string }) {
  return <div>
    <div className="mb-2 flex justify-between text-xs text-slate-400">
      {label}<strong className="tabular-nums text-slate-100">{value == null ? '—' : Math.round(value) + '%'}</strong>
    </div>
    <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
      <div className={'h-full rounded-full transition-all ' + color} style={{ width: (value || 0) + '%' }} />
    </div>
  </div>;
}

export function Machines() {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [selected, select] = useState('');
  const [authenticated, setAuthenticated] = useState<boolean>();
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const infoDialog = useRef<HTMLDialogElement>(null);
  const [infoMachine, setInfoMachine] = useState<Machine | null>(null);
  const [infoSnap, setInfoSnap] = useState<MachineSnapshot | null>(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoError, setInfoError] = useState('');
  const [infoUpdatedAt, setInfoUpdatedAt] = useState(0);
  const infoSeq = useRef(0);
  const infoRetry = useRef<number | null>(null);
  const current = machines.find(m => m.id === selected);
  const infoLive = infoMachine
    ? (machines.find(m => m.id === infoMachine.id)?.online ?? infoMachine.online)
    : false;
  const infoUptime = infoSnap?.uptimeSec != null && infoLive && infoUpdatedAt
    ? infoSnap.uptimeSec + Math.max(0, Math.floor((now - infoUpdatedAt) / 1000))
    : infoSnap?.uptimeSec;

  function stopInfoPolling() {
    infoSeq.current++;
    if (infoRetry.current !== null) {
      window.clearTimeout(infoRetry.current);
      infoRetry.current = null;
    }
  }

  async function loadMachineInfo(id: string, seq: number, attempt: number) {
    try {
      const res = await fetch(`/api/machines/${id}/hardware`);
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(txt || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (seq !== infoSeq.current) return;
      if (data?.snapshot) {
        setInfoSnap(data.snapshot);
        setInfoUpdatedAt(Number(data.updatedAt) || 0);
        setInfoError('');
        setInfoLoading(false);
        return;
      }
      const machineOnline = machines.find(m => m.id === id)?.online ?? false;
      if (machineOnline && attempt < 15) {
        infoRetry.current = window.setTimeout(() => loadMachineInfo(id, seq, attempt + 1), 1000);
        return;
      }
      setInfoLoading(false);
      setInfoError('Chưa có thông tin cấu hình được lưu cho máy này. Hãy để máy kết nối ít nhất một lần.');
    } catch (err) {
      if (seq !== infoSeq.current) return;
      setInfoLoading(false);
      setInfoError((err as Error).message || 'Không tải được thông tin phần cứng.');
    }
  }

  async function openMachineInfo(m: Machine) {
    stopInfoPolling();
    setInfoMachine(m);
    setInfoSnap(null);
    setInfoUpdatedAt(0);
    setInfoError('');
    setInfoLoading(true);
    infoDialog.current?.showModal();
    loadMachineInfo(m.id, infoSeq.current, 0);
  }

  async function refresh() {
    try {
      const res = await fetch('/api/machines');
      if (res.status === 401) { setAuthenticated(false); return; }
      if (!res.ok) throw new Error();
      setMachines(await res.json());
      setAuthenticated(true);
    } catch { setError('Không tải được danh sách máy.'); }
  }

  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    if (!authenticated) return;
    let closed = false;
    let retry: number;
    let socket: WebSocket;
    function connect() {
      socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/machines/watch');
      socket.onmessage = event => {
        setMachines(JSON.parse(event.data));
        setConnected(true);
      };
      socket.onclose = () => {
        if (closed) return;
        setConnected(false);
        retry = window.setTimeout(() => { refresh(); connect(); }, 3000);
      };
    }
    connect();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(timer);
      socket.close();
      stopInfoPolling();
    };
  }, [authenticated]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setError('');
    try {
      const res = await fetch(authenticated ? '/api/machines' : '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      if (!res.ok) throw new Error(authenticated ? 'Không lưu được máy. Kiểm tra phiên đăng nhập.' : await res.text());
      form.reset();
      if (authenticated) setCode((await res.json()).code);
      await refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function remove(machine: Machine) {
    if (!confirm('Gỡ ' + (machine.name || machine.hostname || 'máy này') + ' và thu hồi mã kết nối?')) return;
    try {
      const res = await fetch('/api/machines/' + machine.id, { method: 'DELETE' });
      if (!res.ok) throw new Error();
      await refresh();
    } catch { setError('Không gỡ được máy.'); }
  }

  if (authenticated === undefined) return <p className="p-8">{error || 'Đang kết nối…'}</p>;
  if (!authenticated) return <main className="grid min-h-dvh place-items-center p-4">
    <form className="w-full max-w-sm space-y-5 rounded-2xl border border-slate-800 bg-slate-900 p-7" onSubmit={submit}>
      <h1 className="flex items-center gap-3 text-xl font-bold"><img src="/nexusops.svg" className="size-10 rounded-xl bg-white" alt="" />NexusOps Center</h1>
      <label className="block text-sm">Mật khẩu trung tâm<input name="password" type="password" className={field} required autoComplete="current-password" /></label>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      <button className={action + ' w-full'}>Đăng nhập</button>
    </form>
  </main>;

  if (current) return <div className="flex h-dvh flex-col">
    <header className="flex items-center gap-4 border-b border-slate-800 bg-slate-900 px-4 py-2 text-sm">
      <button onClick={() => select('')} className="flex shrink-0 items-center gap-2 text-cyan-300"><ArrowLeft size={16} />Danh sách máy</button>
      <select aria-label="Đổi máy" value={selected} onChange={e => select(e.target.value)} className="min-w-0 truncate rounded-lg bg-slate-950 p-2">
        {machines.map(m => <option key={m.id} disabled={!m.online} value={m.id}>{m.name || m.hostname || 'Chưa kết nối'}</option>)}
      </select>
    </header>
    {current.online && connected
      ? <iframe key={selected} title={current.name || current.hostname} data-host={current.hostname} src={`/node/${selected}/overview`} className="min-h-0 w-full flex-1 border-0" />
      : <p className="m-auto">Mất kết nối. Đang chờ máy trực tuyến…</p>}
  </div>;

  return <>
    <header className="border-b border-slate-800 bg-slate-900/60">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-4">
        <img src="/nexusops.svg" className="size-9 rounded-lg bg-white" alt="" />
        <strong className="text-lg tracking-tight">NexusOps Center</strong>
        <button className={icon + ' ml-auto'} aria-label="Đăng xuất" onClick={async () => {
          await fetch('/api/logout', { method: 'POST' });
          location.reload();
        }}><LogOut size={18} /></button>
      </div>
    </header>
    <main className="mx-auto max-w-6xl px-5 py-8 sm:py-12">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div><h1 className="text-xl font-bold sm:text-2xl">Máy chủ</h1>
          <p className="mt-1 text-xs text-slate-400">{connected ? machines.filter(m => m.online).length + ' / ' + machines.length + ' trực tuyến' : 'Đang kết nối trung tâm…'}</p>
        </div>
        <button className={action} onClick={() => { setCode(''); setError(''); setCopied(false); dialog.current?.showModal(); }}><Plus size={17} />Thêm máy</button>
      </div>
      {error && !dialog.current?.open && <p className="text-rose-300">{error}</p>}
      {!machines.length && <p className="rounded-2xl border border-dashed border-slate-700 p-12 text-center text-sm text-slate-400">Chọn “Thêm máy” để tạo mã kết nối đầu tiên.</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {machines.map(m => {
          const live = connected && m.online;
          const displayName = m.name || m.hostname || 'Chưa kết nối';
          return <article key={m.id} className="relative min-w-0 rounded-2xl border border-slate-800 bg-slate-900 transition hover:border-slate-600">
            <button onClick={() => select(m.id)} disabled={!live} className="w-full rounded-2xl p-5 text-left focus-visible:outline-cyan-400">
              <div className="flex items-center gap-2 pr-8">
                <span className={'size-2 shrink-0 rounded-full ' + (live ? 'bg-emerald-400' : 'bg-slate-500')} />
                <strong className="truncate">{displayName}</strong>
              </div>
              <div className="mt-1 truncate text-xs text-slate-400">{[m.platform, m.hostname !== m.name && m.hostname].filter(Boolean).join(' · ') || 'Chờ máy kết nối'}</div>
              <div className="my-6 grid grid-cols-2 gap-5">
                <Meter label="CPU" value={live ? m.cpu : undefined} color="bg-cyan-400" />
                <Meter label="RAM" value={live ? m.ram : undefined} color="bg-indigo-400" />
              </div>
              <div className="flex items-center justify-between border-t border-slate-800 pt-4 text-xs">
                <span className={live ? 'text-emerald-400' : 'text-slate-400'}>{!connected ? 'Đang đồng bộ' : live ? 'Trực tuyến' : m.offlineAt ? 'Offline ' + elapsed(m.offlineAt, now) + ' trước' : 'Chưa kết nối'}</span>
                {live && <span className="flex items-center gap-1 pr-8 text-cyan-300">Thông tin <ArrowUpRight size={16} /></span>}
              </div>
            </button>
            <button
              type="button"
              aria-label={'Xem cấu hình chi tiết ' + displayName}
              title="Xem cấu hình phần cứng chi tiết (dữ liệu đã lưu)"
              className="absolute bottom-3.5 right-3 inline-flex size-7 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-950/90 text-cyan-300 transition hover:border-cyan-400/60 hover:bg-cyan-500/15 hover:text-cyan-200 cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                openMachineInfo(m);
              }}
            >
              <Info size={14} />
            </button>
            <button aria-label={'Gỡ ' + displayName} className={icon + ' absolute right-3 top-3'} onClick={() => remove(m)}><Trash2 size={15} /></button>
          </article>;
        })}
      </div>
    </main>
    <dialog ref={dialog} aria-label="Thêm máy" className="m-auto w-[min(26rem,92vw)] rounded-2xl border border-slate-700 bg-slate-900 p-6 text-sm text-slate-100 backdrop:bg-black/70">
      <div className="mb-4 flex items-center justify-between"><strong className="text-lg">{code ? 'Kết nối máy con' : 'Thêm máy'}</strong>
        <button aria-label="Đóng" className={icon} onClick={() => dialog.current?.close()}><X size={18} /></button></div>
      {code ? <div className="space-y-4">
        <p>Trên máy con, mở Kết nối trung tâm, nhập domain HTTPS của trung tâm và mã bên dưới. Mã chỉ hiển thị lần này.</p>
        <textarea aria-label="Mã kết nối" readOnly className={field} value={code} onFocus={e => e.target.select()} />
        <button className={action} onClick={async () => {
          try { await navigator.clipboard.writeText(code); setCopied(true); }
          catch { setError('Chọn mã để sao chép thủ công.'); }
        }}><Copy size={16} />{copied ? 'Đã sao chép' : 'Sao chép mã'}</button>
      </div> : <form onSubmit={submit} className="grid gap-4">
        <label>Tên máy (không bắt buộc)<input name="name" className={field} placeholder="Để trống để tự lấy hostname máy con" /></label>
        <label>Tài khoản NexusOps trên máy con<input name="username" required className={field} autoComplete="off" /></label>
        <label>Mật khẩu máy con<input name="password" required className={field} type="password" autoComplete="new-password" /></label>
        <p className="text-xs text-slate-400">Trung tâm lưu thông tin đăng nhập đã mã hóa và sử dụng khi bạn mở máy.</p>
        <button className={action}><Server size={16} />Tạo mã kết nối</button>
      </form>}
      {error && <p role="alert" className="mt-3 text-rose-300">{error}</p>}
    </dialog>

    {/* Machine Detailed Hardware Info Dialog */}
    <dialog
      ref={infoDialog}
      aria-label="Thông tin chi tiết máy chủ"
      className="m-auto w-[min(30rem,94vw)] rounded-2xl border border-slate-700 bg-slate-900 p-5 text-sm text-slate-100 backdrop:bg-black/75"
      onClose={stopInfoPolling}
    >
      <div className="mb-4 flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div className="min-w-0">
          <strong className="flex items-center gap-2 text-base">
            <Cpu size={17} className="shrink-0 text-cyan-400" />
            <span className="truncate">{infoMachine?.name || infoMachine?.hostname || 'Thông tin máy chủ'}</span>
          </strong>
          {infoSnap?.hostname && (
            <p className="mt-0.5 text-xs text-slate-400 font-mono truncate">{infoSnap.hostname}</p>
          )}
          {infoUpdatedAt > 0 && (
            <p className="mt-0.5 text-[11px] text-slate-500">
              Cấu hình đã lưu · đồng bộ {elapsed(infoUpdatedAt, now)} trước · tự làm mới định kỳ
            </p>
          )}
        </div>
        <button aria-label="Đóng" className={icon} onClick={() => infoDialog.current?.close()}>
          <X size={18} />
        </button>
      </div>

      {infoLoading ? (
        <div className="py-8 text-center text-xs text-slate-400">Đang tải thông tin phần cứng đã lưu…</div>
      ) : infoError ? (
        <p role="alert" className="py-4 text-xs text-rose-300">{infoError}</p>
      ) : infoSnap ? (
        <div className="space-y-3.5 max-h-[70dvh] overflow-y-auto pr-1 text-xs">
          {/* Host & CPU */}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-slate-200">
            <dt className="text-slate-400">Hệ điều hành</dt>
            <dd className="truncate">{infoSnap.platform || '—'}</dd>
            <dt className="text-slate-400">Kernel</dt>
            <dd className="font-mono truncate">{infoSnap.kernel || '—'}</dd>
            <dt className="text-slate-400">CPU</dt>
            <dd className="break-words">
              {infoSnap.cpuModel || '—'}
              {infoSnap.cpuCores ? ` (${infoSnap.cpuCores} luồng${infoSnap.cpuMhz ? ` @ ${Math.round(infoSnap.cpuMhz)} MHz` : ''})` : ''}
            </dd>
            <dt className="text-slate-400">Uptime</dt>
            <dd>{formatUptime(infoUptime)}</dd>
            <dt className="text-slate-400">Tiến trình</dt>
            <dd>{infoSnap.processCount ?? '—'}</dd>
            {typeof infoSnap.maxTempC === 'number' && infoSnap.maxTempC > 0 && (
              <>
                <dt className="text-slate-400">Nhiệt độ</dt>
                <dd>{infoSnap.maxTempC}°C</dd>
              </>
            )}
            {infoSnap.power && (
              <>
                <dt className="text-slate-400">Nguồn điện</dt>
                <dd className={infoSnap.power.acOnline ? 'text-emerald-400' : 'text-rose-400'}>
                  {infoSnap.power.acOnline ? 'AC Mains (Đang cắm sạc)' : 'Đang dùng Pin'}
                </dd>
              </>
            )}
          </dl>

          {/* RAM */}
          <div className="border-t border-slate-800 pt-3">
            <h4 className="mb-2 flex items-center gap-2 font-semibold text-white">
              <MemoryStick size={15} className="text-cyan-400" />
              Bộ nhớ RAM
            </h4>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-slate-200">
              <dt className="text-slate-400">Loại RAM</dt>
              <dd>{infoSnap.memoryHardware?.types?.join(' / ') || 'Không đọc được từ máy chủ'}</dd>
              <dt className="text-slate-400">Đang dùng / Tổng</dt>
              <dd>{infoSnap.memTotal ? `${formatBytes(infoSnap.memUsed)} / ${formatBytes(infoSnap.memTotal)}` : '—'}</dd>
              <dt className="text-slate-400">Còn khả dụng</dt>
              <dd className="font-semibold text-emerald-400">{infoSnap.memTotal ? formatBytes(infoSnap.memAvailable) : '—'}</dd>
              <dt className="text-slate-400">Khe trống theo BIOS</dt>
              <dd>
                {infoSnap.memoryHardware?.emptySlots !== undefined
                  ? `${infoSnap.memoryHardware.emptySlots} / ${infoSnap.memoryHardware.reportedSlots}`
                  : 'Không xác định'}
              </dd>
              <dt className="text-slate-400">RAM tối đa theo BIOS</dt>
              <dd>{infoSnap.memoryHardware?.maxCapacity ? formatBytes(infoSnap.memoryHardware.maxCapacity) : 'Không xác định'}</dd>
            </dl>
          </div>

          {/* Storage */}
          <div className="border-t border-slate-800 pt-3">
            <h4 className="mb-2 flex items-center gap-2 font-semibold text-white">
              <HardDrive size={15} className="text-cyan-400" />
              Lưu trữ
            </h4>
            {infoSnap.drives?.length ? (
              <ul className="space-y-1.5">
                {infoSnap.drives.map((drive) => (
                  <li key={drive.name} className="text-slate-400 break-words">
                    <span className="font-medium text-slate-200">{drive.model || drive.name}</span>
                    {' · '}{[drive.model && drive.name, drive.transport, drive.type, formatBytes(drive.capacity)].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-400">Không đọc được thông tin ổ đĩa.</p>
            )}
            {!!infoSnap.disks?.length && (
              <ul className="mt-2 space-y-1.5">
                {infoSnap.disks.map((disk) => (
                  <li key={disk.mountpoint} className="text-slate-400 break-words">
                    <span className="font-mono text-slate-200">{disk.mountpoint}</span>
                    {' · '}{disk.fstype} · Dùng {formatBytes(disk.used)} / {formatBytes(disk.total)}
                    {' · '}<span className="text-emerald-400">Trống {formatBytes(disk.free)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {infoMachine && !infoLive && infoSnap && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          Máy đang ngoại tuyến — đang hiển thị thông tin phần cứng đã lưu gần nhất.
        </p>
      )}

      {infoMachine && infoLive && (
        <div className="mt-4 flex justify-end border-t border-slate-800 pt-3">
          <button
            type="button"
            className={action + ' text-xs py-2 px-3.5 cursor-pointer'}
            onClick={() => {
              const id = infoMachine.id;
              infoDialog.current?.close();
              select(id);
            }}
          >
            <span>Mở Dashboard đầy đủ</span>
            <ArrowUpRight size={15} />
          </button>
        </div>
      )}
    </dialog>
  </>;
}
