import React, { useState, useEffect } from 'react';
import {
  KeyRound,
  History,
  Server,
  Copy,
  Check,
  RefreshCw,
  LogOut,
  AlertTriangle,
  Smartphone,
  Tablet,
  Laptop,
  Monitor,
  Terminal,
  Clock,
} from 'lucide-react';
import { AuditEntry, AuthSessionInfo } from '../types';
import { apiFetch } from '../api';
import { useFeedback } from './Feedback';

function formatSessionTime(unixSec: number): string {
  if (!unixSec) return '';
  const d = new Date(unixSec * 1000);
  const now = new Date();
  const sameDay =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) {
    return `Hôm nay lúc ${hh}:${mm}`;
  }
  return `${d.getDate()} tháng ${d.getMonth() + 1} lúc ${hh}:${mm}`;
}

function formatRemainingTTL(expiresSec: number): string {
  const rem = expiresSec - Math.floor(Date.now() / 1000);
  if (rem <= 0) return 'Sắp hết hạn';
  const hrs = Math.floor(rem / 3600);
  const mins = Math.floor((rem % 3600) / 60);
  if (hrs > 0) return `Còn hạn ${hrs}h ${mins}p`;
  return `Còn hạn ${Math.max(1, mins)}p`;
}

function DeviceIcon({ type }: { type: AuthSessionInfo['deviceType'] }) {
  switch (type) {
    case 'mobile':
      return <Smartphone className="w-5 h-5 text-cyan-400" />;
    case 'tablet':
      return <Tablet className="w-5 h-5 text-purple-400" />;
    case 'laptop':
      return <Laptop className="w-5 h-5 text-sky-400" />;
    case 'native':
      return <Terminal className="w-5 h-5 text-emerald-400" />;
    default:
      return <Monitor className="w-5 h-5 text-indigo-400" />;
  }
}

interface Props {
  currentUsername: string;
  isDefaultPassword?: boolean;
  onPasswordUpdated?: (newUsername: string, isDefault: boolean) => void;
  onLoggedOutAll?: () => void;
}

export const SettingsAuditView: React.FC<Props> = ({
  currentUsername,
  isDefaultPassword = false,
  onPasswordUpdated,
  onLoggedOutAll,
}) => {
  const { toast, confirmDialog } = useFeedback();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [auditActors, setAuditActors] = useState<string[]>([]);
  const [actorFilter, setActorFilter] = useState<string>('');
  const [sessions, setSessions] = useState<AuthSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [newUser, setNewUser] = useState(currentUsername);
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);

  const loadAudit = async (actorOverride?: string) => {
    const selected = actorOverride !== undefined ? actorOverride : actorFilter;
    try {
      const q = selected ? `?actor=${encodeURIComponent(selected)}` : '';
      const res = await apiFetch<{ entries: AuditEntry[]; actors?: string[] }>(`/api/audit${q}`);
      setEntries(res.entries || []);
      if (res.actors) setAuditActors(res.actors);
    } catch (e) {
      console.error(e);
    }
  };

  const loadSessions = async () => {
    setLoadingSessions(true);
    try {
      const res = await apiFetch<{ sessions: AuthSessionInfo[] }>('/api/auth/sessions');
      setSessions(res.sessions || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingSessions(false);
    }
  };

  useEffect(() => {
    loadAudit();
    loadSessions();
  }, []);

  const updateCreds = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      const res = await apiFetch<{ username: string; isDefaultPassword?: boolean }>('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          username: newUser,
          currentPassword: curPass,
          newPassword: newPass,
        }),
      });
      setMsg('Đã cập nhật mật khẩu (PBKDF2-SHA256) & thu hồi toàn bộ phiên cũ!');
      setCurPass('');
      setNewPass('');
      onPasswordUpdated?.(res.username || newUser, !!res.isDefaultPassword);
      toast.success('Đổi mật khẩu thành công', 'Mọi phiên đăng nhập trên thiết bị khác đã bị đăng xuất.');
      loadAudit();
      loadSessions();
    } catch (err: any) {
      setMsg(`Lỗi: ${err.message}`);
    }
  };

  const handleRevokeSession = async (sess: AuthSessionInfo) => {
    const ok = await confirmDialog({
      title: sess.isCurrent ? 'Đăng xuất thiết bị hiện tại' : 'Đăng xuất thiết bị này',
      target: `${sess.deviceName} (${sess.ip})`,
      message: 'Token phiên của thiết bị này sẽ bị thu hồi ngay lập tức và buộc phải đăng nhập lại.',
      confirmText: 'Đăng xuất',
      variant: 'danger',
    });
    if (!ok) return;
    setRevokingId(sess.id);
    try {
      const res = await apiFetch<{ revokedSelf?: boolean; sessions?: AuthSessionInfo[] }>(
        `/api/auth/sessions?id=${encodeURIComponent(sess.id)}`,
        { method: 'DELETE' }
      );
      if (res.revokedSelf) {
        onLoggedOutAll?.();
        return;
      }
      if (res.sessions) setSessions(res.sessions);
      else loadSessions();
      toast.success('Đã đăng xuất thiết bị', sess.deviceName);
      loadAudit();
    } catch (err: any) {
      toast.error('Không thể thu hồi phiên', err.message);
    } finally {
      setRevokingId(null);
    }
  };

  const handleLogoutAllDevices = async () => {
    const ok = await confirmDialog({
      title: 'Đăng xuất & thu hồi toàn bộ thiết bị',
      message:
        'Hệ thống sẽ xoay khóa ký bí mật (JWTSecret) mới và vô hiệu hóa ngay lập tức mọi phiên đăng nhập trên tất cả trình duyệt và thiết bị (kể cả thiết bị hiện tại).',
      confirmText: 'Thu hồi tất cả',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await apiFetch('/api/auth/logout-all', { method: 'POST' });
      toast.success('Đã thu hồi toàn bộ phiên đăng nhập');
      onLoggedOutAll?.();
    } catch (err: any) {
      toast.error('Không thể thu hồi phiên', err.message);
    }
  };

  const currentSession = sessions.find((s) => s.isCurrent) || null;
  const otherSessions = sessions.filter((s) => !s.isCurrent);
  const installCmd = 'sudo bash /home/tdat/src/server-dashboard/install-service.sh';

  return (
    <div className="space-y-6">
      {isDefaultPassword && (
        <div className="bg-rose-500/15 border border-rose-500/40 rounded-2xl p-4 flex items-start gap-3 text-xs text-rose-200">
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold text-rose-100">Cảnh báo bảo mật: Bạn vẫn đang dùng mật khẩu mặc định!</div>
            <div className="mt-0.5 text-rose-200/90">
              Vì Dashboard đang chạy trên domain công khai, hãy đổi ngay sang mật khẩu mạnh (tối thiểu 8 ký tự gồm chữ hoa, số, ký tự đặc biệt) ở khung bên dưới.
            </div>
          </div>
        </div>
      )}

      {/* Active Login Activity & Devices Panel (Meta/Google-style) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-white">Hoạt động đăng nhập & Thiết bị đang sử dụng</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Tài khoản quản trị hiện đang có <span className="text-cyan-300 font-semibold">{sessions.length}</span> phiên/token còn hiệu lực trên các thiết bị sau:
            </p>
          </div>
          <button
            onClick={loadSessions}
            disabled={loadingSessions}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>

        {/* Current Device Card */}
        {currentSession && (
          <div className="bg-slate-950/85 border border-emerald-500/35 rounded-2xl p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <DeviceIcon type={currentSession.deviceType} />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                  <span className="truncate">{currentSession.deviceName}</span>
                  <span className="text-[11px] font-normal text-slate-400">
                    ({currentSession.browser} • {currentSession.os})
                  </span>
                </div>
                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                  <span>{currentSession.location}</span>
                  <span>•</span>
                  <span className="text-emerald-400 font-semibold">Thiết bị này</span>
                  <span>•</span>
                  <span className="font-mono text-[11px] text-slate-500">{currentSession.ip}</span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-cyan-300 font-mono">
                    <Clock className="w-3 h-3" />
                    {formatRemainingTTL(currentSession.expiresAt)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Other Active Devices List */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-slate-300">
            Lần đăng nhập trên thiết bị khác ({otherSessions.length})
          </div>

          <div className="bg-slate-950/75 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800/80">
            {otherSessions.length === 0 ? (
              <div className="px-4 py-5 text-xs text-slate-500 text-center">
                Không có thiết bị nào khác đang đăng nhập.
              </div>
            ) : (
              otherSessions.map((sess) => (
                <div
                  key={sess.id}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-900/60 transition"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                      <DeviceIcon type={sess.deviceType} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-100 flex flex-wrap items-center gap-1.5">
                        <span className="truncate">{sess.deviceName}</span>
                        {sess.username && (
                          <span className="px-1.5 py-0.2 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[10px]">
                            @{sess.username}
                          </span>
                        )}
                        <span className="text-[11px] font-normal text-slate-400">
                          • {sess.browser} ({sess.os})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                        <span>{sess.location}</span>
                        <span>•</span>
                        <span>{formatSessionTime(sess.lastSeenAt)}</span>
                        <span>•</span>
                        <span className="font-mono text-slate-500">{sess.ip}</span>
                        <span>•</span>
                        <span className="font-mono text-amber-300/90">{formatRemainingTTL(sess.expiresAt)}</span>
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={() => handleRevokeSession(sess)}
                    disabled={revokingId === sess.id}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 text-[11px] font-semibold text-rose-300 cursor-pointer shrink-0 transition disabled:opacity-50"
                  >
                    {revokingId === sess.id ? 'Đang thu hồi...' : 'Đăng xuất'}
                  </button>
                </div>
              ))
            )}

            <button
              type="button"
              onClick={handleLogoutAllDevices}
              className="w-full px-4 py-3 text-left text-xs font-semibold text-rose-400 hover:bg-rose-500/10 flex items-center justify-between cursor-pointer transition"
            >
              <span>Đăng xuất tất cả thiết bị (Xoay khóa bảo mật & thu hồi mọi token)</span>
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-400" />
            <span>Nhật ký Thao tác Quản trị (Audit Trail)</span>
          </h3>
          <div className="flex items-center gap-2">
            <select
              value={actorFilter}
              onChange={(e) => {
                const v = e.target.value;
                setActorFilter(v);
                loadAudit(v);
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
              title="Lọc nhật ký theo tài khoản thực hiện"
            >
              <option value="">Tất cả tài khoản</option>
              {auditActors.map((a) => (
                <option key={a} value={a}>
                  @{a}
                </option>
              ))}
            </select>
            <button
              onClick={() => loadAudit()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Tải lại</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2">Thời gian</th>
                <th className="py-2">Tài khoản</th>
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
                  <td className="py-2 font-mono text-slate-400 whitespace-nowrap pr-3">
                    {new Date(en.timestamp).toLocaleString('vi-VN')}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 font-mono text-[11px]">
                      @{en.actor || 'admin'}
                    </span>
                  </td>
                  <td className="py-2 font-mono uppercase text-cyan-300 pr-3">{en.category}</td>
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
