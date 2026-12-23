import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Terminal as TerminalIcon,
  RotateCw,
  FolderCode,
  Zap,
  Plus,
  Settings2,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  CornerDownLeft,
  RotateCcw,
  AlertCircle,
  Copy,
  CheckCircle2,
  Play,
} from 'lucide-react';
import { apiFetch, wsUrl } from '../api';
import { TerminalSnippet } from '../types';
import { useFeedback } from './Feedback';

interface OneTimeSetupCmd {
  id: string;
  label: string;
  description: string;
  command: string;
  done: boolean;
}

interface Props {
  initialCwd?: string;
  isActive?: boolean;
}

const quickDirs = [
  '/home/tdat/src',
  '/home/tdat/container',
  '/home/tdat/src/Camera',
  '/home/tdat/src/image-storage-hub',
  '/home/tdat/storage',
  '/etc/cloudflared',
  '/etc/nginx',
];

const colorStyles: Record<string, string> = {
  slate: 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200',
  cyan: 'bg-cyan-950/50 hover:bg-cyan-900/50 border-cyan-500/30 text-cyan-200',
  emerald: 'bg-emerald-950/50 hover:bg-emerald-900/50 border-emerald-500/30 text-emerald-200',
  amber: 'bg-amber-950/50 hover:bg-amber-900/50 border-amber-500/30 text-amber-200',
  rose: 'bg-rose-950/50 hover:bg-rose-900/50 border-rose-500/30 text-rose-200',
  purple: 'bg-purple-950/50 hover:bg-purple-900/50 border-purple-500/30 text-purple-200',
};

const colorDots: { id: TerminalSnippet['color']; label: string; dot: string }[] = [
  { id: 'slate', label: 'Mặc định', dot: 'bg-slate-400' },
  { id: 'cyan', label: 'Xanh dương', dot: 'bg-cyan-400' },
  { id: 'emerald', label: 'Xanh lá', dot: 'bg-emerald-400' },
  { id: 'amber', label: 'Vàng', dot: 'bg-amber-400' },
  { id: 'rose', label: 'Đỏ', dot: 'bg-rose-400' },
  { id: 'purple', label: 'Tím', dot: 'bg-purple-400' },
];

export const TerminalView: React.FC<Props> = ({ initialCwd = '/home/tdat/src', isActive = true }) => {
  const { toast, confirmDialog } = useFeedback();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  const [cwd, setCwd] = useState(initialCwd);
  const [customDirInput, setCustomDirInput] = useState('');
  const [showCustomDir, setShowCustomDir] = useState(false);
  const [connected, setConnected] = useState(false);
  const [sessionId, setSessionId] = useState(1);

  // Saved Quick Commands state (input bar is always visible by default!)
  const [snippets, setSnippets] = useState<TerminalSnippet[]>([]);
  const [setupCmds, setSetupCmds] = useState<OneTimeSetupCmd[]>([]);
  const [setupPopoverOpen, setSetupPopoverOpen] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(false);
  const [manageMode, setManageMode] = useState(false);
  const [formOpen, setFormOpen] = useState(true);
  const [editingId, setEditingId] = useState<string>('');
  const [label, setLabel] = useState('');
  const [command, setCommand] = useState('');
  const [autoEnter, setAutoEnter] = useState(true);
  const [color, setColor] = useState<TerminalSnippet['color']>('cyan');
  const [formErr, setFormErr] = useState('');
  const [saving, setSaving] = useState(false);

  const loadSnippets = async () => {
    try {
      const res = await apiFetch<{ snippets: TerminalSnippet[] }>('/api/terminal/snippets');
      setSnippets(res.snippets || []);
    } catch (e) {
      console.error(e);
    }
  };

  const loadSetupCmds = async () => {
    setCheckingSetup(true);
    try {
      const res = await apiFetch<{ commands: OneTimeSetupCmd[] }>('/api/terminal/setup-commands');
      setSetupCmds(res.commands || []);
    } catch (e) {
      console.error(e);
    } finally {
      setCheckingSetup(false);
    }
  };

  useEffect(() => {
    loadSnippets();
    loadSetupCmds();
  }, []);

  useEffect(() => {
    if (isActive) {
      loadSetupCmds();
    }
  }, [isActive]);

  const runSetupCmd = (cmd: OneTimeSetupCmd) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: `${cmd.command}\n` }));
      termRef.current?.focus();
      setSetupPopoverOpen(false);
      // Re-check status automatically after user completes sudo password prompt
      window.setTimeout(loadSetupCmds, 3500);
      window.setTimeout(loadSetupCmds, 8000);
      window.setTimeout(loadSetupCmds, 14000);
    }
  };

  const pendingSetupCmds = setupCmds.filter((c) => !c.done);
  const doneSetupCmds = setupCmds.filter((c) => c.done);

  useEffect(() => {
    if (initialCwd && initialCwd !== cwd) {
      setCwd(initialCwd);
      setSessionId((s) => s + 1);
    }
  }, [initialCwd]);

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily:
        '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: '#020617',
        foreground: '#e2e8f0',
        cursor: '#22d3ee',
        selectionBackground: 'rgba(34, 211, 238, 0.25)',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;

    const ws = new WebSocket(wsUrl('/api/ws/terminal', { cwd }));
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      fitAddon.fit();
      ws.send(
        JSON.stringify({
          type: 'resize',
          cols: term.cols,
          rows: term.rows,
        })
      );
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else {
        term.write(String(ev.data));
      }
    };

    ws.onclose = () => {
      setConnected(false);
    };

    const disp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const onResize = () => {
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'resize',
            cols: term.cols,
            rows: term.rows,
          })
        );
      }
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      disp.dispose();
      ws.close();
      term.dispose();
    };
  }, [cwd, sessionId]);

  // Refit terminal when quick-command editor opens/closes or when switching back to this tab
  useEffect(() => {
    if (!isActive) return;
    const t = window.setTimeout(() => {
      if (fitRef.current && termRef.current) {
        fitRef.current.fit();
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'resize',
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            })
          );
        }
      }
    }, 60);
    return () => window.clearTimeout(t);
  }, [formOpen, manageMode, snippets.length, isActive]);

  const runSnippet = (s: TerminalSnippet) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      const payload = s.autoEnter ? `${s.command}\n` : s.command;
      wsRef.current.send(JSON.stringify({ type: 'input', data: payload }));
      termRef.current?.focus();
    }
  };

  const openCreateForm = () => {
    setEditingId('');
    setLabel('');
    setCommand('');
    setAutoEnter(true);
    setColor('cyan');
    setFormErr('');
    setFormOpen(true);
  };

  const openEditForm = (s: TerminalSnippet) => {
    setEditingId(s.id);
    setLabel(s.label);
    setCommand(s.command);
    setAutoEnter(s.autoEnter);
    setColor(s.color || 'cyan');
    setFormErr('');
    setFormOpen(true);
  };

  const saveSnippet = async (e: React.FormEvent, alsoRun = false) => {
    e.preventDefault();
    setFormErr('');
    setSaving(true);
    try {
      const res = await apiFetch<{ snippet: TerminalSnippet; snippets: TerminalSnippet[] }>(
        '/api/terminal/snippets',
        {
          method: 'POST',
          body: JSON.stringify({
            id: editingId,
            label,
            command,
            autoEnter,
            color,
          }),
        }
      );
      setSnippets(res.snippets || []);
      setEditingId('');
      setLabel('');
      setCommand('');
      toast.success(editingId ? 'Đã cập nhật lệnh nhanh' : 'Đã lưu lệnh nhanh mới', label);
      if (alsoRun && res.snippet) {
        runSnippet(res.snippet);
      }
    } catch (err: any) {
      setFormErr(err.message || 'Không thể lưu lệnh');
    } finally {
      setSaving(false);
    }
  };

  const deleteSnippet = async (s: TerminalSnippet) => {
    const ok = await confirmDialog({
      title: 'Xóa lệnh nhanh đã lưu',
      target: s.label,
      message: `Câu lệnh "${s.command}" sẽ bị xóa khỏi thanh Lệnh nhanh.`,
      confirmText: 'Xóa lệnh',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ snippets: TerminalSnippet[] }>(
        `/api/terminal/snippets?id=${encodeURIComponent(s.id)}`,
        { method: 'DELETE' }
      );
      setSnippets(res.snippets || []);
      if (editingId === s.id) setFormOpen(false);
      toast.success('Đã xóa lệnh nhanh', s.label);
    } catch (err: any) {
      toast.error('Không thể xóa lệnh nhanh', err.message);
    }
  };

  const moveSnippet = async (id: string, direction: 'left' | 'right') => {
    try {
      const res = await apiFetch<{ snippets: TerminalSnippet[] }>('/api/terminal/snippets', {
        method: 'PUT',
        body: JSON.stringify({ action: 'move', id, direction }),
      });
      setSnippets(res.snippets || []);
    } catch (err) {
      console.error(err);
    }
  };

  const resetDefaults = async () => {
    const ok = await confirmDialog({
      title: 'Khôi phục Lệnh nhanh mặc định',
      message: 'Danh sách lệnh nhanh sẽ trở về 6 lệnh mặc định ban đầu. Các lệnh bạn tự lưu thêm sẽ bị xóa.',
      confirmText: 'Khôi phục mặc định',
      variant: 'warning',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ snippets: TerminalSnippet[] }>('/api/terminal/snippets', {
        method: 'PUT',
        body: JSON.stringify({ action: 'reset' }),
      });
      setSnippets(res.snippets || []);
      setManageMode(false);
      toast.success('Đã khôi phục bộ lệnh nhanh mặc định');
    } catch (err: any) {
      toast.error('Khôi phục thất bại', err.message);
    }
  };

  return (
    <div className="space-y-3">
      {/* Terminal Top Bar */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <TerminalIcon className="w-4 h-4 text-cyan-400" />
            <span className="text-sm font-bold text-white">Linux PTY Web Terminal</span>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full font-mono ${
                connected ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
              }`}
            >
              {connected ? 'CONNECTED' : 'DISCONNECTED'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <FolderCode className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={cwd}
              onChange={(e) => {
                setCwd(e.target.value);
                setSessionId((s) => s + 1);
              }}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs font-mono text-cyan-300 focus:outline-none"
            >
              {!quickDirs.includes(cwd) && <option value={cwd}>{cwd}</option>}
              {quickDirs.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            {!showCustomDir ? (
              <button
                onClick={() => {
                  setCustomDirInput(cwd);
                  setShowCustomDir(true);
                }}
                className="px-2 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                title="Nhập đường dẫn thư mục bất kỳ"
              >
                Nhập đường dẫn
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (customDirInput.trim()) {
                    setCwd(customDirInput.trim());
                    setSessionId((s) => s + 1);
                  }
                  setShowCustomDir(false);
                }}
                className="flex items-center gap-1"
              >
                <input
                  value={customDirInput}
                  onChange={(e) => setCustomDirInput(e.target.value)}
                  placeholder="/duong/dan/thu/muc"
                  className="bg-slate-950 border border-cyan-500/50 rounded-lg px-2.5 py-1 text-xs font-mono text-white w-48 focus:outline-none"
                  autoFocus
                />
                <button
                  type="submit"
                  className="p-1 rounded-lg bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomDir(false)}
                  className="p-1 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </div>
        </div>

        <button
          onClick={() => setSessionId((s) => s + 1)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>Phiên Bash mới</span>
        </button>
      </div>

      {/* Saved Quick Commands Bar */}
      <div className="bg-slate-900/55 border border-slate-800/90 rounded-2xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 flex-1">
            <span className="text-[11px] text-slate-400 flex items-center gap-1 mr-1 font-medium">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              Lệnh nhanh:
            </span>

            {/* Pending One-Time Setup Commands (auto-disappear once succeeded) */}
            {pendingSetupCmds.map((sc) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => runSetupCmd(sc)}
                title={`${sc.description}\nLệnh: ${sc.command}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-mono cursor-pointer transition"
              >
                <AlertCircle className="w-3 h-3 text-amber-400 shrink-0" />
                <span>{sc.label}</span>
                <span className="text-[9px] px-1 rounded bg-amber-500/25 text-amber-200 font-sans">1 lần</span>
              </button>
            ))}

            {/* Small "!" archive button holding completed one-time commands in case of future errors */}
            {doneSetupCmds.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setSetupPopoverOpen((v) => !v);
                    if (!setupPopoverOpen) loadSetupCmds();
                  }}
                  title="Xem lại các lệnh thiết lập 1 lần đã hoàn tất (dùng để chạy lại nếu gặp lỗi)"
                  className={`w-6 h-6 rounded-lg border flex items-center justify-center cursor-pointer transition ${
                    setupPopoverOpen
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700/90 text-amber-300/90 hover:text-amber-200'
                  }`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </button>

                {setupPopoverOpen && (
                  <div className="absolute left-0 top-8 z-40 w-[340px] sm:w-[420px] bg-slate-950 border border-slate-700 rounded-xl shadow-2xl p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Lệnh thiết lập 1 lần đã hoàn tất ({doneSetupCmds.length})</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={loadSetupCmds}
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                          title="Kiểm tra lại trạng thái"
                        >
                          <RotateCw className={`w-3 h-3 ${checkingSetup ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSetupPopoverOpen(false)}
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
                      {doneSetupCmds.map((sc) => (
                        <div
                          key={sc.id}
                          className="bg-slate-900/90 border border-slate-800 rounded-lg p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-emerald-300">{sc.label}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(sc.command);
                                  toast.success('Đã sao chép lệnh', sc.label);
                                }}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                                title="Sao chép lệnh"
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => runSetupCmd(sc)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/35 text-cyan-200 text-[10px] font-semibold cursor-pointer"
                                title="Chạy lại lệnh này nếu bị lỗi"
                              >
                                <Play className="w-2.5 h-2.5" />
                                <span>Chạy lại</span>
                              </button>
                            </div>
                          </div>
                          <p className="text-[11px] text-slate-400 leading-snug">{sc.description}</p>
                          <pre className="text-[10px] font-mono text-slate-300 bg-slate-950 border border-slate-800/80 rounded p-1.5 overflow-x-auto whitespace-pre-wrap break-all">
                            {sc.command}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {snippets.map((q, idx) => {
              const style = colorStyles[q.color] || colorStyles.slate;
              return (
                <div
                  key={q.id}
                  className={`inline-flex items-center rounded-lg border text-[11px] font-mono transition ${style}`}
                >
                  {manageMode && idx > 0 && (
                    <button
                      type="button"
                      onClick={() => moveSnippet(q.id, 'left')}
                      className="px-1 py-1 text-slate-400 hover:text-white cursor-pointer"
                      title="Đẩy sang trái"
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => (manageMode ? openEditForm(q) : runSnippet(q))}
                    title={
                      manageMode
                        ? `Bấm để sửa: ${q.command}`
                        : `${q.command}${q.autoEnter ? ' (Chạy ngay)' : ' (Chỉ điền lệnh, không Enter)'}`
                    }
                    className="px-2.5 py-1 flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>{q.label}</span>
                    {!q.autoEnter && (
                      <span
                        className="text-[9px] px-1 rounded bg-slate-800/90 text-slate-400 font-sans"
                        title="Chỉ dán vào dòng lệnh để sửa thêm trước khi nhấn Enter"
                      >
                        điền
                      </span>
                    )}
                  </button>

                  {manageMode && (
                    <div className="flex items-center pr-1 gap-0.5 border-l border-slate-700/60 pl-1">
                      <button
                        type="button"
                        onClick={() => openEditForm(q)}
                        className="p-0.5 text-cyan-300 hover:text-white cursor-pointer"
                        title="Sửa lệnh này"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSnippet(q)}
                        className="p-0.5 text-rose-400 hover:text-rose-200 cursor-pointer"
                        title="Xóa lệnh này"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                      {idx < snippets.length - 1 && (
                        <button
                          type="button"
                          onClick={() => moveSnippet(q.id, 'right')}
                          className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                          title="Đẩy sang phải"
                        >
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {snippets.length === 0 && (
              <span className="text-xs text-slate-500 italic">
                Chưa có lệnh nhanh nào — nhấn "+ Lưu lệnh mới" để tạo.
              </span>
            )}
          </div>

          {/* Action Buttons: Toggle Input & Manage */}
          <div className="flex items-center gap-1.5 shrink-0">
            {!formOpen && (
              <button
                type="button"
                onClick={openCreateForm}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-300 text-xs font-medium cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Hiện ô nhập lệnh</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setManageMode((m) => !m)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition ${
                manageMode
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-300 font-semibold'
                  : 'bg-slate-800/80 hover:bg-slate-800 border-slate-700 text-slate-300'
              }`}
              title="Sửa, xóa hoặc sắp xếp lại thứ tự các lệnh nhanh"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>{manageMode ? 'Xong' : 'Sửa / Xóa'}</span>
            </button>

            {manageMode && (
              <button
                type="button"
                onClick={resetDefaults}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                title="Khôi phục bộ lệnh mặc định"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Mặc định</span>
              </button>
            )}
          </div>
        </div>

        {/* Always-Visible Custom Quick Command Input Bar */}
        {formOpen && (
          <form
            onSubmit={(e) => saveSnippet(e, false)}
            className="bg-slate-950/90 border border-cyan-500/30 rounded-xl p-3 space-y-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Tên nút (VD: Log Camera)"
                className="w-full sm:w-48 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-400"
              />

              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="Nhập câu lệnh muốn lưu vào Lệnh nhanh (VD: docker logs --tail 50 camera-v3)"
                className="flex-1 min-w-[240px] px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-cyan-200 focus:outline-none focus:border-cyan-400"
              />

              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={autoEnter}
                  onChange={(e) => setAutoEnter(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span className="flex items-center gap-1 whitespace-nowrap">
                  <CornerDownLeft className="w-3 h-3 text-cyan-400" />
                  Tự Enter
                </span>
              </label>

              <div className="flex items-center gap-1">
                {colorDots.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setColor(c.id)}
                    title={c.label}
                    className={`w-4 h-4 rounded-full flex items-center justify-center border cursor-pointer ${
                      color === c.id ? 'border-white scale-110' : 'border-transparent opacity-60 hover:opacity-100'
                    }`}
                  >
                    <span className={`w-3 h-3 rounded-full ${c.dot}`} />
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 ml-auto">
                {editingId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId('');
                      setLabel('');
                      setCommand('');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    Hủy sửa
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={(e) => saveSnippet(e as any, true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/35 text-xs font-semibold text-emerald-300 cursor-pointer whitespace-nowrap"
                >
                  ▶ Lưu & Chạy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-xs font-bold text-slate-950 cursor-pointer whitespace-nowrap"
                >
                  {editingId ? '✓ Cập nhật' : '+ Lưu vào Lệnh nhanh'}
                </button>
              </div>
            </div>
            {formErr && <div className="text-xs text-rose-400">{formErr}</div>}
          </form>
        )}
      </div>

      {/* Xterm Viewport */}
      <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3 shadow-2xl">
        <div ref={containerRef} className="w-full h-[62vh]" />
      </div>
    </div>
  );
};
