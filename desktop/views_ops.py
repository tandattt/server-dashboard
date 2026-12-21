import os
import threading
import urllib.parse
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('GdkPixbuf', '2.0')
gi.require_version('Vte', '2.91')
from gi.repository import Gtk, Gdk, GdkPixbuf, GLib, Pango, Vte

from api_client import APIClient, format_bytes, format_uptime
from theme import add_cls, make_btn, make_label, FeedbackManager


def clear_box(box: Gtk.Container):
    for ch in box.get_children():
        box.remove(ch)


class ProcessesServicesTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.mode = "processes"
        self.proc_sort = "cpu"
        self.processes = []
        self.services = []

        # Header
        hbar = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card")
        hbar.pack_start(make_btn("⚡ Tiến trình", cls="btn-cyan", on_click=lambda *_: self.set_mode("processes")), False, False, 0)
        hbar.pack_start(make_btn("⚙ Systemd", cls="btn-amber", on_click=lambda *_: self.set_mode("services")), False, False, 0)

        self.search_entry = Gtk.Entry()
        self.search_entry.set_placeholder_text("Tìm tiến trình, PID, user hoặc systemd unit...")
        self.search_entry.connect("changed", lambda *_: self.reload())
        hbar.pack_start(self.search_entry, True, True, 4)

        self.chk_featured = Gtk.CheckButton(label="Cốt lõi")
        self.chk_featured.connect("toggled", lambda *_: self.reload())
        hbar.pack_start(self.chk_featured, False, False, 0)

        hbar.pack_end(make_btn("⟳", cls="btn", tooltip="Làm mới", on_click=lambda *_: self.reload()), False, False, 0)
        self.pack_start(hbar, False, False, 0)

        # Action Subbar
        self.subbar = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8), "card-subtle")
        self.pack_start(self.subbar, False, False, 0)

        # Table viewport
        sw = Gtk.ScrolledWindow()
        sw.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.table_holder = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        sw.add(self.table_holder)
        self.pack_start(sw, True, True, 0)

        self.selected_pid = None
        self.selected_pname = ""
        self.selected_unit = ""

    def set_mode(self, m: str):
        self.mode = m
        self.reload()

    def reload(self):
        q = urllib.parse.quote(self.search_entry.get_text().strip())
        if self.mode == "processes":
            self.chk_featured.hide()
            self.api.call_async(
                "GET",
                f"/api/processes?search={q}&sort={self.proc_sort}&limit=130",
                on_success=self._render_processes,
                on_error=lambda err: self.fb.toast("Lỗi đọc danh sách tiến trình", err, "error"),
            )
        else:
            self.chk_featured.show()
            feat = "true" if self.chk_featured.get_active() else "false"
            self.api.call_async(
                "GET",
                f"/api/services?search={q}&featured={feat}",
                on_success=self._render_services,
                on_error=lambda err: self.fb.toast("Lỗi đọc dịch vụ Systemd", err, "error"),
            )

    def _render_processes(self, res: dict):
        self.processes = res.get("processes") or []
        clear_box(self.subbar)
        self.subbar.pack_start(make_label("Sắp xếp:", cls="muted"), False, False, 0)
        for sid, slbl in [("cpu", "CPU%"), ("mem", "RAM"), ("pid", "PID"), ("uptime", "Uptime")]:
            cls = "btn-cyan" if self.proc_sort == sid else "btn"
            self.subbar.pack_start(make_btn(slbl, cls=cls, on_click=lambda _b, s=sid: self._set_sort(s)), False, False, 0)

        self.lbl_sel_proc = make_label("Chọn 1 dòng tiến trình bên dưới", cls="mono muted", ellipsize=True)
        self.subbar.pack_start(self.lbl_sel_proc, True, True, 6)
        self.subbar.pack_end(make_btn("☠ KILL", cls="btn-rose", on_click=lambda *_: self._signal_selected("SIGKILL")), False, False, 0)
        self.subbar.pack_end(make_btn("■ TERM", cls="btn-amber", on_click=lambda *_: self._signal_selected("SIGTERM")), False, False, 0)
        self.subbar.show_all()

        clear_box(self.table_holder)
        store = Gtk.ListStore(int, str, str, str, str, int, str, str)
        for p in self.processes:
            store.append([
                int(p["pid"]),
                p.get("user", ""),
                p.get("name", ""),
                f"{p.get('cpuPercent', 0):.1f}%",
                f"{format_bytes(p.get('rssBytes', 0))} ({p.get('memPercent', 0):.1f}%)",
                int(p.get("threads", 0)),
                format_uptime(p.get("uptimeSec", 0)),
                p.get("command", ""),
            ])

        tv = Gtk.TreeView(model=store)
        for idx, title in enumerate(["PID", "User", "Tên tiến trình", "CPU %", "RAM (RSS)", "Threads", "Uptime", "Lệnh khởi chạy"]):
            r = Gtk.CellRendererText()
            if idx == 7:
                r.set_property("ellipsize", Pango.EllipsizeMode.END)
            col = Gtk.TreeViewColumn(title, r, text=idx)
            col.set_resizable(True)
            tv.append_column(col)

        sel = tv.get_selection()
        sel.connect("changed", self._on_proc_selected)
        self.table_holder.pack_start(tv, True, True, 0)
        self.table_holder.show_all()

    def _set_sort(self, s: str):
        self.proc_sort = s
        self.reload()

    def _on_proc_selected(self, selection):
        model, treeiter = selection.get_selected()
        if treeiter:
            self.selected_pid = model[treeiter][0]
            self.selected_pname = model[treeiter][2]
            self.lbl_sel_proc.set_text(f"Đang chọn: {self.selected_pname} (PID {self.selected_pid})")

    def _signal_selected(self, sig: str):
        if not self.selected_pid:
            self.fb.toast("Chưa chọn tiến trình", "Hãy bấm chọn 1 dòng tiến trình trong bảng trước.", "warning")
            return
        pid, pname = self.selected_pid, self.selected_pname
        self.fb.confirm(
            "Buộc dừng tiến trình" if sig == "SIGKILL" else "Dừng tiến trình an toàn",
            f"Hệ thống sẽ gửi tín hiệu {sig} tới tiến trình đang chọn.",
            target=f"{pname} (PID {pid})",
            confirm_text=f"Gửi {sig}",
            danger=(sig == "SIGKILL"),
            on_confirm=lambda: self.api.call_async(
                "POST",
                "/api/processes/signal",
                body={"pid": pid, "signal": sig},
                on_success=lambda _: (self.fb.toast(f"Đã gửi {sig}", f"{pname} (PID {pid})", "success"), self.reload()),
                on_error=lambda err: self.fb.toast(f"Không thể gửi {sig}", err, "error"),
            ),
        )

    def _render_services(self, res: dict):
        self.services = res.get("services") or []
        clear_box(self.subbar)
        self.lbl_sel_svc = make_label("Chọn 1 dịch vụ Systemd", cls="mono muted", ellipsize=True)
        self.subbar.pack_start(self.lbl_sel_svc, True, True, 0)
        self.subbar.pack_end(make_btn("📜 Logs", cls="btn-cyan", on_click=lambda *_: self._logs_selected_svc()), False, False, 0)
        self.subbar.pack_end(make_btn("■ Stop", cls="btn-rose", on_click=lambda *_: self._act_selected_svc("stop")), False, False, 0)
        self.subbar.pack_end(make_btn("↻ Restart", cls="btn-amber", on_click=lambda *_: self._act_selected_svc("restart")), False, False, 0)
        self.subbar.pack_end(make_btn("▶ Start", cls="btn-emerald", on_click=lambda *_: self._act_selected_svc("start")), False, False, 0)
        self.subbar.show_all()

        clear_box(self.table_holder)
        store = Gtk.ListStore(str, str, str, str)
        for s in self.services:
            star = "★ " if s.get("featured") else "   "
            store.append([
                f"{star}{s.get('unit', '')}",
                f"{s.get('active', '')} ({s.get('sub', '')})",
                s.get("description", ""),
                s.get("unit", ""),
            ])

        tv = Gtk.TreeView(model=store)
        for idx, title in enumerate(["Systemd Unit", "Trạng thái", "Mô tả dịch vụ"]):
            r = Gtk.CellRendererText()
            col = Gtk.TreeViewColumn(title, r, text=idx)
            col.set_resizable(True)
            tv.append_column(col)

        tv.get_selection().connect("changed", self._on_svc_selected)
        tv.connect("row-activated", lambda *_a: self._logs_selected_svc())
        self.table_holder.pack_start(tv, True, True, 0)
        self.table_holder.show_all()

    def _on_svc_selected(self, selection):
        model, treeiter = selection.get_selected()
        if treeiter:
            self.selected_unit = model[treeiter][3]
            self.lbl_sel_svc.set_text(f"Đang chọn: {self.selected_unit}")

    def _act_selected_svc(self, action: str):
        if not self.selected_unit:
            self.fb.toast("Chưa chọn dịch vụ", "Hãy bấm chọn 1 dòng Systemd Unit trong bảng.", "warning")
            return
        unit = self.selected_unit
        self.fb.confirm(
            "Điều khiển Dịch vụ Systemd",
            f"Thực thi lệnh 'systemctl {action} {unit}'?",
            target=unit,
            confirm_text=f"{action.upper()} Service",
            danger=(action == "stop"),
            on_confirm=lambda: self.api.call_async(
                "POST",
                "/api/services/action",
                body={"unit": unit, "action": action},
                on_success=lambda _: (self.fb.toast(f"Đã {action} dịch vụ", unit, "success"), self.reload()),
                on_error=lambda err: self.fb.toast(f"Không thể {action} {unit}", err, "error"),
            ),
        )

    def _logs_selected_svc(self):
        if not self.selected_unit:
            self.fb.toast("Chưa chọn dịch vụ", "Hãy chọn 1 dịch vụ để xem nhật ký.", "warning")
            return
        unit = self.selected_unit
        self.api.call_async(
            "GET",
            f"/api/services/logs?unit={urllib.parse.quote(unit)}&lines=200",
            on_success=lambda r: self.fb.show_text_viewer(f"journalctl -u {unit}", r.get("logs") or "(Không có log)"),
            on_error=lambda err: self.fb.toast("Lỗi đọc Journalctl", err, "error"),
        )


class StorageTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager, on_open_terminal):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.on_open_terminal = on_open_terminal
        self.current_path = "/home/tdat/src"
        self.parent_path = ""
        self.entries = []

        # Bookmarks bar (FlowBox so it wraps instead of stretching horizontally!)
        self.roots_box = Gtk.FlowBox()
        self.roots_box.set_selection_mode(Gtk.SelectionMode.NONE)
        self.roots_box.set_min_children_per_line(1)
        self.roots_box.set_max_children_per_line(5)
        self.roots_box.set_column_spacing(6)
        self.roots_box.set_row_spacing(6)
        self.pack_start(self.roots_box, False, False, 0)

        # Split Paned: Left Directory Tree | Right Native Code/Image Previewer
        paned = Gtk.Paned(orientation=Gtk.Orientation.HORIZONTAL)
        paned.set_position(370)

        left_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        nav_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.btn_up = make_btn("↑ Lên cha", cls="btn", on_click=lambda *_: self.open_dir(self.parent_path) if self.parent_path else None)
        self.lbl_cur_path = make_label(self.current_path, cls="mono", ellipsize=True)
        nav_row.pack_start(self.btn_up, False, False, 0)
        nav_row.pack_start(self.lbl_cur_path, True, True, 0)
        nav_row.pack_end(
            make_btn(">_ Terminal", cls="btn-cyan", on_click=lambda *_: self.on_open_terminal(self.current_path)),
            False,
            False,
            0,
        )
        left_card.pack_start(nav_row, False, False, 0)

        sw_left = Gtk.ScrolledWindow()
        sw_left.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.store = Gtk.ListStore(str, str, str, int)
        self.tv = Gtk.TreeView(model=self.store)
        for idx, t in enumerate(["Loại", "Tên tệp / thư mục", "Kích thước"]):
            r = Gtk.CellRendererText()
            if idx == 1:
                r.set_property("ellipsize", Pango.EllipsizeMode.END)
            col = Gtk.TreeViewColumn(t, r, text=idx)
            col.set_resizable(True)
            self.tv.append_column(col)
        self.tv.connect("row-activated", self._on_row_activated)
        self.tv.get_selection().connect("changed", self._on_row_selected)
        sw_left.add(self.tv)
        left_card.pack_start(sw_left, True, True, 0)
        paned.pack1(left_card, True, False)

        # Right Preview Card (TextView + Native GdkPixbuf Image)
        right_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        self.lbl_preview_title = make_label("Chọn tệp bên trái để xem nội dung hoặc ảnh cảnh báo AI", cls="title-md mono", ellipsize=True)
        right_card.pack_start(self.lbl_preview_title, False, False, 0)

        self.preview_stack = Gtk.Stack()
        self.preview_stack.set_hhomogeneous(False)
        self.preview_stack.set_vhomogeneous(False)

        sw_txt = Gtk.ScrolledWindow()
        self.text_view = add_cls(Gtk.TextView(), "code-view")
        self.text_view.set_editable(False)
        self.text_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        self.text_view.set_left_margin(10)
        self.text_view.set_top_margin(8)
        sw_txt.add(self.text_view)
        self.preview_stack.add_named(sw_txt, "text")

        sw_img = Gtk.ScrolledWindow()
        self.img_widget = Gtk.Image()
        sw_img.add(self.img_widget)
        self.preview_stack.add_named(sw_img, "image")

        right_card.pack_start(self.preview_stack, True, True, 0)
        paned.pack2(right_card, True, False)

        self.pack_start(paned, True, True, 0)

    def reload(self, path_override=None):
        self.api.call_async("GET", "/api/storage/roots", on_success=self._render_roots)
        self.open_dir(path_override or self.current_path)

    def _render_roots(self, res: dict):
        clear_box(self.roots_box)
        for r in res.get("roots") or []:
            if not r.get("exists"):
                continue
            short_name = os.path.basename(r["path"]) or r["path"]
            b = make_btn(
                f"💾 {short_name} ({format_bytes(r.get('totalBytes', 0))})",
                cls="btn",
                tooltip=f"{r['label']} — {r.get('fileCount', 0)} tệp",
                on_click=lambda _b, p=r["path"]: self.open_dir(p),
            )
            self.roots_box.add(b)
        self.roots_box.show_all()

    def open_dir(self, path: str):
        if not path:
            return
        self.api.call_async(
            "GET",
            f"/api/storage/browse?path={urllib.parse.quote(path)}",
            on_success=self._on_dir_loaded,
            on_error=lambda err: self.fb.toast("Không thể mở thư mục", err, "error"),
        )

    def _on_dir_loaded(self, res: dict):
        self.current_path = res.get("currentPath", "")
        self.parent_path = res.get("parentPath", "")
        self.lbl_cur_path.set_text(self.current_path)
        self.btn_up.set_sensitive(bool(self.parent_path))

        self.entries = res.get("entries") or []
        self.store.clear()
        for idx, e in enumerate(self.entries):
            icon = "📁" if e.get("isDir") else ("🖼" if e.get("isImage") else ("📄" if e.get("isText") else "📦"))
            sz = "DIR" if e.get("isDir") else format_bytes(e.get("size", 0))
            self.store.append([icon, e.get("name", ""), sz, idx])

    def _on_row_activated(self, view, path, _col):
        idx = view.get_model()[path][3]
        entry = self.entries[idx]
        if entry.get("isDir"):
            self.open_dir(entry["path"])

    def _on_row_selected(self, selection):
        model, it = selection.get_selected()
        if not it:
            return
        entry = self.entries[model[it][3]]
        if entry.get("isDir"):
            return

        self.lbl_preview_title.set_text(f"{entry['name']}  ({format_bytes(entry.get('size', 0))})")
        if entry.get("isText"):
            self.preview_stack.set_visible_child_name("text")
            self.text_view.get_buffer().set_text("Đang tải nội dung...")
            self.api.call_async(
                "GET",
                f"/api/storage/preview?path={urllib.parse.quote(entry['path'])}",
                on_success=lambda r: self.text_view.get_buffer().set_text(r.get("content", "")),
                on_error=lambda err: self.text_view.get_buffer().set_text(f"Lỗi đọc tệp: {err}"),
            )
        elif entry.get("isImage"):
            self.preview_stack.set_visible_child_name("image")
            self._load_image_native(entry["path"])
        else:
            self.preview_stack.set_visible_child_name("text")
            self.text_view.get_buffer().set_text(f"Tệp nhị phân: {entry['path']}")

    def _load_image_native(self, file_path: str):
        def worker():
            try:
                # Read local path directly if accessible (zero HTTP copy!), fallback to API raw endpoint
                if os.path.exists(file_path) and os.access(file_path, os.R_OK):
                    pix = GdkPixbuf.Pixbuf.new_from_file_at_scale(file_path, 620, 480, True)
                else:
                    raw = self.api.fetch_raw_bytes_sync(file_path)
                    loader = GdkPixbuf.PixbufLoader()
                    loader.write(raw)
                    loader.close()
                    pix = loader.get_pixbuf()
                    if pix and (pix.get_width() > 620 or pix.get_height() > 480):
                        ratio = min(620.0 / pix.get_width(), 480.0 / pix.get_height())
                        pix = pix.scale_simple(int(pix.get_width() * ratio), int(pix.get_height() * ratio), GdkPixbuf.InterpType.BILINEAR)
                GLib.idle_add(self.img_widget.set_from_pixbuf, pix)
            except Exception as e:
                GLib.idle_add(self.fb.toast, "Không thể hiển thị ảnh", str(e), "error")

        threading.Thread(target=worker, daemon=True).start()


class TerminalTab(Gtk.Box):
    """Ultra-lightweight Native VTE Linux PTY Terminal (~2MB RAM) synced with Server Saved Quick Commands."""

    QUICK_DIRS = [
        "/home/tdat/src",
        "/home/tdat/container",
        "/home/tdat/src/Camera",
        "/home/tdat/src/image-storage-hub",
        "/home/tdat/storage",
        "/etc/cloudflared",
        "/etc/nginx",
    ]

    COLOR_CLS = {
        "slate": "btn",
        "cyan": "btn-cyan",
        "emerald": "btn-emerald",
        "amber": "btn-amber",
        "rose": "btn-rose",
        "purple": "btn-purple",
    }

    def __init__(self, api: APIClient, fb: FeedbackManager):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.cwd = "/home/tdat/src"
        self.snippets = []
        self.manage_mode = False
        self.editing_id = ""

        # Top control bar (compact, never overflows width)
        top = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card")
        top.pack_start(make_label(">_ Terminal", cls="title-md"), False, False, 0)
        top.pack_start(make_label("PTY", cls="pill-online mono"), False, False, 0)

        self.dir_entry = Gtk.Entry()
        self.dir_entry.set_text(self.cwd)
        self.dir_entry.connect("activate", lambda *_: self.open_at_dir(self.dir_entry.get_text().strip()))
        top.pack_start(self.dir_entry, True, True, 2)
        top.pack_start(make_btn("Chuyển", cls="btn", on_click=lambda *_: self.open_at_dir(self.dir_entry.get_text().strip())), False, False, 0)

        for qd in ["/home/tdat/src", "/home/tdat/container", "/etc/cloudflared"]:
            short = os.path.basename(qd)
            top.pack_start(make_btn(short, cls="btn mono", tooltip=qd, on_click=lambda _b, d=qd: self.open_at_dir(d)), False, False, 0)

        top.pack_end(make_btn("↻ Bash mới", cls="btn-cyan", on_click=lambda *_: self.spawn_shell(self.cwd)), False, False, 0)
        self.pack_start(top, False, False, 0)

        # Synced Saved Quick Commands Card (Vertical stack so FlowBox wraps cleanly at any window width!)
        snip_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        s_hdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        s_hdr.pack_start(make_label("⚡ Lệnh nhanh đã lưu (bấm để chạy):", cls="title-md"), True, True, 0)
        self.btn_manage = make_btn("⚙ Sửa / Xóa nút", cls="btn", on_click=lambda *_: self._toggle_manage())
        s_hdr.pack_end(self.btn_manage, False, False, 0)
        snip_card.pack_start(s_hdr, False, False, 0)

        self.snippets_flow = Gtk.FlowBox()
        self.snippets_flow.set_selection_mode(Gtk.SelectionMode.NONE)
        self.snippets_flow.set_min_children_per_line(1)
        self.snippets_flow.set_max_children_per_line(8)
        self.snippets_flow.set_column_spacing(5)
        self.snippets_flow.set_row_spacing(5)
        snip_card.pack_start(self.snippets_flow, False, False, 0)

        # Always-visible Custom Command Input Box (2 clean lines so command box is wide without stretching window!)
        self.form_box = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card-subtle")
        f_row1 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        f_row1.pack_start(make_label("➕ Lưu lệnh:", cls="muted"), False, False, 0)

        self.entry_label = Gtk.Entry()
        self.entry_label.set_placeholder_text("Tên nút (VD: Log Camera)")
        self.entry_label.set_width_chars(18)

        self.entry_cmd = Gtk.Entry()
        self.entry_cmd.set_placeholder_text("Nhập câu lệnh Bash muốn lưu (VD: docker logs --tail 50 camera-v3)")
        self.entry_cmd.get_style_context().add_class("mono")
        self.entry_cmd.connect("activate", lambda *_: self._save_form(False))

        f_row1.pack_start(self.entry_label, False, False, 0)
        f_row1.pack_start(self.entry_cmd, True, True, 0)
        self.form_box.pack_start(f_row1, False, False, 0)

        f_row2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self.chk_enter = Gtk.CheckButton(label="Tự nhấn Enter khi bấm")
        self.chk_enter.set_active(True)

        self.combo_color = Gtk.ComboBoxText()
        for cid, clbl in [("cyan", "Màu: Xanh dương"), ("emerald", "Màu: Xanh lá"), ("amber", "Màu: Vàng"), ("rose", "Màu: Đỏ"), ("purple", "Màu: Tím"), ("slate", "Màu: Mặc định")]:
            self.combo_color.append(cid, clbl)
        self.combo_color.set_active_id("cyan")

        self.btn_save_cmd = make_btn("+ Lưu vào Lệnh nhanh", cls="btn-cyan-solid", on_click=lambda *_: self._save_form(False))
        self.btn_cancel_edit = make_btn("Hủy sửa", cls="btn", on_click=lambda *_: self._open_form(None))

        f_row2.pack_start(self.chk_enter, False, False, 0)
        f_row2.pack_start(self.combo_color, False, False, 0)
        f_row2.pack_end(self.btn_save_cmd, False, False, 0)
        f_row2.pack_end(make_btn("▶ Lưu & Chạy", cls="btn-emerald", on_click=lambda *_: self._save_form(True)), False, False, 0)
        f_row2.pack_end(self.btn_cancel_edit, False, False, 0)
        self.form_box.pack_start(f_row2, False, False, 0)

        snip_card.pack_start(self.form_box, False, False, 0)
        self.pack_start(snip_card, False, False, 0)

        # Native VTE Terminal widget
        term_frame = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL), "card")
        self.vte = Vte.Terminal()
        self.vte.set_scrollback_lines(5000)
        self.vte.set_font(Pango.FontDescription("Monospace 11"))

        bg = Gdk.RGBA()
        bg.parse("#020617")
        fg = Gdk.RGBA()
        fg.parse("#e2e8f0")
        self.vte.set_color_background(bg)
        self.vte.set_color_foreground(fg)
        self.vte.connect("key-press-event", self._on_term_key)

        sw_term = Gtk.ScrolledWindow()
        sw_term.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        sw_term.add(self.vte)
        term_frame.pack_start(sw_term, True, True, 0)
        self.pack_start(term_frame, True, True, 0)

        self.connect("realize", lambda *_: self.btn_cancel_edit.hide())
        self.spawn_shell(self.cwd)

    def _on_term_key(self, term, ev):
        # Support Ctrl+Shift+C and Ctrl+Shift+V
        ctrl_shift = (ev.state & Gdk.ModifierType.CONTROL_MASK) and (ev.state & Gdk.ModifierType.SHIFT_MASK)
        if ctrl_shift and ev.keyval in (Gdk.KEY_C, Gdk.KEY_c):
            self.vte.copy_clipboard_format(Vte.Format.TEXT)
            return True
        if ctrl_shift and ev.keyval in (Gdk.KEY_V, Gdk.KEY_v):
            self.vte.paste_clipboard()
            return True
        return False

    def spawn_shell(self, cwd: str):
        if not os.path.isdir(cwd):
            cwd = os.path.expanduser("~")
        self.cwd = cwd
        self.dir_entry.set_text(cwd)
        shell = os.environ.get("SHELL", "/bin/bash")
        self.vte.reset(True, True)
        self.vte.spawn_async(
            Vte.PtyFlags.DEFAULT,
            cwd,
            [shell, "-l"],
            ["TERM=xterm-256color", "COLORTERM=truecolor"],
            GLib.SpawnFlags.DEFAULT,
            None,
            None,
            -1,
            None,
            None,
        )

    def open_at_dir(self, cwd: str):
        if not os.path.isdir(cwd):
            self.fb.toast("Thư mục không tồn tại", cwd, "error")
            return
        self.cwd = cwd
        self.dir_entry.set_text(cwd)
        self.vte.feed_child(f'cd "{cwd}"\n'.encode("utf-8"))
        self.vte.grab_focus()

    def reload_snippets(self):
        self.api.call_async("GET", "/api/terminal/snippets", on_success=self._on_snippets)

    def _on_snippets(self, res: dict):
        self.snippets = res.get("snippets") or []
        self._render_snippets()

    def _render_snippets(self):
        clear_box(self.snippets_flow)
        for s in self.snippets:
            cls = self.COLOR_CLS.get(s.get("color", "slate"), "btn")
            lbl = s.get("label", "") + ("" if s.get("autoEnter", True) else " [điền]")
            hbox = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=2)
            main_b = make_btn(
                lbl,
                cls=f"{cls} mono",
                tooltip=s.get("command", ""),
                on_click=lambda _b, item=s: self._open_form(item) if self.manage_mode else self._run_snippet(item),
            )
            hbox.pack_start(main_b, False, False, 0)
            if self.manage_mode:
                hbox.pack_start(
                    make_btn("✕", cls="btn-rose", tooltip="Xóa lệnh này", on_click=lambda _b, item=s: self._delete_snippet(item)),
                    False,
                    False,
                    0,
                )
            self.snippets_flow.add(hbox)
        self.snippets_flow.show_all()

    def _run_snippet(self, s: dict):
        cmd = s.get("command", "")
        if s.get("autoEnter", True):
            cmd += "\n"
        self.vte.feed_child(cmd.encode("utf-8"))
        self.vte.grab_focus()

    def _toggle_manage(self):
        self.manage_mode = not self.manage_mode
        self.btn_manage.set_label("✓ Xong" if self.manage_mode else "⚙ Sửa / Xóa")
        self._render_snippets()

    def _open_form(self, item):
        if item:
            self.editing_id = item.get("id", "")
            self.entry_label.set_text(item.get("label", ""))
            self.entry_cmd.set_text(item.get("command", ""))
            self.chk_enter.set_active(bool(item.get("autoEnter", True)))
            self.combo_color.set_active_id(item.get("color", "cyan"))
            self.btn_save_cmd.set_label("✓ Cập nhật lệnh")
            self.btn_cancel_edit.show()
            self.entry_label.grab_focus()
        else:
            self.editing_id = ""
            self.entry_label.set_text("")
            self.entry_cmd.set_text("")
            self.chk_enter.set_active(True)
            self.combo_color.set_active_id("cyan")
            self.btn_save_cmd.set_label("+ Lưu vào Lệnh nhanh")
            self.btn_cancel_edit.hide()

    def _save_form(self, also_run: bool):
        lbl = self.entry_label.get_text().strip()
        cmd = self.entry_cmd.get_text().strip()
        if not lbl or not cmd:
            self.fb.toast("Thiếu thông tin", "Vui lòng nhập Tên nút và Câu lệnh Bash.", "warning")
            return
        payload = {
            "id": self.editing_id,
            "label": lbl,
            "command": cmd,
            "autoEnter": self.chk_enter.get_active(),
            "color": self.combo_color.get_active_id() or "cyan",
        }

        def on_ok(res):
            self.snippets = res.get("snippets") or []
            self._render_snippets()
            self._open_form(None)
            self.fb.toast("Đã lưu vào Lệnh nhanh", lbl, "success")
            if also_run and res.get("snippet"):
                self._run_snippet(res["snippet"])

        self.api.call_async(
            "POST",
            "/api/terminal/snippets",
            body=payload,
            on_success=on_ok,
            on_error=lambda err: self.fb.toast("Không thể lưu lệnh", err, "error"),
        )

    def _delete_snippet(self, s: dict):
        self.fb.confirm(
            "Xóa lệnh nhanh đã lưu",
            f"Câu lệnh '{s.get('command')}' sẽ bị xóa khỏi danh sách đồng bộ trên Server.",
            target=s.get("label", ""),
            confirm_text="Xóa lệnh",
            danger=True,
            on_confirm=lambda: self.api.call_async(
                "DELETE",
                f"/api/terminal/snippets?id={urllib.parse.quote(s['id'])}",
                on_success=lambda r: (
                    setattr(self, "snippets", r.get("snippets") or []),
                    self._render_snippets(),
                    self.fb.toast("Đã xóa lệnh nhanh", s.get("label", ""), "success"),
                ),
                on_error=lambda err: self.fb.toast("Không thể xóa lệnh", err, "error"),
            ),
        )


class SettingsAuditTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb

        top_grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)

        # Systemd info card
        svc_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        svc_card.pack_start(make_label("Dịch vụ Ngầm & Chế độ Khay Hệ thống (System Tray)", cls="title-md"), False, False, 0)
        svc_card.pack_start(
            make_label(
                "App Desktop Native này kết nối trực tiếp vào dịch vụ Go Backend siêu nhẹ (port 9090), "
                "không dùng trình duyệt nên tiết kiệm >700 MB RAM. Khi bấm nút X đóng cửa sổ, App có thể thu nhỏ "
                "lên thanh Top Bar Ubuntu để bạn xem nhanh % CPU & RAM.",
                cls="muted",
                wrap=True,
            ),
            False,
            False,
            0,
        )
        cmd_str = "sudo bash /home/tdat/src/server-dashboard/install-service.sh"
        svc_card.pack_start(add_cls(make_label(cmd_str, cls="mono", selectable=True, ellipsize=True), "card-subtle"), False, False, 0)
        top_grid.attach(svc_card, 0, 0, 1, 1)

        # Password change card
        pw_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        pw_card.pack_start(make_label("Đổi Tài khoản & Mật khẩu Quản trị", cls="title-md"), False, False, 0)
        row_inputs = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.ent_user = Gtk.Entry()
        self.ent_user.set_text(api.username)
        self.ent_user.set_placeholder_text("Username")
        self.ent_cur = Gtk.Entry()
        self.ent_cur.set_visibility(False)
        self.ent_cur.set_placeholder_text("Mật khẩu hiện tại")
        self.ent_new = Gtk.Entry()
        self.ent_new.set_visibility(False)
        self.ent_new.set_placeholder_text("Mật khẩu mới")
        row_inputs.pack_start(self.ent_user, True, True, 0)
        row_inputs.pack_start(self.ent_cur, True, True, 0)
        row_inputs.pack_start(self.ent_new, True, True, 0)
        pw_card.pack_start(row_inputs, False, False, 0)
        pw_card.pack_start(make_btn("Lưu mật khẩu mới", cls="btn-cyan-solid", on_click=lambda *_: self._save_pw()), False, False, 0)
        top_grid.attach(pw_card, 1, 0, 1, 1)

        self.pack_start(top_grid, False, False, 0)

        # Audit Trail Table
        audit_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        ahdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        ahdr.pack_start(make_label("Nhật ký Thao tác Quản trị (Audit Trail)", cls="title-md"), True, True, 0)
        ahdr.pack_end(make_btn("⟳ Tải lại", cls="btn", on_click=lambda *_: self.reload()), False, False, 0)
        audit_card.pack_start(ahdr, False, False, 0)

        sw = Gtk.ScrolledWindow()
        self.store = Gtk.ListStore(str, str, str, str, str, str)
        tv = Gtk.TreeView(model=self.store)
        for idx, t in enumerate(["Thời gian", "Phân hệ", "Hành động", "Đối tượng", "Kết quả", "Chi tiết"]):
            r = Gtk.CellRendererText()
            col = Gtk.TreeViewColumn(t, r, text=idx)
            col.set_resizable(True)
            tv.append_column(col)
        sw.add(tv)
        audit_card.pack_start(sw, True, True, 0)
        self.pack_start(audit_card, True, True, 0)

    def _save_pw(self):
        self.api.call_async(
            "POST",
            "/api/auth/password",
            body={
                "username": self.ent_user.get_text().strip(),
                "currentPassword": self.ent_cur.get_text(),
                "newPassword": self.ent_new.get_text(),
            },
            on_success=lambda _: (
                self.ent_cur.set_text(""),
                self.ent_new.set_text(""),
                self.fb.toast("Đã đổi mật khẩu thành công", "", "success"),
                self.reload(),
            ),
            on_error=lambda err: self.fb.toast("Đổi mật khẩu thất bại", err, "error"),
        )

    def reload(self):
        self.api.call_async("GET", "/api/audit", on_success=self._on_audit)

    def _on_audit(self, res: dict):
        self.store.clear()
        for en in res.get("entries") or []:
            ts = (en.get("timestamp") or "")[:19].replace("T", " ")
            self.store.append([
                ts,
                (en.get("category") or "").upper(),
                en.get("action") or "",
                en.get("target") or "--",
                en.get("status") or "",
                en.get("detail") or "",
            ])
