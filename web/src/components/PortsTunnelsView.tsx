import React, { useState, useEffect } from 'react';
import {
  Globe,
  Radio,
  Search,
  RefreshCw,
  Shield,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Send,
  Server,
  Plus,
  RotateCw,
  Trash2,
  Pencil,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { PortEntry, ConnectionSummary, ProbeResult, TunnelsOverview, CloudflaredOriginRequest } from '../types';
import { apiFetch } from '../api';
import { useFeedback } from './Feedback';

export const PortsTunnelsView: React.FC<{ initialMode?: 'ports' | 'tunnels' }> = ({
  initialMode = 'ports',
}) => {
  const { toast, confirmDialog } = useFeedback();
  const [mode, setMode] = useState<'ports' | 'tunnels'>(initialMode);
  const [ports, setPorts] = useState<PortEntry[]>([]);
  const [summary, setSummary] = useState<ConnectionSummary | null>(null);
  const [tunnelsData, setTunnelsData] = useState<TunnelsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'public' | 'local'>('all');

  // Cloudflare add/edit route state
  const [cfHostname, setCfHostname] = useState('');
  const [cfProtocol, setCfProtocol] = useState<'http' | 'https' | 'tcp'>('http');
  const [cfHost, setCfHost] = useState('');
  const [cfPort, setCfPort] = useState('');
  const [cfAutoRestart, setCfAutoRestart] = useState(true);
  const [cfShowAdv, setCfShowAdv] = useState(false);
  const [cfHttpHostHeader, setCfHttpHostHeader] = useState('');
  const [cfOriginServerName, setCfOriginServerName] = useState('');
  const [cfConnectTimeout, setCfConnectTimeout] = useState('');
  const [cfNoTLSVerify, setCfNoTLSVerify] = useState(false);
  const [cfHttp2Origin, setCfHttp2Origin] = useState(false);
  const [cfDisableChunked, setCfDisableChunked] = useState(false);
  const [cfSaving, setCfSaving] = useState(false);
  const [cfRestarting, setCfRestarting] = useState(false);

  const hasAdvConfig = Boolean(
    cfHost.trim() ||
      cfHttpHostHeader.trim() ||
      cfOriginServerName.trim() ||
      cfConnectTimeout.trim() ||
      cfNoTLSVerify ||
      cfHttp2Origin ||
      cfDisableChunked
  );

  const resetAdvConfig = () => {
    setCfHost('');
    setCfHttpHostHeader('');
    setCfOriginServerName('');
    setCfConnectTimeout('');
    setCfNoTLSVerify(false);
    setCfHttp2Origin(false);
    setCfDisableChunked(false);
  };

  // Interactive Port / HTTP tester
  const [probeTarget, setProbeTarget] = useState('127.0.0.1:5004');
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [pRes, tRes] = await Promise.all([
        apiFetch<{ ports: PortEntry[]; summary: ConnectionSummary }>('/api/ports'),
        apiFetch<TunnelsOverview>('/api/tunnels'),
      ]);
      setPorts(pRes.ports || []);
      setSummary(pRes.summary);
      setTunnelsData(tRes);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const runProbe = async (targetOverride?: string) => {
    const t = targetOverride ?? probeTarget;
    if (!t.trim()) return;
    if (targetOverride) setProbeTarget(targetOverride);
    setProbing(true);
    try {
      const res = await apiFetch<ProbeResult>('/api/ports/probe', {
        method: 'POST',
        body: JSON.stringify({ target: t }),
      });
      setProbeResult(res);
    } catch (e: any) {
      toast.error('Kiểm tra kết nối thất bại', e.message);
    } finally {
      setProbing(false);
    }
  };

  const saveCloudflaredRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    const portNum = parseInt(cfPort, 10);
    if (!cfHostname.trim() || !portNum || portNum < 1 || portNum > 65535) {
      toast.warning('Thiếu thông tin', 'Vui lòng nhập tên miền (VD: app.tdat.site) và cổng hợp lệ (1–65535).');
      return;
    }
    setCfSaving(true);
    try {
      const originRequest: CloudflaredOriginRequest = {};
      if (cfHttpHostHeader.trim()) originRequest.httpHostHeader = cfHttpHostHeader.trim();
      if (cfOriginServerName.trim()) originRequest.originServerName = cfOriginServerName.trim();
      if (cfConnectTimeout.trim()) originRequest.connectTimeout = cfConnectTimeout.trim();
      if (cfNoTLSVerify) originRequest.noTLSVerify = true;
      if (cfHttp2Origin) originRequest.http2Origin = true;
      if (cfDisableChunked) originRequest.disableChunkedEncoding = true;

      const res = await apiFetch<{
        service: string;
        restarted: boolean;
        needsSudo: boolean;
        restartMessage?: string;
        overview: TunnelsOverview;
      }>('/api/tunnels/cloudflared/route', {
        method: 'POST',
        body: JSON.stringify({
          hostname: cfHostname.trim(),
          protocol: cfProtocol,
          host: cfHost.trim(),
          port: portNum,
          originRequest: Object.keys(originRequest).length > 0 ? originRequest : undefined,
          restart: cfAutoRestart,
        }),
      });
      if (res.overview) setTunnelsData(res.overview);
      setCfHostname('');
      setCfPort('');
      resetAdvConfig();
      setCfShowAdv(false);
      if (cfAutoRestart && !res.restarted && res.restartMessage) {
        toast.warning(`Đã lưu ${cfHostname.trim()} → ${res.service}`, res.restartMessage);
      } else {
        toast.success(
          `Đã lưu ${cfHostname.trim()} → ${res.service}`,
          res.restarted ? 'Đã tự động khởi động lại cloudflared.service!' : 'Đã ghi vào /etc/cloudflared/config.yml'
        );
      }
    } catch (err: any) {
      toast.error('Không thể lưu cấu hình Cloudflare', err.message);
    } finally {
      setCfSaving(false);
    }
  };

  const deleteCloudflaredRoute = async (hostname: string) => {
    const ok = await confirmDialog({
      title: 'Xóa Domain khỏi Cloudflare Tunnel',
      target: hostname,
      message: 'Tên miền này sẽ bị gỡ khỏi /etc/cloudflared/config.yml (có sao lưu bản .bak trong data/).',
      confirmText: 'Xóa Domain',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{
        restarted: boolean;
        restartMessage?: string;
        overview: TunnelsOverview;
      }>(`/api/tunnels/cloudflared/route?hostname=${encodeURIComponent(hostname)}&restart=${cfAutoRestart}`, {
        method: 'DELETE',
      });
      if (res.overview) setTunnelsData(res.overview);
      if (cfAutoRestart && !res.restarted && res.restartMessage) {
        toast.warning(`Đã xóa ${hostname}`, res.restartMessage);
      } else {
        toast.success(`Đã xóa ${hostname}`, res.restarted ? 'Đã khởi động lại cloudflared!' : '');
      }
    } catch (err: any) {
      toast.error(`Không thể xóa ${hostname}`, err.message);
    }
  };

  const restartCloudflared = async () => {
    setCfRestarting(true);
    try {
      const res = await apiFetch<{ restarted: boolean; needsSudo: boolean; message: string }>(
        '/api/tunnels/cloudflared/restart',
        { method: 'POST' }
      );
      if (res.restarted) {
        toast.success('Đã gửi lệnh Restart Cloudflared', res.message);
        window.setTimeout(() => {
          loadData();
        }, 4500);
      } else {
        toast.warning('Cần quyền Root để Restart Cloudflared', res.message);
      }
    } catch (err: any) {
      toast.error('Restart Cloudflared thất bại', err.message);
    } finally {
      setCfRestarting(false);
    }
  };

  const filteredPorts = ports.filter((p) => {
    if (scopeFilter === 'public' && p.scope !== 'public') return false;
    if (scopeFilter === 'local' && p.scope !== 'local') return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        String(p.port).includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.process?.toLowerCase().includes(q) ||
        p.appName?.toLowerCase().includes(q) ||
        p.publicDomain?.toLowerCase().includes(q) ||
        p.localAddr.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Header Switcher */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
          <button
            onClick={() => setMode('ports')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition ${
              mode === 'ports' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Bảng Port & Socket Hệ thống ({ports.length})</span>
          </button>
          <button
            onClick={() => setMode('tunnels')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition ${
              mode === 'tunnels' ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Cloudflare Tunnel, FRP & Nginx ({tunnelsData?.cloudflared?.length ?? 0})</span>
          </button>
        </div>

        <button
          onClick={loadData}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Quét lại</span>
        </button>
      </div>

      {/* Interactive TCP / HTTP Endpoint Tester */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <span className="text-xs font-semibold text-slate-300">Kiểm tra kết nối Port / URL:</span>
          <input
            value={probeTarget}
            onChange={(e) => setProbeTarget(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && runProbe()}
            placeholder="VD: 5004, 127.0.0.1:5432, https://coffee.tdat.site"
            className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500 w-72"
          />
          <button
            disabled={probing}
            onClick={() => runProbe()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/30 text-cyan-300 text-xs font-medium cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{probing ? 'Đang thử...' : 'Test Ping / HTTP'}</span>
          </button>
        </div>

        {probeResult && (
          <div
            className={`flex items-center gap-2.5 px-3.5 py-1.5 rounded-xl border text-xs font-mono ${
              probeResult.reachable
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            {probeResult.reachable ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
            <span>{probeResult.target}</span>
            <span>• {probeResult.latencyMs}ms</span>
            {probeResult.httpStatus && <span>• HTTP {probeResult.httpStatus}</span>}
            {probeResult.error && <span>• {probeResult.error}</span>}
          </div>
        )}
      </div>

      {mode === 'ports' ? (
        <div className="space-y-4">
          {/* TCP State Pills */}
          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">Listening TCP</div>
                <div className="text-lg font-bold text-cyan-400 font-mono">{summary.listeningTcp}</div>
              </div>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">Bound UDP</div>
                <div className="text-lg font-bold text-purple-400 font-mono">{summary.listeningUdp}</div>
              </div>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">Mở công khai (0.0.0.0)</div>
                <div className="text-lg font-bold text-amber-400 font-mono">{summary.publicPorts}</div>
              </div>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">Nội bộ (127.0.0.1)</div>
                <div className="text-lg font-bold text-emerald-400 font-mono">{summary.localOnlyPorts}</div>
              </div>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">TCP ESTABLISHED</div>
                <div className="text-lg font-bold text-slate-100 font-mono">
                  {summary.tcpStates?.ESTABLISHED ?? 0}
                </div>
              </div>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">TCP TIME_WAIT</div>
                <div className="text-lg font-bold text-slate-400 font-mono">
                  {summary.tcpStates?.TIME_WAIT ?? 0}
                </div>
              </div>
            </div>
          )}

          {/* Filter & Ports Table */}
          <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm số port, tên ứng dụng, domain, tiến trình..."
                  className="pl-9 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-cyan-500 w-72"
                />
              </div>

              <div className="flex rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-xs">
                {[
                  { id: 'all', label: 'Tất cả' },
                  { id: 'public', label: 'Public (0.0.0.0)' },
                  { id: 'local', label: 'Localhost (127.0.0.1)' },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setScopeFilter(f.id as any)}
                    className={`px-3 py-1 rounded-lg cursor-pointer ${
                      scopeFilter === f.id ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2.5">Port</th>
                    <th className="py-2.5">Giao thức</th>
                    <th className="py-2.5">Địa chỉ Bind</th>
                    <th className="py-2.5">Phạm vi</th>
                    <th className="py-2.5">Ứng dụng / Dịch vụ</th>
                    <th className="py-2.5">Tiến trình (PID)</th>
                    <th className="py-2.5">Public Tunnel Domain</th>
                    <th className="py-2.5 text-right">Kiểm tra</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredPorts.map((p, idx) => (
                    <tr key={`${p.protocol}-${p.localAddr}-${p.port}-${idx}`} className="hover:bg-slate-800/30">
                      <td className="py-2.5 font-mono font-bold text-cyan-300 text-sm">:{p.port}</td>
                      <td className="py-2.5 font-mono uppercase text-slate-300">{p.protocol}</td>
                      <td className="py-2.5 font-mono text-slate-400">{p.localAddr}</td>
                      <td className="py-2.5">
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                            p.scope === 'public'
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {p.scope === 'public' ? '0.0.0.0 Public' : 'Localhost'}
                        </span>
                      </td>
                      <td className="py-2.5 font-semibold text-slate-100">{p.appName || '--'}</td>
                      <td className="py-2.5 font-mono text-slate-400" title={p.command}>
                        {p.process ? `${p.process} (${p.pid})` : <span className="text-slate-600">root/system</span>}
                      </td>
                      <td className="py-2.5">
                        {p.publicDomain ? (
                          <a
                            href={`https://${p.publicDomain.split(',')[0].trim()}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-indigo-300 hover:underline"
                          >
                            <Globe className="w-3 h-3" />
                            <span>{p.publicDomain}</span>
                          </a>
                        ) : (
                          <span className="text-slate-600">--</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        {p.protocol.startsWith('tcp') && (
                          <button
                            onClick={() => runProbe(`127.0.0.1:${p.port}`)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            Probe
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Cloudflare Tunnel, FRP & Nginx Gateway View */
        <div className="space-y-5">
          {/* Cloudflare Tunnel Table */}
          <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Globe className="w-4 h-4 text-indigo-400" />
                  <span>
                    Cloudflare Tunnel Ingress — Tunnel:{' '}
                    <code className="text-indigo-300">{tunnelsData?.tunnelName || 'proxypal'}</code>
                  </span>
                </h3>
                <p className="text-xs text-slate-400">
                  Quản lý trực tiếp <code>/etc/cloudflared/config.yml</code> (tự kiểm tra hợp lệ & sao lưu trước khi ghi)
                </p>
              </div>

              <button
                type="button"
                disabled={cfRestarting}
                onClick={restartCloudflared}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RotateCw className={`w-3.5 h-3.5 ${cfRestarting ? 'animate-spin' : ''}`} />
                <span>{cfRestarting ? 'Đang khởi động lại...' : 'Restart Cloudflared'}</span>
              </button>
            </div>

            {/* Add / Update Domain & Port Form */}
            <form
              onSubmit={saveCloudflaredRoute}
              className="bg-slate-950/85 border border-indigo-500/30 rounded-xl p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={cfHostname}
                  onChange={(e) => setCfHostname(e.target.value)}
                  placeholder="Tên miền (VD: panel.tdat.site)"
                  className="flex-1 min-w-[200px] px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-white focus:outline-none focus:border-indigo-400"
                />
                <select
                  value={cfProtocol}
                  onChange={(e) => setCfProtocol(e.target.value as any)}
                  className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-cyan-300 focus:outline-none"
                >
                  <option value="http">http://{cfHost.trim() || 'localhost'}:</option>
                  <option value="https">https://{cfHost.trim() || 'localhost'}:</option>
                  <option value="tcp">tcp://{cfHost.trim() || 'localhost'}:</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={cfPort}
                  onChange={(e) => setCfPort(e.target.value)}
                  placeholder="Port (VD: 9090)"
                  className="w-32 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-cyan-200 focus:outline-none focus:border-indigo-400"
                />
                <button
                  type="button"
                  onClick={() => setCfShowAdv((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${
                    cfShowAdv || hasAdvConfig
                      ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                  title="Tùy chọn nâng cao (originRequest: httpHostHeader, noTLSVerify, SNI, timeout...)"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Nâng cao</span>
                  {hasAdvConfig && <span className="w-1.5 h-1.5 rounded-full bg-cyan-400" />}
                  {cfShowAdv ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-1">
                  <input
                    type="checkbox"
                    checked={cfAutoRestart}
                    onChange={(e) => setCfAutoRestart(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>Tự Restart</span>
                </label>
                <button
                  type="submit"
                  disabled={cfSaving}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{cfSaving ? 'Đang lưu...' : 'Thêm / Cập nhật'}</span>
                </button>
              </div>

              {cfShowAdv && (
                <div className="pt-2.5 border-t border-slate-800/90 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-cyan-300">
                      Cấu hình nâng cao (tùy chọn — để trống nếu chỉ cần Domain + Port)
                    </span>
                    {hasAdvConfig && (
                      <button
                        type="button"
                        onClick={resetAdvConfig}
                        className="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
                      >
                        Xóa cấu hình nâng cao
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        HTTP Host Header (fix lỗi 403 / DNS Rebinding)
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          value={cfHttpHostHeader}
                          onChange={(e) => setCfHttpHostHeader(e.target.value)}
                          placeholder={cfPort ? `VD: localhost:${cfPort}` : 'VD: localhost:3080'}
                          className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-xs text-white focus:outline-none focus:border-cyan-500"
                        />
                        {cfPort && (
                          <button
                            type="button"
                            onClick={() => setCfHttpHostHeader(`localhost:${cfPort}`)}
                            className="px-2 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 text-[10px] font-mono shrink-0 cursor-pointer"
                            title="Điền nhanh localhost:<port>"
                          >
                            localhost:{cfPort}
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Target Host (mặc định: localhost)
                      </label>
                      <input
                        value={cfHost}
                        onChange={(e) => setCfHost(e.target.value)}
                        placeholder="localhost hoặc IP LAN (VD: 192.168.1.50)"
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-xs text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Origin Server Name (SNI cho HTTPS)
                      </label>
                      <input
                        value={cfOriginServerName}
                        onChange={(e) => setCfOriginServerName(e.target.value)}
                        placeholder="VD: internal.local"
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-xs text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Connect Timeout (VD: 30s)
                      </label>
                      <input
                        value={cfConnectTimeout}
                        onChange={(e) => setCfConnectTimeout(e.target.value)}
                        placeholder="30s"
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-xs text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-0.5 text-[11px] text-slate-300">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfNoTLSVerify}
                        onChange={(e) => setCfNoTLSVerify(e.target.checked)}
                        className="accent-cyan-500"
                      />
                      <span>Bỏ qua xác thực TLS (<code>noTLSVerify</code>)</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfHttp2Origin}
                        onChange={(e) => setCfHttp2Origin(e.target.checked)}
                        className="accent-cyan-500"
                      />
                      <span>HTTP/2 Origin (<code>http2Origin</code>)</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfDisableChunked}
                        onChange={(e) => setCfDisableChunked(e.target.checked)}
                        className="accent-cyan-500"
                      />
                      <span>Tắt Chunked Encoding (<code>disableChunkedEncoding</code>)</span>
                    </label>
                  </div>
                </div>
              )}
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {tunnelsData?.cloudflared?.map((rt) => (
                <div
                  key={rt.hostname}
                  className="bg-slate-950/75 border border-slate-800 rounded-xl p-3.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full ${rt.healthy ? 'bg-emerald-400' : 'bg-rose-500'}`}
                      />
                      <a
                        href={`https://${rt.hostname}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-bold text-indigo-300 hover:underline flex items-center gap-1 truncate"
                      >
                        <span>{rt.hostname}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </div>
                    <div className="text-xs font-mono text-slate-400 mt-1">
                      → {rt.service}{' '}
                      {rt.appName && (
                        <span className="text-cyan-300 font-sans font-medium">({rt.appName})</span>
                      )}
                    </div>
                    {rt.originRequest && (
                      <div className="flex flex-wrap items-center gap-1 mt-1.5">
                        {rt.originRequest.httpHostHeader && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/12 border border-cyan-500/30 text-[10px] font-mono text-cyan-300">
                            Host: {rt.originRequest.httpHostHeader}
                          </span>
                        )}
                        {rt.originRequest.noTLSVerify && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-[10px] font-mono text-amber-300">
                            noTLSVerify
                          </span>
                        )}
                        {rt.originRequest.originServerName && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/12 border border-indigo-500/30 text-[10px] font-mono text-indigo-300">
                            SNI: {rt.originRequest.originServerName}
                          </span>
                        )}
                        {rt.originRequest.http2Origin && (
                          <span className="px-1.5 py-0.5 rounded bg-purple-500/12 border border-purple-500/30 text-[10px] font-mono text-purple-300">
                            HTTP/2
                          </span>
                        )}
                        {rt.originRequest.connectTimeout && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300">
                            timeout: {rt.originRequest.connectTimeout}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right font-mono text-xs">
                      {rt.healthy ? (
                        <div>
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-semibold">
                            ONLINE {rt.latencyMs}ms
                          </span>
                          {rt.httpStatus ? (
                            <div className="text-[11px] text-slate-400 mt-1">HTTP {rt.httpStatus}</div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400">
                          OFFLINE
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCfHostname(rt.hostname);
                        setCfProtocol((rt.protocol as any) || 'http');
                        setCfHost(rt.localHost && rt.localHost !== 'localhost' ? rt.localHost : '');
                        setCfPort(rt.localPort ? String(rt.localPort) : '');
                        const o = rt.originRequest;
                        setCfHttpHostHeader(o?.httpHostHeader || '');
                        setCfOriginServerName(o?.originServerName || '');
                        setCfConnectTimeout(o?.connectTimeout || '');
                        setCfNoTLSVerify(Boolean(o?.noTLSVerify));
                        setCfHttp2Origin(Boolean(o?.http2Origin));
                        setCfDisableChunked(Boolean(o?.disableChunkedEncoding));
                        setCfShowAdv(Boolean(o || (rt.localHost && rt.localHost !== 'localhost')));
                      }}
                      className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      title="Sửa cấu hình của domain này"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteCloudflaredRoute(rt.hostname)}
                      className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                      title="Xóa domain khỏi config.yml"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* FRP Proxies & Nginx Sites */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Shield className="w-4 h-4 text-amber-400" />
                <span>FRP Client Proxies (frpc.toml)</span>
              </h3>
              {tunnelsData?.frpProxies?.map((fp) => (
                <div
                  key={fp.name}
                  className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 flex items-center justify-between text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-100">
                      {fp.name} <span className="font-mono text-amber-300 uppercase">[{fp.type}]</span>
                    </div>
                    <div className="font-mono text-slate-400 mt-1">
                      {fp.localIp}:{fp.localPort} ⇄ {fp.serverAddr}:{fp.remotePort} (control :{fp.serverPort})
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full font-mono ${
                      fp.healthy ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
                    }`}
                  >
                    {fp.healthy ? `Local OK (${fp.latencyMs}ms)` : 'Local Down'}
                  </span>
                </div>
              ))}
              {tunnelsData?.frpLogTail && (
                <div>
                  <div className="text-[11px] text-slate-400 mb-1">Nhật ký frpc.log gần nhất:</div>
                  <pre className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-slate-400 max-h-36 overflow-auto whitespace-pre-wrap">
                    {tunnelsData.frpLogTail}
                  </pre>
                </div>
              )}
            </div>

            <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Server className="w-4 h-4 text-emerald-400" />
                <span>Nginx Virtual Hosts (/etc/nginx/sites-enabled)</span>
              </h3>
              {tunnelsData?.nginxSites?.map((ns) => (
                <div key={ns.path} className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="font-bold text-slate-100">{ns.name}</span>
                    <span className="font-mono text-slate-500">{ns.path}</span>
                  </div>
                  <div className="text-slate-300 font-mono">
                    listen: {ns.listens?.join(', ') || '80'} • server_name: {ns.serverName || '_'}
                  </div>
                  {ns.root && <div className="text-slate-400 font-mono">root: {ns.root}</div>}
                  {ns.proxyPass?.length > 0 && (
                    <div className="text-cyan-300 font-mono">proxy_pass: {ns.proxyPass.join(', ')}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
