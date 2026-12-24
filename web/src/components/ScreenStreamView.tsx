import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Monitor,
  MousePointer,
  Eye,
  Maximize2,
  Minimize2,
  Camera,
  Power,
  RotateCw,
  Keyboard,
  Send,
  EyeOff,
  Sun,
  Lock,
  CornerDownLeft,
  Sliders,
  Users,
  Gauge,
  Wifi,
  ChevronUp,
  ChevronDown,
  Command,
  Cpu,
  Check,
  Download,
  Copy,
  X,
} from 'lucide-react';
import { wsUrl, formatBytes, screenPrefsKey as PREFS_KEY } from '../api';
import { ScreenStreamMeta } from '../types';
import { useFeedback } from './Feedback';


interface SavedScreenPrefs {
  enabled?: boolean;
  interactive?: boolean;
  fps?: number;
  quality?: number;
  scale?: number;
  cursor?: boolean;
  fitMode?: 'fit' | 'actual';
}

function loadSavedPrefs(): SavedScreenPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs(patch: SavedScreenPrefs) {
  try {
    const cur = loadSavedPrefs();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...cur, ...patch }));
  } catch {}
}

// Complete deterministic mapping from Browser KeyboardEvent.code to Linux evdev keycode (<linux/input-event-codes.h>)
const CODE_TO_EVDEV: Record<string, number> = {
  Escape: 1,
  Digit1: 2,
  Digit2: 3,
  Digit3: 4,
  Digit4: 5,
  Digit5: 6,
  Digit6: 7,
  Digit7: 8,
  Digit8: 9,
  Digit9: 10,
  Digit0: 11,
  Minus: 12,
  Equal: 13,
  Backspace: 14,
  Tab: 15,
  KeyQ: 16,
  KeyW: 17,
  KeyE: 18,
  KeyR: 19,
  KeyT: 20,
  KeyY: 21,
  KeyU: 22,
  KeyI: 23,
  KeyO: 24,
  KeyP: 25,
  BracketLeft: 26,
  BracketRight: 27,
  Enter: 28,
  ControlLeft: 29,
  KeyA: 30,
  KeyS: 31,
  KeyD: 32,
  KeyF: 33,
  KeyG: 34,
  KeyH: 35,
  KeyJ: 36,
  KeyK: 37,
  KeyL: 38,
  Semicolon: 39,
  Quote: 40,
  Backquote: 41,
  ShiftLeft: 42,
  Backslash: 43,
  KeyZ: 44,
  KeyX: 45,
  KeyC: 46,
  KeyV: 47,
  KeyB: 48,
  KeyN: 49,
  KeyM: 50,
  Comma: 51,
  Period: 52,
  Slash: 53,
  ShiftRight: 54,
  NumpadMultiply: 55,
  AltLeft: 56,
  Space: 57,
  CapsLock: 58,
  F1: 59,
  F2: 60,
  F3: 61,
  F4: 62,
  F5: 63,
  F6: 64,
  F7: 65,
  F8: 66,
  F9: 67,
  F10: 68,
  NumLock: 69,
  ScrollLock: 70,
  Numpad7: 71,
  Numpad8: 72,
  Numpad9: 73,
  NumpadSubtract: 74,
  Numpad4: 75,
  Numpad5: 76,
  Numpad6: 77,
  NumpadAdd: 78,
  Numpad1: 79,
  Numpad2: 80,
  Numpad3: 81,
  Numpad0: 82,
  NumpadDecimal: 83,
  IntlBackslash: 86,
  F11: 87,
  F12: 88,
  NumpadEnter: 96,
  ControlRight: 97,
  NumpadDivide: 98,
  PrintScreen: 99,
  AltRight: 100,
  Home: 102,
  ArrowUp: 103,
  PageUp: 104,
  ArrowLeft: 105,
  ArrowRight: 106,
  End: 107,
  ArrowDown: 108,
  PageDown: 109,
  Insert: 110,
  Delete: 111,
  Pause: 119,
  MetaLeft: 125,
  OSLeft: 125,
  MetaRight: 126,
  OSRight: 126,
  ContextMenu: 127,
};

interface MacroButton {
  label: string;
  title: string;
  evdevs: number[];
  accent?: string;
}

const SYSTEM_MACROS: MacroButton[] = [
  { label: 'Super', title: 'Mở GNOME Activities Overview', evdevs: [125], accent: 'text-cyan-300 border-cyan-500/30 bg-cyan-950/50 hover:bg-cyan-900/60' },
  { label: 'Alt+Tab', title: 'Chuyển nhanh cửa sổ đang mở', evdevs: [56, 15] },
  { label: 'Ctrl+Alt+T', title: 'Mở cửa sổ Terminal trên màn hình Server', evdevs: [29, 56, 20], accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-950/50 hover:bg-emerald-900/60' },
  { label: 'Esc', title: 'Phím Escape', evdevs: [1] },
  { label: 'Tab', title: 'Phím Tab', evdevs: [15] },
  { label: 'Enter', title: 'Phím Enter', evdevs: [28] },
  { label: 'Ctrl+C', title: 'Sao chép / Ngắt lệnh', evdevs: [29, 46] },
  { label: 'Ctrl+V', title: 'Dán từ Clipboard Server', evdevs: [29, 47] },
  { label: 'Ctrl+A', title: 'Chọn tất cả', evdevs: [29, 30] },
  { label: 'Alt+F4', title: 'Đóng cửa sổ hiện tại', evdevs: [56, 62], accent: 'text-rose-300 border-rose-500/30 bg-rose-950/50 hover:bg-rose-900/60' },
  { label: 'Super+L', title: 'Khóa màn hình Server', evdevs: [125, 38], accent: 'text-amber-300 border-amber-500/30 bg-amber-950/50 hover:bg-amber-900/60' },
];

interface Props {
  isActive?: boolean;
  canControl?: boolean;
  onStreamStateChange?: (enabled: boolean) => void;
}

export const ScreenStreamView: React.FC<Props> = ({ isActive = true, canControl = true, onStreamStateChange }) => {
  const { toast } = useFeedback();
  const initialPrefs = useRef<SavedScreenPrefs>(loadSavedPrefs()).current;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Per-device persisted Stream ON/OFF state (stored locally in this browser's localStorage — independent across devices!)
  const [streamEnabled, setStreamEnabled] = useState<boolean>(initialPrefs.enabled ?? false);

  const [connected, setConnected] = useState(false);
  const [sessionId, setSessionId] = useState(1);
  const [streamErr, setStreamErr] = useState('');

  // Compact UI panels (floating popovers)
  const [openMenu, setOpenMenu] = useState<'none' | 'macros' | 'quality'>('none');
  const [barCollapsed, setBarCollapsed] = useState(false);

  // Persisted control & quality preferences
  const [interactive, setInteractive] = useState<boolean>(canControl ? (initialPrefs.interactive ?? true) : false);
  useEffect(() => {
    if (!canControl) setInteractive(false);
  }, [canControl]);
  const [kbdFocused, setKbdFocused] = useState(false);
  const [touchRightClick, setTouchRightClick] = useState(false);
  const [fitMode, setFitMode] = useState<'fit' | 'actual'>(initialPrefs.fitMode ?? 'fit');
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [fpsSetting, setFpsSetting] = useState<number>(initialPrefs.fps ?? 20);
  const [qualitySetting, setQualitySetting] = useState<number>(initialPrefs.quality ?? 70);
  const [scaleSetting, setScaleSetting] = useState<number>(initialPrefs.scale ?? 0.75);
  const [showCursor, setShowCursor] = useState<boolean>(initialPrefs.cursor ?? true);
  const [selectedMonitor, setSelectedMonitor] = useState<string>('');

  // Quick text input
  const [quickText, setQuickText] = useState('');
  const [maskQuickText, setMaskQuickText] = useState(false);
  const [autoEnterText, setAutoEnterText] = useState(true);

  // Metadata, telemetry & exact viewport sizing
  const [meta, setMeta] = useState<ScreenStreamMeta | null>(null);
  const [liveFps, setLiveFps] = useState(0);
  const [liveBitrate, setLiveBitrate] = useState(0);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({ w: 1440, h: 810 });
  const [viewportBox, setViewportBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Local 2-finger Pinch-to-Zoom & Pan strictly on the Stream Canvas (never zooms the webpage!)
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomRef = useRef<number>(1);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isPinchingRef = useRef<boolean>(false);
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  const clampPan = useCallback((px: number, py: number, z: number) => {
    if (z <= 1.01) return { x: 0, y: 0 };
    const maxX = Math.max(80, (viewportBox.w * (z - 1)) / 2 + 40);
    const maxY = Math.max(80, (viewportBox.h * (z - 1)) / 2 + 40);
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  }, [viewportBox.h, viewportBox.w]);

  // Non-passive touch listeners on viewportRef to intercept 2-finger pinch & pan without zooming the page
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const getTouchDist = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        e.preventDefault();
        isPinchingRef.current = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        pinchStateRef.current = {
          startDist: Math.max(10, getTouchDist(t1, t2)),
          startZoom: zoomRef.current,
          startMidX: (t1.clientX + t2.clientX) / 2,
          startMidY: (t1.clientY + t2.clientY) / 2,
          startPanX: panRef.current.x,
          startPanY: panRef.current.y,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2 && pinchStateRef.current) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const curDist = getTouchDist(t1, t2);
        const curMidX = (t1.clientX + t2.clientX) / 2;
        const curMidY = (t1.clientY + t2.clientY) / 2;

        const ps = pinchStateRef.current;
        const nextZoom = Math.max(1, Math.min(4, ps.startZoom * (curDist / ps.startDist)));
        const dx = curMidX - ps.startMidX;
        const dy = curMidY - ps.startMidY;
        const nextPan = clampPan(ps.startPanX + dx, ps.startPanY + dy, nextZoom);
        setZoom(nextZoom);
        setPan(nextPan);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStateRef.current = null;
        if (e.touches.length === 0) {
          window.setTimeout(() => {
            isPinchingRef.current = false;
          }, 80);
        }
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [clampPan]);

  // Clipboard Screenshot Preview & Optional "Save As..." card state
  const [capturedShot, setCapturedShot] = useState<{
    blob: Blob;
    previewUrl: string;
    copied: boolean;
    filename: string;
  } | null>(null);
  const [hoveringShotCard, setHoveringShotCard] = useState(false);
  const shotUrlRef = useRef<string | null>(null);

  // Mutable counters & throttling refs
  const frameCountRef = useRef(0);
  const byteCountRef = useRef(0);
  const decodingRef = useRef(false);
  const pendingBlobRef = useRef<Blob | null>(null);
  const lastMoveSentRef = useRef(0);
  const pendingMoveTimerRef = useRef<number | null>(null);
  const latestNormPosRef = useRef<{ nx: number; ny: number }>({ nx: 0.5, ny: 0.5 });

  const sendWS = useCallback((payload: Record<string, any>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const toggleStreamDevice = (nextEnabled: boolean) => {
    if (!nextEnabled) {
      sendWS({ type: 'release_all' });
      wsRef.current?.close();
      wsRef.current = null;
      setConnected(false);
      setHasFirstFrame(false);
      setLiveFps(0);
      setLiveBitrate(0);
      setPingMs(null);
      toast.info('Đã TẮT Stream trên thiết bị này', 'Trạng thái TẮT đã được lưu riêng cho thiết bị này (không ảnh hưởng thiết bị khác).');
    } else {
      setHasFirstFrame(false);
      setSessionId((s) => s + 1);
      toast.success('Đã BẬT Stream trên thiết bị này', 'Trạng thái BẬT được lưu riêng trên trình duyệt này.');
    }
    setStreamEnabled(nextEnabled);
    savePrefs({ enabled: nextEnabled });
    onStreamStateChange?.(nextEnabled);
  };

  // Keep WS alive for 5s grace when switching away so quick tab hops are 0ms instant,
  // then sleep cleanly (0% CPU) if user stays on other tabs!
  const [wsWanted, setWsWanted] = useState<boolean>(isActive);
  useEffect(() => {
    if (isActive) {
      setWsWanted(true);
      return;
    }
    sendWS({ type: 'release_all' });
    const t = window.setTimeout(() => {
      setWsWanted(false);
    }, 5000);
    return () => window.clearTimeout(t);
  }, [isActive, sendWS]);

  // Measure viewport available width & height so <canvas> always fits 100% with zero scroll
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !isActive) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportBox({ w: Math.max(0, rect.width - 8), h: Math.max(0, rect.height - 8) });
      }
    };
    updateSize();
    const raf = requestAnimationFrame(updateSize);
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [barCollapsed, isFullscreen, streamEnabled, isActive]);

  // Draw incoming JPEG blob onto <canvas> via hardware-accelerated createImageBitmap
  const renderBlob = useCallback((blob: Blob) => {
    if (decodingRef.current) {
      pendingBlobRef.current = blob;
      return;
    }
    decodingRef.current = true;

    createImageBitmap(blob)
      .then((bmp) => {
        const canvas = canvasRef.current;
        if (canvas) {
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            setFrameSize({ w: bmp.width, h: bmp.height });
          }
          const ctx = canvas.getContext('2d', { alpha: false });
          if (ctx) {
            ctx.drawImage(bmp, 0, 0);
            setHasFirstFrame(true);
          }
        }
        bmp.close();
      })
      .catch(() => {})
      .finally(() => {
        decodingRef.current = false;
        const next = pendingBlobRef.current;
        if (next) {
          pendingBlobRef.current = null;
          renderBlob(next);
        }
      });
  }, []);

  // Live FPS, Bitrate, and RTT Ping meter
  useEffect(() => {
    const timer = window.setInterval(() => {
      setLiveFps(frameCountRef.current);
      setLiveBitrate(byteCountRef.current);
      frameCountRef.current = 0;
      byteCountRef.current = 0;

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Fullscreen state listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Safety release of held modifiers/buttons when window loses focus
  useEffect(() => {
    const releaseAll = () => {
      sendWS({ type: 'release_all' });
    };
    const onVis = () => {
      if (document.hidden) releaseAll();
    };
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [sendWS]);

  // Connect WebSocket screen stream ONLY when this device has streamEnabled && wsWanted
  useEffect(() => {
    if (!streamEnabled || !wsWanted) {
      wsRef.current?.close();
      wsRef.current = null;
      setConnected(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (disposed) return;
      const url = wsUrl('/api/ws/screen', {
        fps: String(fpsSetting),
        quality: String(qualitySetting),
        scale: String(scaleSetting),
      });
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        setConnected(true);
        setStreamErr('');
      };

      ws.onmessage = (ev) => {
        if (disposed) return;
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'meta') {
              const m = msg as ScreenStreamMeta;
              setMeta(m);
              if (m.streamWidth > 0 && m.streamHeight > 0) {
                setFrameSize({ w: m.streamWidth, h: m.streamHeight });
              }
              if (m.activeMonitor) setSelectedMonitor(m.activeMonitor);
            } else if (msg.type === 'pong' && typeof msg.ts === 'number') {
              setPingMs(Math.max(1, Date.now() - msg.ts));
            } else if (msg.type === 'error' && msg.message) {
              setStreamErr(msg.message);
            }
          } catch {}
          return;
        }

        const buf: ArrayBuffer = ev.data;
        frameCountRef.current += 1;
        byteCountRef.current += buf.byteLength;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send('{"type":"ack"}');
        }
        const blob = new Blob([buf], { type: 'image/jpeg' });
        renderBlob(blob);
      };

      ws.onclose = () => {
        setConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pendingMoveTimerRef.current) window.clearTimeout(pendingMoveTimerRef.current);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'release_all' }));
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [streamEnabled, wsWanted, sessionId, renderBlob]);

  const applyConfig = (patch: Partial<{ fps: number; quality: number; scale: number; cursor: boolean; monitor: string }>) => {
    if (patch.fps !== undefined) {
      setFpsSetting(patch.fps);
      savePrefs({ fps: patch.fps });
    }
    if (patch.quality !== undefined) {
      setQualitySetting(patch.quality);
      savePrefs({ quality: patch.quality });
    }
    if (patch.scale !== undefined) {
      setScaleSetting(patch.scale);
      savePrefs({ scale: patch.scale });
    }
    if (patch.cursor !== undefined) {
      setShowCursor(patch.cursor);
      savePrefs({ cursor: patch.cursor });
    }
    if (patch.monitor !== undefined) setSelectedMonitor(patch.monitor);
    sendWS({ type: 'config', ...patch });
  };

  const fittedCanvasStyle = (): React.CSSProperties => {
    const base: React.CSSProperties = {
      touchAction: 'none',
      cursor: interactive ? (showCursor ? 'crosshair' : 'none') : 'default',
      display: streamEnabled ? 'block' : 'none',
      transform: zoom > 1.01 ? `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` : undefined,
      transformOrigin: 'center center',
      willChange: zoom > 1.01 ? 'transform' : undefined,
    };
    if (fitMode === 'actual') {
      return {
        ...base,
        width: `${frameSize.w}px`,
        height: `${frameSize.h}px`,
      };
    }
    if (viewportBox.w > 0 && viewportBox.h > 0 && frameSize.w > 0 && frameSize.h > 0) {
      const ratio = Math.min(viewportBox.w / frameSize.w, viewportBox.h / frameSize.h);
      return {
        ...base,
        width: `${Math.max(1, Math.floor(frameSize.w * ratio))}px`,
        height: `${Math.max(1, Math.floor(frameSize.h * ratio))}px`,
      };
    }
    return { ...base, maxWidth: '100%', maxHeight: '100%' };
  };

  const computeNormalizedCoords = (clientX: number, clientY: number): { nx: number; ny: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    latestNormPosRef.current = { nx, ny };
    return { nx, ny };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !connected || !streamEnabled || isPinchingRef.current) return;
    const pos = computeNormalizedCoords(e.clientX, e.clientY);
    if (!pos) return;

    const now = performance.now();
    const minInterval = 22;
    if (now - lastMoveSentRef.current >= minInterval) {
      lastMoveSentRef.current = now;
      sendWS({ type: 'move', nx: pos.nx, ny: pos.ny });
    } else if (!pendingMoveTimerRef.current) {
      pendingMoveTimerRef.current = window.setTimeout(() => {
        pendingMoveTimerRef.current = null;
        lastMoveSentRef.current = performance.now();
        const latest = latestNormPosRef.current;
        sendWS({ type: 'move', nx: latest.nx, ny: latest.ny });
      }, minInterval);
    }
  };

  const resolveButton = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    if (e.pointerType === 'touch' && touchRightClick) {
      return 2;
    }
    return e.button;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isPinchingRef.current) return;
    if (openMenu !== 'none') setOpenMenu('none');
    canvasRef.current?.focus();
    setKbdFocused(true);
    if (!interactive || !connected || !streamEnabled) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const pos = computeNormalizedCoords(e.clientX, e.clientY);
    if (!pos) return;
    sendWS({
      type: 'button',
      button: resolveButton(e),
      down: true,
      nx: pos.nx,
      ny: pos.ny,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !connected || !streamEnabled || isPinchingRef.current) return;
    e.preventDefault();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    const pos = computeNormalizedCoords(e.clientX, e.clientY);
    sendWS({
      type: 'button',
      button: resolveButton(e),
      down: false,
      ...(pos ? { nx: pos.nx, ny: pos.ny } : {}),
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!interactive || !connected || !streamEnabled) return;
    e.preventDefault();
    const pos = computeNormalizedCoords(e.clientX, e.clientY);
    const dy = e.deltaY === 0 ? 0 : e.deltaY > 0 ? 1 : -1;
    const dx = e.deltaX === 0 ? 0 : e.deltaX > 0 ? 1 : -1;
    if (dx === 0 && dy === 0) return;
    sendWS({
      type: 'scroll',
      dx,
      dy,
      ...(pos ? { nx: pos.nx, ny: pos.ny } : {}),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!interactive || !connected || !streamEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    const evdev = CODE_TO_EVDEV[e.code] || 0;
    if (evdev > 0) {
      sendWS({ type: 'key', evdev, down: true });
    } else if (e.key && e.key.length === 1) {
      sendWS({ type: 'text', text: e.key });
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!interactive || !connected || !streamEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    const evdev = CODE_TO_EVDEV[e.code] || 0;
    if (evdev > 0) {
      sendWS({ type: 'key', evdev, down: false });
    }
  };

  const sendMacro = (m: MacroButton) => {
    if (!connected || !streamEnabled) {
      toast.warning('Stream đang tắt hoặc chưa kết nối');
      return;
    }
    sendWS({ type: 'combo', evdevs: m.evdevs });
    toast.info('Đã gửi phím tắt', m.label);
    canvasRef.current?.focus();
  };

  const handleSendQuickText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText || !connected || !streamEnabled) return;
    const payload = autoEnterText ? `${quickText}\n` : quickText;
    sendWS({ type: 'text', text: payload });
    setQuickText('');
    setOpenMenu('none');
    toast.success('Đã gõ văn bản lên màn hình Server');
    canvasRef.current?.focus();
  };

  const handleWakeScreen = () => {
    sendWS({ type: 'wake' });
    toast.info('Đã gửi tín hiệu đánh thức màn hình');
    canvasRef.current?.focus();
  };

  const dismissCapturedShot = useCallback(() => {
    setCapturedShot(null);
    if (shotUrlRef.current) {
      URL.revokeObjectURL(shotUrlRef.current);
      shotUrlRef.current = null;
    }
  }, []);

  // Auto-hide screenshot card after 7s (paused while hovering over the card)
  useEffect(() => {
    if (!capturedShot || hoveringShotCard) return;
    const t = window.setTimeout(() => {
      dismissCapturedShot();
    }, 7000);
    return () => window.clearTimeout(t);
  }, [capturedShot, hoveringShotCard, dismissCapturedShot]);

  // Clean up object URL on unmount
  useEffect(() => {
    return () => {
      if (shotUrlRef.current) {
        URL.revokeObjectURL(shotUrlRef.current);
      }
    };
  }, []);

  const handleCaptureScreenshot = async () => {
    if (!streamEnabled) {
      toast.warning('Hãy bật Stream trước khi chụp ảnh');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !hasFirstFrame) {
      toast.warning('Chưa có khung hình để chụp');
      return;
    }

    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `nexusops-screen-${ts}.png`;

    const blobPromise = new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('Không thể trích xuất ảnh từ khung hình'));
      }, 'image/png');
    });

    let copiedOk = false;
    try {
      if (navigator.clipboard && typeof window.ClipboardItem !== 'undefined') {
        // Pass Promise<Blob> synchronously inside user gesture for Chrome/Edge/Brave/Safari compatibility
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
        copiedOk = true;
      }
    } catch {
      copiedOk = false;
    }

    try {
      const blob = await blobPromise;
      if (shotUrlRef.current) {
        URL.revokeObjectURL(shotUrlRef.current);
      }
      const previewUrl = URL.createObjectURL(blob);
      shotUrlRef.current = previewUrl;
      setHoveringShotCard(false);
      setCapturedShot({
        blob,
        previewUrl,
        copied: copiedOk,
        filename,
      });
    } catch (err: any) {
      toast.error('Chụp ảnh thất bại', err?.message);
    }
  };

  const handleRecopyShot = async () => {
    if (!capturedShot) return;
    try {
      if (navigator.clipboard && typeof window.ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': capturedShot.blob })]);
        setCapturedShot((prev) => (prev ? { ...prev, copied: true } : prev));
      } else {
        toast.warning('Trình duyệt chặn Clipboard trên HTTP thường', 'Hãy chuột phải vào ảnh thu nhỏ chọn "Copy image" hoặc dùng HTTPS.');
      }
    } catch (err: any) {
      toast.error('Không thể copy vào Clipboard', err?.message);
    }
  };

  const handleSaveShotToDisk = async () => {
    if (!capturedShot) return;
    const winAny = window as any;
    if (typeof winAny.showSaveFilePicker === 'function') {
      try {
        const handle = await winAny.showSaveFilePicker({
          suggestedName: capturedShot.filename,
          types: [
            {
              description: 'Ảnh PNG sắc nét (.png)',
              accept: { 'image/png': ['.png'] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(capturedShot.blob);
        await writable.close();
        toast.success('Đã lưu ảnh vào vị trí bạn chọn');
        dismissCapturedShot();
        return;
      } catch (err: any) {
        // Ignore user cancelling the native Save-As dialog
        if (err?.name === 'AbortError') return;
      }
    }

    // Fallback for browsers without showSaveFilePicker (e.g. Firefox)
    const link = document.createElement('a');
    link.download = capturedShot.filename;
    link.href = capturedShot.previewUrl;
    link.click();
    toast.success('Đã tải ảnh xuống máy');
    dismissCapturedShot();
  };

  const toggleFullscreen = async () => {
    if (!rootRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await rootRef.current.requestFullscreen();
        canvasRef.current?.focus();
      } else {
        await document.exitFullscreen();
      }
    } catch (err: any) {
      toast.error('Không thể bật toàn màn hình', err?.message);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`h-full min-h-0 flex flex-col gap-1.5 relative ${
        isFullscreen ? 'bg-slate-950 p-1.5 w-screen h-screen' : ''
      }`}
    >
      {/* Single Slim Top HUD Bar */}
      {!barCollapsed && (
        <div className="relative z-30 shrink-0 bg-slate-900/95 border border-slate-800 rounded-xl px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2">
          {/* Left: Persistent Power Switch + Live Telemetry */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => toggleStreamDevice(!streamEnabled)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 cursor-pointer transition ${
                streamEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-rose-500/20 hover:text-rose-200 hover:border-rose-500/40'
                  : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-cyan-500/20 hover:text-cyan-200 hover:border-cyan-500/40'
              }`}
              title={
                streamEnabled
                  ? 'Stream đang BẬT trên thiết bị này. Bấm để TẮT riêng trên thiết bị này'
                  : 'Stream đang TẮT trên thiết bị này. Bấm để BẬT Stream Màn Hình'
              }
            >
              <Power className="w-3.5 h-3.5" />
              <span>{streamEnabled ? 'Stream: ĐANG BẬT' : 'Stream: ĐANG TẮT'}</span>
            </button>

            {streamEnabled && (
              <>
                <div className="hidden lg:flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
                  {meta && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400">
                      {meta.streamWidth}×{meta.streamHeight}
                    </span>
                  )}
                  <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300 flex items-center gap-1">
                    <Gauge className="w-3 h-3" />
                    {liveFps} fps
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-emerald-300">
                    {formatBytes(liveBitrate)}/s
                  </span>
                  {pingMs !== null && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-sky-300 flex items-center gap-1">
                      <Wifi className="w-3 h-3" />
                      {pingMs}ms
                    </span>
                  )}
                  {meta && meta.viewers > 1 && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300 flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      {meta.viewers}
                    </span>
                  )}
                </div>

                <span
                  className={`hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                    !interactive
                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                      : kbdFocused
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
                        : 'bg-slate-950 text-slate-400 border-slate-800'
                  }`}
                >
                  {!interactive ? (
                    <>
                      <Lock className="w-2.5 h-2.5" />
                      <span>Chỉ xem</span>
                    </>
                  ) : kbdFocused ? (
                    <>
                      <Keyboard className="w-2.5 h-2.5 text-cyan-400" />
                      <span>Đang bắt phím</span>
                    </>
                  ) : (
                    <span>Click màn hình để gõ phím</span>
                  )}
                </span>
              </>
            )}
          </div>

          {/* Right: Compact Controls + Popovers */}
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                if (!canControl) return;
                const next = !interactive;
                setInteractive(next);
                savePrefs({ interactive: next });
                if (!next) sendWS({ type: 'release_all' });
              }}
              disabled={!streamEnabled || !canControl}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 cursor-pointer transition disabled:opacity-40 ${
                interactive
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40 hover:bg-cyan-500/30'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/30 hover:bg-amber-500/25'
              }`}
              title="Bật/tắt điều khiển chuột và bàn phím"
            >
              {interactive ? <MousePointer className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              <span>{interactive ? 'Thao tác' : 'Chỉ xem'}</span>
            </button>

            {/* Quick Macros & Paste Text Popover */}
            <div className="relative">
              <button
                onClick={() => setOpenMenu((m) => (m === 'macros' ? 'none' : 'macros'))}
                disabled={!streamEnabled}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border flex items-center gap-1 cursor-pointer transition disabled:opacity-40 ${
                  openMenu === 'macros'
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                    : 'bg-slate-800/90 hover:bg-slate-800 text-slate-200 border-slate-700'
                }`}
              >
                <Command className="w-3 h-3 text-cyan-400" />
                <span>Phím & Gõ nhanh</span>
                <ChevronDown className="w-3 h-3 opacity-70" />
              </button>

              {openMenu === 'macros' && streamEnabled && (
                <div className="absolute right-0 mt-1.5 w-[360px] max-w-[92vw] bg-slate-900/98 backdrop-blur-md border border-slate-700 rounded-2xl p-3.5 shadow-2xl space-y-3 z-40">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 mb-1.5">Tổ hợp phím hệ thống</div>
                    <div className="flex flex-wrap gap-1.5">
                      {SYSTEM_MACROS.map((m) => (
                        <button
                          key={m.label}
                          type="button"
                          onClick={() => sendMacro(m)}
                          title={m.title}
                          className={`px-2 py-1 rounded-lg text-[11px] font-mono font-medium border cursor-pointer transition ${
                            m.accent || 'bg-slate-950 hover:bg-slate-800 text-slate-200 border-slate-800'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <form onSubmit={handleSendQuickText} className="space-y-2 pt-2 border-t border-slate-800">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-300">Gõ / Dán văn bản hoặc mật khẩu</span>
                      <label className="flex items-center gap-1 text-slate-400 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={autoEnterText}
                          onChange={(e) => setAutoEnterText(e.target.checked)}
                          className="accent-cyan-400 rounded"
                        />
                        <CornerDownLeft className="w-3 h-3 text-cyan-400" />
                        <span>Kèm Enter</span>
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1">
                        <input
                          type={maskQuickText ? 'password' : 'text'}
                          value={quickText}
                          onChange={(e) => setQuickText(e.target.value)}
                          placeholder="Nhập lệnh / mật khẩu..."
                          className="w-full pl-2.5 pr-8 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-500"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => setMaskQuickText((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {maskQuickText ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                      <button
                        type="submit"
                        disabled={!quickText || !connected}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 flex items-center gap-1 cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                        <span>Gõ</span>
                      </button>
                    </div>
                  </form>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-800 gap-2">
                    <button
                      type="button"
                      onClick={() => setTouchRightClick((v) => !v)}
                      className={`flex-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer transition ${
                        touchRightClick
                          ? 'bg-purple-500/20 text-purple-200 border-purple-500/40'
                          : 'bg-slate-950 text-slate-300 border-slate-800 hover:bg-slate-800'
                      }`}
                    >
                      {touchRightClick ? 'Chạm cảm ứng: Chuột phải' : 'Chạm cảm ứng: Chuột trái'}
                    </button>
                    <button
                      type="button"
                      onClick={handleWakeScreen}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-slate-950 hover:bg-slate-800 text-amber-300 border border-slate-800 flex items-center gap-1 cursor-pointer"
                    >
                      <Sun className="w-3.5 h-3.5" />
                      <span>Đánh thức</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Stream Quality Settings Popover */}
            <div className="relative">
              <button
                onClick={() => setOpenMenu((m) => (m === 'quality' ? 'none' : 'quality'))}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border flex items-center gap-1 cursor-pointer transition ${
                  openMenu === 'quality'
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                    : 'bg-slate-800/90 hover:bg-slate-800 text-slate-200 border-slate-700'
                }`}
              >
                <Sliders className="w-3 h-3 text-cyan-400" />
                <span className="hidden sm:inline">Chất lượng</span>
                <ChevronDown className="w-3 h-3 opacity-70" />
              </button>

              {openMenu === 'quality' && (
                <div className="absolute right-0 mt-1.5 w-72 bg-slate-900/98 backdrop-blur-md border border-slate-700 rounded-2xl p-3.5 shadow-2xl space-y-2.5 text-xs z-40">
                  {meta && meta.monitors && meta.monitors.length > 1 && (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Màn hình hiển thị</label>
                      <select
                        value={selectedMonitor}
                        onChange={(e) => applyConfig({ monitor: e.target.value })}
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                      >
                        {meta.monitors.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.width}×{m.height})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Độ phân giải Stream</label>
                    <select
                      value={String(scaleSetting)}
                      onChange={(e) => applyConfig({ scale: parseFloat(e.target.value) })}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                    >
                      <option value="1">100% — Full HD (Sắc nét nhất)</option>
                      <option value="0.75">75% — HD 720p (Cân bằng)</option>
                      <option value="0.5">50% — 540p (Siêu mượt 4G/Tunnel)</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">FPS tối đa</label>
                      <select
                        value={fpsSetting}
                        onChange={(e) => applyConfig({ fps: Number(e.target.value) })}
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                      >
                        <option value={10}>10 FPS</option>
                        <option value={20}>20 FPS</option>
                        <option value={30}>30 FPS</option>
                        <option value={45}>45 FPS</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Nén JPEG</label>
                      <select
                        value={qualitySetting}
                        onChange={(e) => applyConfig({ quality: Number(e.target.value) })}
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                      >
                        <option value={45}>Nhẹ (45%)</option>
                        <option value={70}>Chuẩn (70%)</option>
                        <option value={85}>Đẹp (85%)</option>
                        <option value={95}>Tối đa (95%)</option>
                      </select>
                    </div>
                  </div>

                  <div className="pt-1.5 border-t border-slate-800 flex items-center justify-between">
                    <label className="flex items-center gap-1.5 cursor-pointer select-none text-slate-300 text-[11px]">
                      <input
                        type="checkbox"
                        checked={showCursor}
                        onChange={(e) => applyConfig({ cursor: e.target.checked })}
                        className="accent-cyan-400 rounded"
                      />
                      <span>Hiện trỏ chuột Server</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => {
                        const next = fitMode === 'fit' ? 'actual' : 'fit';
                        setFitMode(next);
                        savePrefs({ fitMode: next });
                      }}
                      className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] cursor-pointer"
                    >
                      {fitMode === 'fit' ? 'Vừa khung' : 'Tỷ lệ 1:1'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={handleCaptureScreenshot}
              disabled={!streamEnabled}
              className="p-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-800 disabled:opacity-40 text-slate-200 border border-slate-700 cursor-pointer transition"
              title="Chụp màn hình vào Bộ nhớ tạm (Clipboard) — kèm tùy chọn Lưu vào máy"
            >
              <Camera className="w-3.5 h-3.5 text-cyan-400" />
            </button>

            <button
              onClick={() => setSessionId((s) => s + 1)}
              disabled={!streamEnabled}
              className="p-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-800 disabled:opacity-40 text-slate-300 border border-slate-700 cursor-pointer transition"
              title="Kết nối lại"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            {streamEnabled && (
              <button
                onClick={() => {
                  setOpenMenu('none');
                  setBarCollapsed(true);
                }}
                className="p-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer transition"
                title="Thu gọn thanh công cụ để tối đa hóa màn hình"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              onClick={toggleFullscreen}
              className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-500/40 flex items-center gap-1 cursor-pointer transition"
              title={isFullscreen ? 'Thoát Toàn màn hình' : 'Toàn màn hình'}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden xl:inline">{isFullscreen ? 'Thoát' : 'Full'}</span>
            </button>
          </div>
        </div>
      )}

      {streamErr && streamEnabled && (
        <div className="shrink-0 px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span className="truncate">{streamErr}</span>
          <button
            onClick={() => setSessionId((s) => s + 1)}
            className="px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 text-rose-100 font-semibold cursor-pointer shrink-0"
          >
            Thử lại
          </button>
        </div>
      )}

      {/* Full-Viewport Remote Screen Stage */}
      <div
        ref={viewportRef}
        style={{ touchAction: 'none' }}
        className={`flex-1 min-h-0 relative rounded-xl border transition flex items-center justify-center bg-black select-none ${
          fitMode === 'actual' && streamEnabled ? 'overflow-auto' : 'overflow-hidden'
        } ${
          kbdFocused && interactive && streamEnabled
            ? 'border-cyan-500/60 shadow-md shadow-cyan-500/10'
            : 'border-slate-800/90'
        }`}
      >
        {barCollapsed && (
          <button
            onClick={() => setBarCollapsed(false)}
            className="absolute top-1.5 left-1/2 -translate-x-1/2 z-30 px-3 py-0.5 rounded-full bg-slate-900/80 hover:bg-slate-800 text-[11px] text-slate-200 border border-slate-700/80 backdrop-blur-sm flex items-center gap-1 opacity-45 hover:opacity-100 transition cursor-pointer shadow-lg"
          >
            <ChevronDown className="w-3 h-3 text-cyan-400" />
            <span className="font-mono">{liveFps} FPS</span>
            <span>• Hiện thanh điều khiển</span>
          </button>
        )}

        {/* Floating Snipping-Tool Style Clipboard Preview + Optional "Save to Computer..." Card */}
        {capturedShot && (
          <div
            onMouseEnter={() => setHoveringShotCard(true)}
            onMouseLeave={() => setHoveringShotCard(false)}
            className="absolute top-2.5 right-2.5 z-40 w-72 bg-slate-900/95 backdrop-blur-md border border-cyan-500/45 rounded-2xl p-2.5 shadow-2xl space-y-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold">
                {capturedShot.copied ? (
                  <>
                    <span className="w-4 h-4 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
                      <Check className="w-2.5 h-2.5 text-emerald-400" />
                    </span>
                    <span className="text-emerald-300">Đã copy ảnh vào Clipboard!</span>
                  </>
                ) : (
                  <span className="text-amber-300">Đã chụp ảnh (chuột phải để Copy)</span>
                )}
              </div>
              <button
                onClick={dismissCapturedShot}
                className="p-0.5 rounded-md hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                title="Đóng"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
              <img
                src={capturedShot.previewUrl}
                alt="Ảnh vừa chụp"
                className="w-full h-32 object-contain select-auto"
              />
            </div>

            <div className="text-[11px] text-slate-400 leading-snug">
              Nhấn <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[10px]">Ctrl + V</kbd> để dán ảnh ngay, hoặc lưu thành tệp <span className="text-slate-500">(tự ẩn sau 7s)</span>:
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSaveShotToDisk}
                className="flex-1 py-1.5 px-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Lưu vào máy...</span>
              </button>
              <button
                type="button"
                onClick={handleRecopyShot}
                className="py-1.5 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer transition"
                title="Copy lại vào bộ nhớ tạm"
              >
                <Copy className="w-3 h-3 text-cyan-400" />
                <span>Copy</span>
              </button>
            </div>
          </div>
        )}

        {/* Per-Device Saved OFF State Card */}
        {!streamEnabled && (
          <div className="max-w-md mx-auto p-6 rounded-2xl bg-slate-900/85 border border-slate-800 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-800/90 border border-slate-700 flex items-center justify-center">
              <Monitor className="w-6 h-6 text-slate-400" />
            </div>
            <div className="space-y-1.5">
              <div className="text-sm font-bold text-white">Stream Màn Hình đang TẮT trên thiết bị này</div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Trạng thái <span className="text-amber-300 font-semibold">TẮT</span> được lưu riêng cho từng thiết bị (bật/tắt ở đây không làm ảnh hưởng thiết bị khác).
              </p>
              <p className="text-[11px] text-slate-500 flex items-center justify-center gap-1 pt-0.5">
                <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Khi không còn thiết bị nào xem, Server tự tắt hẳn PipeWire về 0% CPU.</span>
              </p>
            </div>
            <button
              onClick={() => toggleStreamDevice(true)}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 text-slate-950 font-bold text-xs inline-flex items-center gap-2 cursor-pointer transition shadow-lg shadow-cyan-500/20"
            >
              <Power className="w-4 h-4" />
              <span>Bật Stream Màn Hình</span>
            </button>
          </div>
        )}

        {streamEnabled && !hasFirstFrame && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-slate-400 pointer-events-none">
            <div className="w-8 h-8 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
            <div className="text-xs font-medium">Đang khởi tạo PipeWire & đồng bộ khung hình...</div>
          </div>
        )}

        {/* Floating Zoom Reset Pill when zoomed in via 2-finger pinch */}
        {streamEnabled && zoom > 1.02 && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1 rounded-full bg-slate-900/90 border border-cyan-500/40 backdrop-blur-md text-xs shadow-xl">
            <span className="font-mono font-bold text-cyan-300">{zoom.toFixed(1)}×</span>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="px-2 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 font-semibold text-[11px] cursor-pointer"
            >
              Reset 1×
            </button>
          </div>
        )}

        <canvas
          ref={canvasRef}
          tabIndex={0}
          onFocus={() => setKbdFocused(true)}
          onBlur={() => {
            setKbdFocused(false);
            sendWS({ type: 'release_all' });
          }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          style={fittedCanvasStyle()}
          className="outline-none"
        />
      </div>
    </div>
  );
};
