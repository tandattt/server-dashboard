import os
import threading
import time
import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import Gtk, Gdk, GdkPixbuf, GLib

from api_client import APIClient, format_bytes
from theme import add_cls, make_btn, make_label, FeedbackManager


class ScreenStreamTab(Gtk.Box):
    """Native GTK3 interactive remote screen viewer & controller connected to NexusOps Go daemon."""

    def __init__(self, api: APIClient, fb: FeedbackManager):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=5)
        self.set_margin_top(6)
        self.set_margin_bottom(6)
        self.set_margin_start(8)
        self.set_margin_end(8)

        self.api = api
        self.fb = fb

        self.streaming = False
        self.interactive = False  # Safe default on local desktop to prevent self-click loop until toggled
        self.pixbuf = None
        self.last_jpeg = b""
        self.render_rect = (0.0, 0.0, 1.0, 1.0)
        self.last_move_ts = 0.0
        self.target_fps = 15

        # Single Compact Top Control Bar
        top = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=5), "card-subtle")
        top.pack_start(make_label("🖥 KVM", cls="title-md"), False, False, 2)

        self.lbl_status = add_cls(make_label("TẮT", cls="mono"), "pill-warn")
        top.pack_start(self.lbl_status, False, False, 2)

        self.lbl_stats = make_label("1280×720 • 0 KB/s", cls="mono muted", ellipsize=True)
        top.pack_start(self.lbl_stats, True, True, 4)

        for lbl, evdevs, cls in [
            ("Super", [125], "btn-cyan"),
            ("Alt+Tab", [56, 15], "btn"),
            ("Terminal", [29, 56, 20], "btn-emerald"),
            ("Alt+F4", [56, 62], "btn-rose"),
        ]:
            top.pack_start(
                make_btn(lbl, cls=cls, on_click=lambda _b, codes=evdevs: self._send_input({"type": "combo", "evdevs": codes})),
                False,
                False,
                0,
            )

        self.txt_entry = Gtk.Entry()
        self.txt_entry.set_width_chars(16)
        self.txt_entry.set_placeholder_text("Gõ nhanh...")
        self.txt_entry.connect("activate", lambda *_: self._send_quick_text())
        top.pack_start(self.txt_entry, False, False, 2)

        self.btn_interact = make_btn("👁 Chỉ xem", cls="btn-amber", on_click=lambda *_: self.toggle_interactive())
        self.btn_interact.set_tooltip_text("Bật/tắt điều khiển chuột & bàn phím trực tiếp")
        top.pack_start(self.btn_interact, False, False, 0)

        self.btn_toggle = make_btn("▶ Stream", cls="btn-cyan-solid", on_click=lambda *_: self.toggle_stream())
        top.pack_start(self.btn_toggle, False, False, 0)

        btn_snap = make_btn("📷", cls="btn", tooltip="Chụp ảnh vào Bộ nhớ tạm (Clipboard)", on_click=lambda *_: self.capture_to_clipboard())
        top.pack_start(btn_snap, False, False, 0)

        self.btn_save_file = make_btn("💾 Lưu vào máy...", cls="btn-emerald", on_click=lambda *_: self.save_screenshot_dialog())
        self.btn_save_file.set_no_show_all(True)
        self.btn_save_file.hide()
        top.pack_start(self.btn_save_file, False, False, 0)

        self.pack_start(top, False, False, 0)

        # Interactive Canvas
        self.drawing = Gtk.DrawingArea()
        self.drawing.set_can_focus(True)
        self.drawing.add_events(
            Gdk.EventMask.BUTTON_PRESS_MASK
            | Gdk.EventMask.BUTTON_RELEASE_MASK
            | Gdk.EventMask.POINTER_MOTION_MASK
            | Gdk.EventMask.SCROLL_MASK
            | Gdk.EventMask.KEY_PRESS_MASK
            | Gdk.EventMask.KEY_RELEASE_MASK
        )
        self.drawing.connect("draw", self._on_draw)
        self.drawing.connect("motion-notify-event", self._on_motion)
        self.drawing.connect("button-press-event", self._on_button, True)
        self.drawing.connect("button-release-event", self._on_button, False)
        self.drawing.connect("scroll-event", self._on_scroll)
        self.drawing.connect("key-press-event", self._on_key, True)
        self.drawing.connect("key-release-event", self._on_key, False)

        canvas_frame = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL), "card-subtle")
        canvas_frame.pack_start(self.drawing, True, True, 0)
        self.pack_start(canvas_frame, True, True, 0)

    def activate(self):
        self.api.call_async("GET", "/api/screen/status", on_success=self._on_status_loaded)

    def _on_status_loaded(self, st: dict):
        if st.get("enabled"):
            self.start_stream()
        else:
            self.stop_stream()

    def deactivate(self):
        if self.streaming:
            self.streaming = False
            self._send_input({"type": "release_all"})

    def toggle_stream(self):
        want_on = not self.streaming
        self.api.call_async(
            "POST",
            "/api/screen/toggle",
            body={"enabled": want_on},
            on_success=lambda st: self.start_stream() if st.get("enabled") else self.stop_stream(),
            on_error=lambda err: self.fb.toast("Lỗi đổi trạng thái Stream", err, "error"),
        )

    def start_stream(self):
        if self.streaming:
            return
        self.streaming = True
        self.btn_toggle.set_label("⏸ Tạm dừng")
        self.lbl_status.set_text("LIVE STREAM")
        ctx = self.lbl_status.get_style_context()
        ctx.remove_class("pill-warn")
        ctx.add_class("pill-online")
        t = threading.Thread(target=self._stream_worker, daemon=True)
        t.start()

    def stop_stream(self):
        self.streaming = False
        self._send_input({"type": "release_all"})
        self.btn_toggle.set_label("▶ Bắt đầu Stream")
        self.lbl_status.set_text("TẠM DỪNG")
        ctx = self.lbl_status.get_style_context()
        ctx.remove_class("pill-online")
        ctx.add_class("pill-warn")

    def toggle_interactive(self):
        self.interactive = not self.interactive
        ctx = self.btn_interact.get_style_context()
        if self.interactive:
            self.btn_interact.set_label("🖱 Đang Thao tác")
            ctx.remove_class("btn-amber")
            ctx.add_class("btn-cyan")
            self.drawing.grab_focus()
        else:
            self.btn_interact.set_label("👁 Chỉ xem")
            ctx.remove_class("btn-cyan")
            ctx.add_class("btn-amber")
            self._send_input({"type": "release_all"})

    def _stream_worker(self):
        bytes_acc = 0
        frames_acc = 0
        stat_t0 = time.monotonic()

        while self.streaming:
            t0 = time.monotonic()
            try:
                raw_jpg, hdrs = self.api.fetch_screen_frame_sync(timeout=4.0)
                if raw_jpg:
                    loader = GdkPixbuf.PixbufLoader.new_with_type("jpeg")
                    loader.write(raw_jpg)
                    loader.close()
                    pb = loader.get_pixbuf()
                    bytes_acc += len(raw_jpg)
                    frames_acc += 1
                    now = time.monotonic()
                    stat_txt = None
                    if now - stat_t0 >= 1.0:
                        dt = now - stat_t0
                        rate = bytes_acc / dt
                        fps = int(round(frames_acc / dt))
                        sw, sh = hdrs.get("streamW", 0), hdrs.get("streamH", 0)
                        mon = hdrs.get("monitor", "")
                        stat_txt = f"{mon} • {sw}×{sh} • {fps} FPS • {format_bytes(rate)}/s"
                        bytes_acc = 0
                        frames_acc = 0
                        stat_t0 = now
                    GLib.idle_add(self._apply_frame, pb, raw_jpg, stat_txt)
            except Exception:
                time.sleep(0.5)

            elapsed = time.monotonic() - t0
            wait_s = max(0.01, (1.0 / float(self.target_fps)) - elapsed)
            time.sleep(wait_s)

    def _apply_frame(self, pb, raw_jpg: bytes, stat_txt):
        self.pixbuf = pb
        self.last_jpeg = raw_jpg
        if stat_txt:
            self.lbl_stats.set_text(stat_txt)
        self.drawing.queue_draw()
        return False

    def _on_draw(self, widget, cr: cairo.Context):
        alloc = widget.get_allocation()
        aw, ah = float(alloc.width), float(alloc.height)
        cr.set_source_rgb(0.01, 0.02, 0.05)
        cr.paint()

        if not self.pixbuf:
            cr.set_source_rgb(0.58, 0.64, 0.72)
            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            cr.set_font_size(13)
            msg = "Đang kết nối khung hình PipeWire..." if self.streaming else "Đã tạm dừng Stream Màn Hình (Nhấn 'Bắt đầu Stream' để xem)"
            ext = cr.text_extents(msg)
            cr.move_to(max(12, (aw - ext.width) / 2), ah / 2)
            cr.show_text(msg)
            return False

        pw = float(self.pixbuf.get_width())
        ph = float(self.pixbuf.get_height())
        if pw <= 0 or ph <= 0:
            return False

        scale = min(aw / pw, ah / ph)
        dw = pw * scale
        dh = ph * scale
        ox = (aw - dw) / 2.0
        oy = (ah - dh) / 2.0
        self.render_rect = (ox, oy, dw, dh)

        cr.save()
        cr.translate(ox, oy)
        cr.scale(scale, scale)
        Gdk.cairo_set_source_pixbuf(cr, self.pixbuf, 0, 0)
        cr.paint()
        cr.restore()
        return False

    def _coords_to_norm(self, x: float, y: float):
        ox, oy, dw, dh = self.render_rect
        if dw <= 1 or dh <= 1:
            return None
        if x < ox or x > ox + dw or y < oy or y > oy + dh:
            return None
        nx = max(0.0, min(1.0, (x - ox) / dw))
        ny = max(0.0, min(1.0, (y - oy) / dh))
        return nx, ny

    def _send_input(self, payload: dict):
        self.api.call_async("POST", "/api/screen/input", body=payload, timeout=3.0)

    def _on_motion(self, _w, ev):
        if not self.streaming or not self.interactive:
            return False
        now = time.monotonic()
        if now - self.last_move_ts < 0.03:
            return False
        pos = self._coords_to_norm(ev.x, ev.y)
        if pos:
            self.last_move_ts = now
            self._send_input({"type": "move", "nx": pos[0], "ny": pos[1]})
        return False

    def _on_button(self, _w, ev, down: bool):
        self.drawing.grab_focus()
        if not self.streaming or not self.interactive:
            return False
        if ev.type != Gdk.EventType.BUTTON_PRESS and ev.type != Gdk.EventType.BUTTON_RELEASE:
            return False
        pos = self._coords_to_norm(ev.x, ev.y)
        if not pos and down:
            return False
        # GTK button: 1=left, 2=middle, 3=right -> JS button: 0=left, 1=middle, 2=right
        btn_map = {1: 0, 2: 1, 3: 2}
        js_btn = btn_map.get(ev.button, 0)
        msg = {"type": "button", "button": js_btn, "down": down}
        if pos:
            msg["nx"], msg["ny"] = pos[0], pos[1]
        self._send_input(msg)
        return True

    def _on_scroll(self, _w, ev):
        if not self.streaming or not self.interactive:
            return False
        dy, dx = 0, 0
        if ev.direction == Gdk.ScrollDirection.UP:
            dy = -1
        elif ev.direction == Gdk.ScrollDirection.DOWN:
            dy = 1
        elif ev.direction == Gdk.ScrollDirection.LEFT:
            dx = -1
        elif ev.direction == Gdk.ScrollDirection.RIGHT:
            dx = 1
        if dx or dy:
            pos = self._coords_to_norm(ev.x, ev.y)
            msg = {"type": "scroll", "dx": dx, "dy": dy}
            if pos:
                msg["nx"], msg["ny"] = pos[0], pos[1]
            self._send_input(msg)
        return True

    def _on_key(self, _w, ev, down: bool):
        if not self.streaming or not self.interactive:
            return False
        # Linux XKB hardware_keycode = evdev + 8
        evdev = int(ev.hardware_keycode) - 8
        if evdev > 0:
            self._send_input({"type": "key", "evdev": evdev, "down": down})
            return True
        return False

    def _send_quick_text(self):
        txt = self.txt_entry.get_text()
        if not txt:
            return
        self._send_input({"type": "text", "text": txt + "\n"})
        self.txt_entry.set_text("")
        self.fb.toast("Đã gửi văn bản lên màn hình", "", "success")

    def capture_to_clipboard(self):
        if not self.pixbuf or not self.last_jpeg:
            self.fb.toast("Chưa có khung hình", "Hãy bật Stream trước khi chụp ảnh.", "warning")
            return
        self._captured_jpeg = bytes(self.last_jpeg)
        cb = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        cb.set_image(self.pixbuf)
        cb.store()
        self.btn_save_file.show()
        if getattr(self, "_save_hide_timer", None):
            GLib.source_remove(self._save_hide_timer)
        self._save_hide_timer = GLib.timeout_add(7000, self._auto_hide_save_btn)
        self.fb.toast("Đã copy ảnh vào Clipboard (Ctrl+V để dán)", "Nhấn nút '💾 Lưu vào máy...' trong 7 giây nếu muốn chọn nơi lưu tệp.", "success")

    def _auto_hide_save_btn(self):
        self._save_hide_timer = None
        self.btn_save_file.hide()
        return False

    def save_screenshot_dialog(self):
        raw_data = getattr(self, "_captured_jpeg", None) or self.last_jpeg
        if not raw_data:
            self.fb.toast("Chưa có ảnh chụp", "Hãy bấm nút 📷 trước.", "warning")
            return
        parent = self.get_toplevel()
        dlg = Gtk.FileChooserDialog(
            title="Chọn nơi lưu ảnh chụp màn hình",
            parent=parent if isinstance(parent, Gtk.Window) else None,
            action=Gtk.FileChooserAction.SAVE,
        )
        dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_SAVE, Gtk.ResponseType.OK)
        dlg.set_do_overwrite_confirmation(True)
        dlg.set_current_folder(os.path.expanduser("~/Pictures"))
        dlg.set_current_name(time.strftime("nexusops-screen-%Y%m%d-%H%M%S.jpg"))
        resp = dlg.run()
        fpath = dlg.get_filename()
        dlg.destroy()
        if resp == Gtk.ResponseType.OK and fpath:
            try:
                with open(fpath, "wb") as f:
                    f.write(raw_data)
                self.btn_save_file.hide()
                self.fb.toast("Đã lưu ảnh thành công", fpath, "success")
            except Exception as e:
                self.fb.toast("Lỗi lưu ảnh", str(e), "error")
