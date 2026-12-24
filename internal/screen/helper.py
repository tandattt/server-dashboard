#!/usr/bin/env python3
"""
NexusOps Embedded Screen Stream & Interactive Remote Control Helper.
Supports:
  1. GNOME Wayland native D-Bus (org.gnome.Mutter.RemoteDesktop + ScreenCast + PipeWire + GStreamer)
  2. X11 fallback (GStreamer ximagesrc + xdotool if available)

Stdout binary protocol (redirected via dup fd so C warnings never corrupt packets):
  Header (7 bytes): b"NX" + uint8(pkt_type) + uint32_be(length) + payload
    pkt_type = 1 -> raw JPEG frame bytes
    pkt_type = 2 -> UTF-8 JSON metadata object
    pkt_type = 3 -> UTF-8 JSON error object
Stdin protocol:
  Line-delimited UTF-8 JSON commands from Go parent process.
"""

import json
import os
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time

# Duplicate real stdout fd for binary packet output, and point fd 1 -> stderr (fd 2)
# so GStreamer / GLib / PipeWire C logs can never corrupt the binary packet stream.
_RAW_OUT_FD = os.dup(1)
os.dup2(2, 1)
_OUT_FILE = os.fdopen(_RAW_OUT_FD, "wb", buffering=0)
_OUT_LOCK = threading.Lock()

import gi  # noqa: E402

gi.require_version("Gio", "2.0")
gi.require_version("GLib", "2.0")
gi.require_version("Gst", "1.0")
from gi.repository import Gio, GLib, Gst  # noqa: E402

Gst.init(None)

PKT_FRAME = 1
PKT_META = 2
PKT_ERROR = 3

# Linux evdev mouse button codes (<linux/input-event-codes.h>)
JS_BTN_TO_EVDEV = {
    0: 0x110,  # BTN_LEFT (272)
    1: 0x112,  # BTN_MIDDLE (274)
    2: 0x111,  # BTN_RIGHT (273)
    3: 0x113,  # BTN_SIDE / Back (275)
    4: 0x114,  # BTN_EXTRA / Forward (276)
}


def send_packet(pkt_type: int, payload: bytes) -> None:
    hdr = b"NX" + struct.pack(">BI", pkt_type, len(payload))
    with _OUT_LOCK:
        try:
            _OUT_FILE.write(hdr + payload)
        except BrokenPipeError:
            os._exit(0)
        except Exception:
            os._exit(1)


def send_json(pkt_type: int, obj: dict) -> None:
    raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    send_packet(pkt_type, raw)


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def char_to_keysym(ch: str) -> int:
    if ch in ("\n", "\r"):
        return 0xFF0D  # XK_Return
    if ch == "\t":
        return 0xFF09  # XK_Tab
    if ch == "\b":
        return 0xFF08  # XK_BackSpace
    if ch == "\x1b":
        return 0xFF1B  # XK_Escape
    cp = ord(ch)
    if 0x20 <= cp <= 0x7E or 0xA0 <= cp <= 0xFF:
        return cp
    if cp >= 0x100:
        return 0x01000000 | cp
    return 0


class ScreenHelper:
    def __init__(self) -> None:
        self.loop = GLib.MainLoop()
        self.lock = threading.RLock()

        # Configurable stream settings
        self.target_fps = int(clamp(int(os.environ.get("NEXUS_SCREEN_FPS", "20")), 5, 60))
        self.quality = int(clamp(int(os.environ.get("NEXUS_SCREEN_QUALITY", "70")), 20, 95))
        self.scale = clamp(float(os.environ.get("NEXUS_SCREEN_SCALE", "0.75")), 0.35, 1.0)
        self.show_cursor = os.environ.get("NEXUS_SCREEN_CURSOR", "1") != "0"
        self.requested_monitor = os.environ.get("NEXUS_SCREEN_MONITOR", "")

        self.backend = "unknown"
        self.bus = None
        self.rd_path = None
        self.sc_path = None
        self.stream_path = None
        self.pw_sub_id = 0
        self.closed_sub_id = 0

        self.pipeline = None
        self.jenc = None
        self.last_frame_ts = 0.0

        self.monitors = []
        self.active_monitor = ""
        self.logical_w = 1920
        self.logical_h = 1080
        self.stream_w = 1280
        self.stream_h = 720

        self.pressed_evdevs = set()
        self.pressed_buttons = set()
        self.xdotool_bin = shutil.which("xdotool")
        self.shutting_down = False

    def start(self) -> None:
        try:
            self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            self._start_mutter_session()
        except Exception as mutter_err:
            # Fallback to X11 if Mutter Wayland D-Bus is unavailable
            try:
                self._start_x11_session()
            except Exception as x11_err:
                send_json(
                    PKT_ERROR,
                    {
                        "type": "error",
                        "message": f"Không thể khởi tạo phiên chụp màn hình. Mutter: {mutter_err} | X11: {x11_err}",
                    },
                )
                sys.exit(1)

    def _query_mutter_monitors(self) -> list:
        res = self.bus.call_sync(
            "org.gnome.Mutter.DisplayConfig",
            "/org/gnome/Mutter/DisplayConfig",
            "org.gnome.Mutter.DisplayConfig",
            "GetCurrentState",
            None,
            None,
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        ).unpack()

        raw_monitors = res[1]
        logical_monitors = res[2]

        logical_by_conn = {}
        for lm in logical_monitors:
            lx, ly, lscale, _transform, is_primary, linked_mons, _props = lm
            for spec in linked_mons:
                logical_by_conn[spec[0]] = {
                    "x": int(lx),
                    "y": int(ly),
                    "scale": float(lscale),
                    "primary": bool(is_primary),
                }

        out = []
        for m in raw_monitors:
            spec, modes, props = m[0], m[1], m[2]
            connector, vendor, product, _serial = spec[0], spec[1], spec[2], spec[3]
            cur_w, cur_h, cur_rate = 1920, 1080, 60.0
            for mode in modes:
                _mid, mw, mh, mrate, _pref_scale, _scales, mprops = mode
                if mprops.get("is-current"):
                    cur_w, cur_h, cur_rate = int(mw), int(mh), float(mrate)
                    break
            if connector not in logical_by_conn and len(raw_monitors) > 1:
                # Disabled monitor
                continue
            linfo = logical_by_conn.get(connector, {"x": 0, "y": 0, "scale": 1.0, "primary": len(out) == 0})
            disp_name = props.get("display-name") or f"{vendor} {product}".strip() or connector
            out.append(
                {
                    "id": connector,
                    "name": f"{connector} — {disp_name}",
                    "width": cur_w,
                    "height": cur_h,
                    "refreshHz": round(cur_rate, 1),
                    "x": linfo["x"],
                    "y": linfo["y"],
                    "scale": linfo["scale"],
                    "primary": linfo["primary"],
                }
            )
        return out

    def _start_mutter_session(self) -> None:
        with self.lock:
            self._stop_session_locked()
            self.monitors = self._query_mutter_monitors()
            if not self.monitors:
                raise RuntimeError("Không tìm thấy màn hình nào đang hoạt động trên GNOME Mutter.")

            chosen = None
            if self.requested_monitor:
                for m in self.monitors:
                    if m["id"] == self.requested_monitor:
                        chosen = m
                        break
            if chosen is None:
                for m in self.monitors:
                    if m.get("primary"):
                        chosen = m
                        break
            if chosen is None:
                chosen = self.monitors[0]

            self.active_monitor = chosen["id"]
            self.backend = "gnome-wayland"

            self.rd_path = self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                "/org/gnome/Mutter/RemoteDesktop",
                "org.gnome.Mutter.RemoteDesktop",
                "CreateSession",
                None,
                GLib.VariantType("(o)"),
                Gio.DBusCallFlags.NONE,
                3000,
                None,
            ).unpack()[0]

            rd_id = self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.freedesktop.DBus.Properties",
                "Get",
                GLib.Variant("(ss)", ("org.gnome.Mutter.RemoteDesktop.Session", "SessionId")),
                GLib.VariantType("(v)"),
                Gio.DBusCallFlags.NONE,
                3000,
                None,
            ).unpack()[0]

            self.sc_path = self.bus.call_sync(
                "org.gnome.Mutter.ScreenCast",
                "/org/gnome/Mutter/ScreenCast",
                "org.gnome.Mutter.ScreenCast",
                "CreateSession",
                GLib.Variant("(a{sv})", ({"remote-desktop-session-id": GLib.Variant("s", rd_id)},)),
                GLib.VariantType("(o)"),
                Gio.DBusCallFlags.NONE,
                3000,
                None,
            ).unpack()[0]

            cursor_mode = 1 if self.show_cursor else 0
            self.stream_path = self.bus.call_sync(
                "org.gnome.Mutter.ScreenCast",
                self.sc_path,
                "org.gnome.Mutter.ScreenCast.Session",
                "RecordMonitor",
                GLib.Variant(
                    "(sa{sv})",
                    (self.active_monitor, {"cursor-mode": GLib.Variant("u", cursor_mode)}),
                ),
                GLib.VariantType("(o)"),
                Gio.DBusCallFlags.NONE,
                3000,
                None,
            ).unpack()[0]

            self.pw_sub_id = self.bus.signal_subscribe(
                "org.gnome.Mutter.ScreenCast",
                "org.gnome.Mutter.ScreenCast.Stream",
                "PipeWireStreamAdded",
                self.stream_path,
                None,
                Gio.DBusSignalFlags.NONE,
                self._on_pipewire_stream_added,
            )

            self.closed_sub_id = self.bus.signal_subscribe(
                "org.gnome.Mutter.RemoteDesktop",
                "org.gnome.Mutter.RemoteDesktop.Session",
                "Closed",
                self.rd_path,
                None,
                Gio.DBusSignalFlags.NONE,
                self._on_session_closed,
            )

            self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.gnome.Mutter.RemoteDesktop.Session",
                "Start",
                None,
                None,
                Gio.DBusCallFlags.NONE,
                3000,
                None,
            )

    def _on_pipewire_stream_added(self, _conn, _sender, _path, _iface, _sig, params) -> None:
        node_id = params.unpack()[0]
        with self.lock:
            if not self.stream_path:
                return
            try:
                st_params = self.bus.call_sync(
                    "org.gnome.Mutter.ScreenCast",
                    self.stream_path,
                    "org.freedesktop.DBus.Properties",
                    "Get",
                    GLib.Variant("(ss)", ("org.gnome.Mutter.ScreenCast.Stream", "Parameters")),
                    GLib.VariantType("(v)"),
                    Gio.DBusCallFlags.NONE,
                    2000,
                    None,
                ).unpack()[0]
                sz = st_params.get("size")
                if sz and len(sz) == 2 and sz[0] > 0 and sz[1] > 0:
                    self.logical_w = int(sz[0])
                    self.logical_h = int(sz[1])
            except Exception:
                pass

            self.stream_w = max(320, int(round(self.logical_w * self.scale)) & ~1)
            self.stream_h = max(200, int(round(self.logical_h * self.scale)) & ~1)

            pipe_desc = (
                f"pipewiresrc path={node_id} do-timestamp=true ! "
                f"queue leaky=downstream max-size-buffers=1 ! "
                f"videoconvert ! videoscale ! "
                f"video/x-raw,width={self.stream_w},height={self.stream_h} ! "
                f"jpegenc name=jenc quality={self.quality} ! "
                f"appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false"
            )
            self._launch_pipeline_locked(pipe_desc)
            self._emit_meta_locked()

    def _start_x11_session(self) -> None:
        with self.lock:
            self._stop_session_locked()
            self.backend = "x11"
            disp = os.environ.get("DISPLAY", ":0")
            w, h = 1920, 1080
            try:
                out = subprocess.check_output(["xdpyinfo", "-display", disp], text=True, timeout=2)
                for line in out.splitlines():
                    if "dimensions:" in line:
                        dims = line.split("dimensions:")[1].strip().split()[0]
                        pw, ph = dims.split("x")
                        w, h = int(pw), int(ph)
                        break
            except Exception:
                pass

            self.logical_w, self.logical_h = w, h
            self.active_monitor = disp
            self.monitors = [
                {
                    "id": disp,
                    "name": f"X11 Display ({disp})",
                    "width": w,
                    "height": h,
                    "refreshHz": 60.0,
                    "x": 0,
                    "y": 0,
                    "scale": 1.0,
                    "primary": True,
                }
            ]
            self.stream_w = max(320, int(round(self.logical_w * self.scale)) & ~1)
            self.stream_h = max(200, int(round(self.logical_h * self.scale)) & ~1)
            show_ptr = "true" if self.show_cursor else "false"
            pipe_desc = (
                f"ximagesrc use-damage=false show-pointer={show_ptr} ! "
                f"queue leaky=downstream max-size-buffers=1 ! "
                f"videoconvert ! videoscale ! "
                f"video/x-raw,width={self.stream_w},height={self.stream_h} ! "
                f"jpegenc name=jenc quality={self.quality} ! "
                f"appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false"
            )
            self._launch_pipeline_locked(pipe_desc)
            self._emit_meta_locked()

    def _launch_pipeline_locked(self, pipe_desc: str) -> None:
        if self.pipeline is not None:
            self.pipeline.set_state(Gst.State.NULL)
            self.pipeline = None
            self.jenc = None

        self.pipeline = Gst.parse_launch(pipe_desc)
        self.jenc = self.pipeline.get_by_name("jenc")
        sink = self.pipeline.get_by_name("sink")
        sink.connect("new-sample", self._on_new_sample)
        self.pipeline.set_state(Gst.State.PLAYING)

    def _on_new_sample(self, sink) -> Gst.FlowReturn:
        sample = sink.emit("pull-sample")
        if sample is None:
            return Gst.FlowReturn.OK

        buf = sample.get_buffer()
        ok, mapinfo = buf.map(Gst.MapFlags.READ)
        if ok:
            try:
                if mapinfo.size > 0:
                    send_packet(PKT_FRAME, bytes(mapinfo.data))
            finally:
                buf.unmap(mapinfo)

        # Downstream pace limiting: while sleeping here, the upstream leaky queue (size=1)
        # drops intermediate 60Hz PipeWire raw buffers BEFORE videoconvert/videoscale/jpegenc!
        fps = max(5, min(60, self.target_fps))
        min_dt = 1.0 / float(fps)
        now = time.monotonic()
        elapsed = now - self.last_frame_ts
        if self.last_frame_ts > 0 and elapsed < min_dt:
            time.sleep(min_dt - elapsed)
        self.last_frame_ts = time.monotonic()
        return Gst.FlowReturn.OK

    def _emit_meta_locked(self) -> None:
        send_json(
            PKT_META,
            {
                "type": "meta",
                "backend": self.backend,
                "monitors": self.monitors,
                "activeMonitor": self.active_monitor,
                "logicalWidth": self.logical_w,
                "logicalHeight": self.logical_h,
                "streamWidth": self.stream_w,
                "streamHeight": self.stream_h,
                "fps": self.target_fps,
                "quality": self.quality,
                "scale": round(self.scale, 2),
                "cursor": self.show_cursor,
                "canControl": self.backend == "gnome-wayland" or bool(self.xdotool_bin),
            },
        )

    def _on_session_closed(self, *_args) -> None:
        if self.shutting_down:
            return
        send_json(PKT_ERROR, {"type": "error", "message": "Phiên Mutter RemoteDesktop đã đóng, đang tự kết nối lại..."})
        GLib.timeout_add(400, self._try_restart_idle)

    def _try_restart_idle(self) -> bool:
        if self.shutting_down:
            return False
        try:
            if self.backend == "gnome-wayland":
                self._start_mutter_session()
            else:
                self._start_x11_session()
        except Exception as e:
            send_json(PKT_ERROR, {"type": "error", "message": f"Lỗi khởi động lại stream: {e}"})
        return False

    def _release_all_inputs_locked(self) -> None:
        for btn in list(self.pressed_buttons):
            try:
                self._send_button_raw_locked(btn, False)
            except Exception:
                pass
        self.pressed_buttons.clear()

        for kc in list(self.pressed_evdevs):
            try:
                self._send_keycode_raw_locked(kc, False)
            except Exception:
                pass
        self.pressed_evdevs.clear()

    def _stop_session_locked(self) -> None:
        self._release_all_inputs_locked()

        if self.pipeline is not None:
            try:
                self.pipeline.set_state(Gst.State.NULL)
            except Exception:
                pass
            self.pipeline = None
            self.jenc = None

        if self.bus is not None:
            if self.pw_sub_id:
                try:
                    self.bus.signal_unsubscribe(self.pw_sub_id)
                except Exception:
                    pass
                self.pw_sub_id = 0
            if self.closed_sub_id:
                try:
                    self.bus.signal_unsubscribe(self.closed_sub_id)
                except Exception:
                    pass
                self.closed_sub_id = 0
            if self.rd_path:
                try:
                    self.bus.call_sync(
                        "org.gnome.Mutter.RemoteDesktop",
                        self.rd_path,
                        "org.gnome.Mutter.RemoteDesktop.Session",
                        "Stop",
                        None,
                        None,
                        Gio.DBusCallFlags.NONE,
                        1500,
                        None,
                    )
                except Exception:
                    pass

        self.rd_path = None
        self.sc_path = None
        self.stream_path = None

    def shutdown(self) -> None:
        self.shutting_down = True
        with self.lock:
            self._stop_session_locked()
        try:
            self.loop.quit()
        except Exception:
            pass

    # ---------------- Input Injection ----------------

    def _move_pointer_locked(self, nx: float, ny: float) -> None:
        x = clamp(float(nx), 0.0, 1.0) * max(1, self.logical_w - 1)
        y = clamp(float(ny), 0.0, 1.0) * max(1, self.logical_h - 1)
        if self.backend == "gnome-wayland" and self.rd_path and self.stream_path:
            self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.gnome.Mutter.RemoteDesktop.Session",
                "NotifyPointerMotionAbsolute",
                GLib.Variant("(sdd)", (self.stream_path, float(x), float(y))),
                None,
                Gio.DBusCallFlags.NONE,
                1000,
                None,
            )
        elif self.backend == "x11" and self.xdotool_bin:
            subprocess.run([self.xdotool_bin, "mousemove", str(int(x)), str(int(y))], timeout=1, check=False)

    def _send_button_raw_locked(self, evdev_btn: int, down: bool) -> None:
        if self.backend == "gnome-wayland" and self.rd_path:
            self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.gnome.Mutter.RemoteDesktop.Session",
                "NotifyPointerButton",
                GLib.Variant("(ib)", (int(evdev_btn), bool(down))),
                None,
                Gio.DBusCallFlags.NONE,
                1000,
                None,
            )
        elif self.backend == "x11" and self.xdotool_bin:
            xbtn = {0x110: "1", 0x112: "2", 0x111: "3"}.get(evdev_btn, "1")
            act = "mousedown" if down else "mouseup"
            subprocess.run([self.xdotool_bin, act, xbtn], timeout=1, check=False)

    def _send_keycode_raw_locked(self, evdev_kc: int, down: bool) -> None:
        if self.backend == "gnome-wayland" and self.rd_path:
            self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.gnome.Mutter.RemoteDesktop.Session",
                "NotifyKeyboardKeycode",
                GLib.Variant("(ub)", (int(evdev_kc), bool(down))),
                None,
                Gio.DBusCallFlags.NONE,
                1000,
                None,
            )

    def _send_keysym_raw_locked(self, keysym: int, down: bool) -> None:
        if self.backend == "gnome-wayland" and self.rd_path:
            self.bus.call_sync(
                "org.gnome.Mutter.RemoteDesktop",
                self.rd_path,
                "org.gnome.Mutter.RemoteDesktop.Session",
                "NotifyKeyboardKeysym",
                GLib.Variant("(ub)", (int(keysym), bool(down))),
                None,
                Gio.DBusCallFlags.NONE,
                1000,
                None,
            )

    def handle_command(self, cmd: dict) -> None:
        ctype = cmd.get("type", "")
        if not ctype:
            return

        if ctype == "quit":
            GLib.idle_add(lambda: (self.shutdown(), False)[1])
            return

        with self.lock:
            try:
                if ctype == "move":
                    self._move_pointer_locked(cmd.get("nx", 0.5), cmd.get("ny", 0.5))

                elif ctype == "button":
                    if "nx" in cmd and "ny" in cmd and cmd["nx"] is not None and cmd["ny"] is not None:
                        self._move_pointer_locked(cmd["nx"], cmd["ny"])
                    js_btn = int(cmd.get("button", 0))
                    ev_btn = JS_BTN_TO_EVDEV.get(js_btn, 0x110)
                    down = bool(cmd.get("down", False))
                    self._send_button_raw_locked(ev_btn, down)
                    if down:
                        self.pressed_buttons.add(ev_btn)
                    else:
                        self.pressed_buttons.discard(ev_btn)

                elif ctype == "scroll":
                    if "nx" in cmd and "ny" in cmd and cmd["nx"] is not None and cmd["ny"] is not None:
                        self._move_pointer_locked(cmd["nx"], cmd["ny"])
                    dx = int(clamp(int(cmd.get("dx", 0)), -5, 5))
                    dy = int(clamp(int(cmd.get("dy", 0)), -5, 5))
                    if self.backend == "gnome-wayland" and self.rd_path:
                        if dy != 0:
                            self.bus.call_sync(
                                "org.gnome.Mutter.RemoteDesktop",
                                self.rd_path,
                                "org.gnome.Mutter.RemoteDesktop.Session",
                                "NotifyPointerAxisDiscrete",
                                GLib.Variant("(ui)", (0, dy)),
                                None,
                                Gio.DBusCallFlags.NONE,
                                1000,
                                None,
                            )
                        if dx != 0:
                            self.bus.call_sync(
                                "org.gnome.Mutter.RemoteDesktop",
                                self.rd_path,
                                "org.gnome.Mutter.RemoteDesktop.Session",
                                "NotifyPointerAxisDiscrete",
                                GLib.Variant("(ui)", (1, dx)),
                                None,
                                Gio.DBusCallFlags.NONE,
                                1000,
                                None,
                            )
                    elif self.backend == "x11" and self.xdotool_bin and dy != 0:
                        btn = "5" if dy > 0 else "4"
                        subprocess.run([self.xdotool_bin, "click", btn], timeout=1, check=False)

                elif ctype == "key":
                    evdev = int(cmd.get("evdev", 0))
                    keysym = int(cmd.get("keysym", 0))
                    down = bool(cmd.get("down", False))
                    if evdev > 0:
                        self._send_keycode_raw_locked(evdev, down)
                        if down:
                            self.pressed_evdevs.add(evdev)
                        else:
                            self.pressed_evdevs.discard(evdev)
                    elif keysym > 0:
                        self._send_keysym_raw_locked(keysym, down)

                elif ctype == "combo":
                    evdevs = [int(k) for k in (cmd.get("evdevs") or []) if int(k) > 0]
                    for kc in evdevs:
                        self._send_keycode_raw_locked(kc, True)
                        time.sleep(0.012)
                    time.sleep(0.02)
                    for kc in reversed(evdevs):
                        self._send_keycode_raw_locked(kc, False)
                        time.sleep(0.01)

                elif ctype == "text":
                    text = str(cmd.get("text", ""))
                    if text:
                        if self.backend == "gnome-wayland" and self.rd_path:
                            for ch in text[:2048]:
                                ks = char_to_keysym(ch)
                                if ks > 0:
                                    self._send_keysym_raw_locked(ks, True)
                                    time.sleep(0.006)
                                    self._send_keysym_raw_locked(ks, False)
                                    time.sleep(0.006)
                        elif self.backend == "x11" and self.xdotool_bin:
                            subprocess.run([self.xdotool_bin, "type", "--delay", "12", "--", text[:2048]], timeout=10, check=False)

                elif ctype == "release_all":
                    self._release_all_inputs_locked()

                elif ctype == "wake":
                    # Wake blanked / idle GNOME monitor
                    if self.backend == "gnome-wayland" and self.rd_path:
                        try:
                            self.bus.call_sync(
                                "org.gnome.Mutter.RemoteDesktop",
                                self.rd_path,
                                "org.gnome.Mutter.RemoteDesktop.Session",
                                "NotifyPointerMotionRelative",
                                GLib.Variant("(dd)", (1.0, 0.0)),
                                None,
                                Gio.DBusCallFlags.NONE,
                                1000,
                                None,
                            )
                            self.bus.call_sync(
                                "org.gnome.Mutter.RemoteDesktop",
                                self.rd_path,
                                "org.gnome.Mutter.RemoteDesktop.Session",
                                "NotifyPointerMotionRelative",
                                GLib.Variant("(dd)", (-1.0, 0.0)),
                                None,
                                Gio.DBusCallFlags.NONE,
                                1000,
                                None,
                            )
                        except Exception:
                            pass

                elif ctype == "config":
                    need_restart = False
                    if "fps" in cmd and cmd["fps"]:
                        self.target_fps = int(clamp(int(cmd["fps"]), 5, 60))
                    if "quality" in cmd and cmd["quality"]:
                        self.quality = int(clamp(int(cmd["quality"]), 20, 95))
                        if self.jenc is not None:
                            self.jenc.set_property("quality", self.quality)
                    if "scale" in cmd and cmd["scale"]:
                        new_scale = clamp(float(cmd["scale"]), 0.35, 1.0)
                        if abs(new_scale - self.scale) > 0.02:
                            self.scale = new_scale
                            need_restart = True
                    if "cursor" in cmd and cmd["cursor"] is not None:
                        new_cur = bool(cmd["cursor"])
                        if new_cur != self.show_cursor:
                            self.show_cursor = new_cur
                            need_restart = True
                    if "monitor" in cmd and cmd["monitor"]:
                        new_mon = str(cmd["monitor"])
                        if new_mon != self.active_monitor:
                            self.requested_monitor = new_mon
                            need_restart = True

                    if need_restart:
                        GLib.idle_add(self._try_restart_idle)
                    elif self.pipeline is not None:
                        self._emit_meta_locked()

            except Exception as exc:
                send_json(PKT_ERROR, {"type": "error", "message": f"Lỗi thao tác ({ctype}): {exc}"})


def stdin_reader(helper: ScreenHelper) -> None:
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            helper.handle_command(cmd)
    except Exception:
        pass
    finally:
        GLib.idle_add(lambda: (helper.shutdown(), False)[1])


def main() -> None:
    helper = ScreenHelper()
    signal.signal(signal.SIGTERM, lambda *_: GLib.idle_add(lambda: (helper.shutdown(), False)[1]))
    signal.signal(signal.SIGINT, lambda *_: GLib.idle_add(lambda: (helper.shutdown(), False)[1]))

    helper.start()
    t = threading.Thread(target=stdin_reader, args=(helper,), daemon=True)
    t.start()
    helper.loop.run()


if __name__ == "__main__":
    main()
