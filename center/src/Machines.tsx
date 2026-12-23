import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Copy, LogOut, Plus, Server, Trash2, X } from 'lucide-react';

type Machine = {
  id: string; name: string; hostname: string; platform: string;
  online: boolean; offlineAt?: number; cpu: number; ram: number;
};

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
  const current = machines.find(m => m.id === selected);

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
    return () => { closed = true; clearTimeout(retry); clearInterval(timer); socket.close(); };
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
    if (!confirm('Gỡ ' + machine.name + ' và thu hồi mã kết nối?')) return;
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
        {machines.map(m => <option key={m.id} disabled={!m.online} value={m.id}>{m.name}</option>)}
      </select>
    </header>
    {current.online && connected
      ? <iframe key={selected} title={current.name} data-host={current.hostname} src={`/node/${selected}/overview`} className="min-h-0 w-full flex-1 border-0" />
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
          return <article key={m.id} className="relative min-w-0 rounded-2xl border border-slate-800 bg-slate-900 transition hover:border-slate-600">
            <button onClick={() => select(m.id)} disabled={!live} className="w-full rounded-2xl p-5 text-left focus-visible:outline-cyan-400">
              <div className="flex items-center gap-2 pr-8">
                <span className={'size-2 shrink-0 rounded-full ' + (live ? 'bg-emerald-400' : 'bg-slate-500')} />
                <strong className="truncate">{m.name}</strong>
              </div>
              <div className="mt-1 truncate text-xs text-slate-400">{[m.platform, m.hostname !== m.name && m.hostname].filter(Boolean).join(' · ') || 'Chờ máy kết nối'}</div>
              <div className="my-6 grid grid-cols-2 gap-5">
                <Meter label="CPU" value={live ? m.cpu : undefined} color="bg-cyan-400" />
                <Meter label="RAM" value={live ? m.ram : undefined} color="bg-indigo-400" />
              </div>
              <div className="flex items-center justify-between border-t border-slate-800 pt-4 text-xs">
                <span className={live ? 'text-emerald-400' : 'text-slate-400'}>{!connected ? 'Đang đồng bộ' : live ? 'Trực tuyến' : m.offlineAt ? 'Offline ' + elapsed(m.offlineAt, now) + ' trước' : 'Chưa kết nối'}</span>
                {live && <span className="flex items-center gap-1 text-cyan-300">Thông tin <ArrowUpRight size={16} /></span>}
              </div>
            </button>
            <button aria-label={'Gỡ ' + m.name} className={icon + ' absolute right-3 top-3'} onClick={() => remove(m)}><Trash2 size={15} /></button>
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
        <label>Tên máy<input name="name" required className={field} placeholder="Laptop Acer" /></label>
        <label>Tài khoản NexusOps trên máy con<input name="username" required className={field} autoComplete="off" /></label>
        <label>Mật khẩu máy con<input name="password" required className={field} type="password" autoComplete="new-password" /></label>
        <p className="text-xs text-slate-400">Trung tâm lưu thông tin đăng nhập đã mã hóa và sử dụng khi bạn mở máy.</p>
        <button className={action}><Server size={16} />Tạo mã kết nối</button>
      </form>}
      {error && <p role="alert" className="mt-3 text-rose-300">{error}</p>}
    </dialog>
  </>;
}
