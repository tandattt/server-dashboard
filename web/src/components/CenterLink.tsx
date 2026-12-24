import { useEffect, useRef, useState } from 'react';
import { Network, X } from 'lucide-react';
import { apiFetch } from '../api';

export function CenterLink() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState({ origin: '', connected: false });
  const [error, setError] = useState('');

  async function update(method = 'GET', form?: HTMLFormElement) {
    try {
      const body = form ? JSON.stringify(Object.fromEntries(new FormData(form))) : undefined;
      setStatus(await apiFetch('/api/center', { method, body }));
      setError('');
      form?.reset();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    update();
  }, []);

  useEffect(() => {
    if (!open) return;
    update();
    const timer = setInterval(() => update(), 5000);
    return () => clearInterval(timer);
  }, [open]);

  return <>
    <button
      type="button"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}
      title={status.connected ? `Đã kết nối trung tâm (${status.origin})` : status.origin ? `Đang kết nối trung tâm (${status.origin})` : 'Kết nối trung tâm'}
      aria-label="Kết nối trung tâm"
      className="relative p-1.5 rounded-lg text-cyan-300 hover:bg-cyan-500/15 hover:text-cyan-200 transition cursor-pointer"
    >
      <Network size={15} />
      {status.origin && (
        <span
          className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
            status.connected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
          }`}
        />
      )}
    </button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-label="Kết nối trung tâm"
      className="m-auto w-[min(26rem,92vw)] rounded-2xl border border-slate-700 bg-slate-900 p-6 text-sm text-slate-100 backdrop:bg-black/70">
      <div className="mb-5 flex items-center justify-between">
        <strong className="text-base">Kết nối trung tâm</strong>
        <button aria-label="Đóng" onClick={() => dialog.current?.close()}><X size={18} /></button>
      </div>
      {status.origin ? <>
        <p className="break-all">{status.origin}</p>
        <p className="my-3 text-slate-300">{status.connected ? 'Đã kết nối' : 'Đang thử kết nối lại. Kiểm tra domain và mã nếu chờ lâu.'}</p>
        <button onClick={() => update('DELETE')} className="cursor-pointer text-rose-300">Ngắt kết nối và xóa mã</button>
      </> : <form className="grid gap-4" onSubmit={e => { e.preventDefault(); update('POST', e.currentTarget); }}>
        <label>Domain HTTPS của trung tâm<input className="mt-1 block w-full rounded-lg bg-slate-950 p-3" placeholder="https://hub.example.com" required name="origin" /></label>
        <label>Mã kết nối<input className="mt-1 block w-full rounded-lg bg-slate-950 p-3" required type="password" autoComplete="off" name="code" /></label>
        <p className="text-xs text-slate-400">Máy sẽ tự kết nối khi khởi động, gửi thông tin tổng quan và cho phép trung tâm mở dashboard bằng tài khoản đã đăng ký.</p>
        <button className="cursor-pointer rounded-lg bg-cyan-400 p-2 font-semibold text-slate-950">Kết nối</button>
      </form>}
      {error && <p role="alert" className="mt-3 text-rose-300">{error}</p>}
    </dialog>
  </>;
}
