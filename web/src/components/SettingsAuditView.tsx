import React, { useState, useEffect } from 'react';
import { Shield, KeyRound, History, Server, Copy, Check, RefreshCw } from 'lucide-react';
import { AuditEntry } from '../types';
import { apiFetch } from '../api';

export const SettingsAuditView: React.FC<{ currentUsername: string }> = ({ currentUsername }) => {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [newUser, setNewUser] = useState(currentUsername);
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);

  const loadAudit = async () => {
    try {
      const res = await apiFetch<{ entries: AuditEntry[] }>('/api/audit');
      setEntries(res.entries || []);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadAudit();
  }, []);

  const updateCreds = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await apiFetch('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          username: newUser,
          currentPassword: curPass,
          newPassword: newPass,
        }),
      });
      setMsg('Đã cập nhật thông tin đăng nhập thành công!');
      setCurPass('');
      setNewPass('');
      loadAudit();
    } catch (err: any) {
      setMsg(`Lỗi: ${err.message}`);
    }
  };

  const installCmd = 'sudo bash /home/tdat/src/server-dashboard/install-service.sh';

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Systemd Service & Full Root/Docker Privilege Setup */}
        <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Server className="w-4 h-4 text-cyan-400" />
            <span>Chạy tự động cùng Server & Mở khóa Full quyền Docker / Systemd</span>
          </h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            Dự án đã được đóng gói thành <b>1 file thực thi Go duy nhất</b> tại{' '}
            <code className="text-cyan-300">/home/tdat/src/server-dashboard/server-dashboard</code> kèm script cài đặt dịch vụ{' '}
            <code className="text-cyan-300">systemd</code>. Chạy lệnh dưới đây để Dashboard tự khởi động cùng Ubuntu và có toàn quyền điều khiển Docker Engine + Systemd Services:
          </p>
          <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 font-mono text-xs text-emerald-300">
            <span className="select-all">{installCmd}</span>
            <button
              onClick={() => {
                navigator.clipboard.writeText(installCmd);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Đã chép' : 'Copy'}</span>
            </button>
          </div>
        </div>

        {/* Change Admin Password */}
        <form
          onSubmit={updateCreds}
          className="bg-slate-900/75 border border-slate-800 rounded-2xl p-5 space-y-3"
        >
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-400" />
            <span>Đổi Tài khoản & Mật khẩu Quản trị</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">Tên đăng nhập</label>
              <input
                value={newUser}
                onChange={(e) => setNewUser(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Mật khẩu hiện tại</label>
              <input
                type="password"
                value={curPass}
                onChange={(e) => setCurPass(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Mật khẩu mới</label>
              <input
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-100"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-cyan-300">{msg}</span>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Lưu thay đổi
            </button>
          </div>
        </form>
      </div>

      {/* Audit Log */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-400" />
            <span>Nhật ký Thao tác Quản trị (Audit Trail)</span>
          </h3>
          <button
            onClick={loadAudit}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Tải lại</span>
          </button>
        </div>

        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2">Thời gian</th>
                <th className="py-2">Phân hệ</th>
                <th className="py-2">Hành động</th>
                <th className="py-2">Đối tượng</th>
                <th className="py-2">Kết quả</th>
                <th className="py-2">Chi tiết</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {entries.map((en) => (
                <tr key={en.id} className="hover:bg-slate-800/30">
                  <td className="py-2 font-mono text-slate-400">
                    {new Date(en.timestamp).toLocaleString('vi-VN')}
                  </td>
                  <td className="py-2 font-mono uppercase text-cyan-300">{en.category}</td>
                  <td className="py-2 font-semibold text-slate-200">{en.action}</td>
                  <td className="py-2 font-mono text-slate-300">{en.target || '--'}</td>
                  <td className="py-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] ${
                        en.status === 'success'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-rose-500/15 text-rose-400'
                      }`}
                    >
                      {en.status}
                    </span>
                  </td>
                  <td className="py-2 text-slate-400 max-w-md truncate">{en.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
