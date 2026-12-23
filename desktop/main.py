#!/usr/bin/env python3
import os
import signal
import sys

DESKTOP_DIR = os.path.dirname(os.path.abspath(__file__))
if DESKTOP_DIR not in sys.path:
    sys.path.insert(0, DESKTOP_DIR)

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('AyatanaAppIndicator3', '0.1')
from gi.repository import Gtk, Gdk, GdkPixbuf, GLib, AyatanaAppIndicator3

from api_client import APIClient, format_rate
from theme import apply_dark_theme, add_cls, make_btn, make_label, FeedbackManager
from views_overview_apps import OverviewTab, AppsTab
from views_docker_net import DockerTab, PortsTunnelsTab
from views_ops import ProcessesServicesTab, StorageTab, TerminalTab, SettingsAuditTab
from views_screen import ScreenStreamTab


class NexusOpsDesktopWindow(Gtk.Window):
    def __init__(self):
        super().__init__(title="NexusOps Desktop — Trung tâm Điều hành Server")
        w_def, h_def = 1080, 680
        disp = Gdk.Display.get_default()
        if disp and disp.get_n_monitors() > 0:
            mon = disp.get_primary_monitor() or disp.get_monitor(0)
            if mon:
                wa = mon.get_workarea()
                w_def = min(1140, int(wa.width * 0.88))
                h_def = min(710, int(wa.height * 0.88))
        self.set_default_size(w_def, h_def)
        self.set_position(Gtk.WindowPosition.CENTER)
        icon_path = os.path.join(DESKTOP_DIR, "nexusops.svg")
        if os.path.exists(icon_path):
            try:
                self.set_icon_from_file(icon_path)
            except Exception:
                pass

        self.api = APIClient()
        self.force_quit = False
        self.active_tab = "overview"

        # Overlay for non-blocking Toast Notifications
        self.overlay = Gtk.Overlay()
        self.add(self.overlay)

        self.toast_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.toast_box.set_halign(Gtk.Align.END)
        self.toast_box.set_valign(Gtk.Align.START)
        self.toast_box.set_margin_top(14)
        self.toast_box.set_margin_end(16)
        self.overlay.add_overlay(self.toast_box)
        self.overlay.set_overlay_pass_through(self.toast_box, True)

        self.fb = FeedbackManager(self, self.toast_box)

        # Root stack: "login" vs "app"
        self.root_stack = Gtk.Stack()
        self.root_stack.set_hhomogeneous(False)
        self.root_stack.set_vhomogeneous(False)
        self.overlay.add(self.root_stack)

        self._build_login_page()
        self._build_app_shell()
        self._init_tray_indicator(icon_path)

        # Close button minimizes to System Tray unless Quit is chosen
        self.connect("delete-event", self._on_window_close)

        if self.api.auto_login_local():
            self._enter_dashboard()
        else:
            self.root_stack.set_visible_child_name("login")

    def _brand_title(self, title, size):
        row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        icon = self.get_icon()
        if icon is not None:
            logo = icon.scale_simple(size, size, GdkPixbuf.InterpType.BILINEAR)
            row.pack_start(Gtk.Image.new_from_pixbuf(logo), False, False, 0)
        row.pack_start(make_label(title, cls="title-lg"), False, False, 0)
        return row

    def _build_login_page(self):
        wrap = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL), "main-bg")
        card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10), "modal-card")
        card.set_halign(Gtk.Align.CENTER)
        card.set_valign(Gtk.Align.CENTER)
        card.set_size_request(380, -1)

        card.pack_start(self._brand_title("NexusOps Native Desktop", 32), False, False, 0)
        card.pack_start(make_label("Ứng dụng quản trị Server siêu nhẹ (Không dùng trình duyệt)", cls="muted"), False, False, 0)

        self.login_user = Gtk.Entry()
        self.login_user.set_text("admin")
        self.login_pass = Gtk.Entry()
        self.login_pass.set_visibility(False)
        self.login_pass.set_placeholder_text("Mật khẩu quản trị")
        self.login_pass.connect("activate", lambda *_: self._do_manual_login())

        card.pack_start(make_label("Tài khoản", cls="muted"), False, False, 0)
        card.pack_start(self.login_user, False, False, 0)
        card.pack_start(make_label("Mật khẩu", cls="muted"), False, False, 0)
        card.pack_start(self.login_pass, False, False, 0)
        card.pack_start(make_btn("Đăng nhập Hệ thống", cls="btn-cyan-solid", on_click=lambda *_: self._do_manual_login()), False, False, 4)

        wrap.pack_start(card, True, True, 0)
        self.root_stack.add_named(wrap, "login")

    def _do_manual_login(self):
        u = self.login_user.get_text().strip()
        p = self.login_pass.get_text()
        try:
            if self.api.login_sync(u, p):
                self._enter_dashboard()
        except Exception as e:
            self.fb.toast("Đăng nhập thất bại", str(e), "error")

    def _build_app_shell(self):
        shell = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL), "main-bg")

        # Sidebar
        sidebar = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=5), "sidebar")
        sidebar.set_size_request(204, -1)

        brand = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        brand.set_margin_top(14)
        brand.set_margin_bottom(10)
        brand.set_margin_start(14)
        brand.set_margin_end(14)
        brand.pack_start(self._brand_title("NexusOps Desktop", 22), False, False, 0)
        self.lbl_sidebar_host = make_label("Native GTK • Siêu nhẹ RAM", cls="mono muted")
        brand.pack_start(self.lbl_sidebar_host, False, False, 0)
        sidebar.pack_start(brand, False, False, 0)

        nav_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        nav_box.set_margin_start(10)
        nav_box.set_margin_end(10)

        self.nav_buttons = {}
        self.nav_badges = {}
        nav_items = [
            ("overview", "📊  Tổng quan Server"),
            ("apps", "🧩  Hệ sinh thái Ứng dụng"),
            ("docker", "🐳  Docker Containers"),
            ("ports", "📡  Ports & Sockets"),
            ("tunnels", "🌐  Cloudflare & Gateways"),
            ("processes", "⚡  Tiến trình & Systemd"),
            ("storage", "📁  Dung lượng & Tệp / Ảnh"),
            ("terminal", ">_  Native Terminal (PTY)"),
            ("screen", "🖥  Stream Màn Hình"),
            ("settings", "🛡  Bảo mật & Audit Log"),
        ]

        for tab_id, label in nav_items:
            btn = Gtk.Button()
            add_cls(btn, "nav-btn")
            row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            row.pack_start(make_label(label), True, True, 0)
            badge = make_label("", cls="nav-badge")
            row.pack_end(badge, False, False, 0)
            btn.add(row)
            btn.connect("clicked", lambda _b, tid=tab_id: self.switch_tab(tid))
            nav_box.pack_start(btn, False, False, 0)
            self.nav_buttons[tab_id] = btn
            self.nav_badges[tab_id] = badge

        sidebar.pack_start(nav_box, False, False, 0)

        # Bottom live telemetry mini-card in sidebar
        bot_wrap = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        bot_wrap.set_margin_start(10)
        bot_wrap.set_margin_end(10)
        bot_wrap.set_margin_bottom(12)

        mini = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3), "card-subtle")
        self.lbl_mini_cpu = make_label("CPU: --%", cls="mono")
        self.lbl_mini_ram = make_label("RAM: --%", cls="mono")
        self.lbl_mini_net = make_label("Net: ↓0 B/s", cls="mono muted")
        mini.pack_start(self.lbl_mini_cpu, False, False, 0)
        mini.pack_start(self.lbl_mini_ram, False, False, 0)
        mini.pack_start(self.lbl_mini_net, False, False, 0)
        bot_wrap.pack_start(mini, False, False, 0)

        quit_btn = make_btn("⏻ Thoát hoàn toàn", cls="btn-rose", on_click=lambda *_: self._quit_app())
        bot_wrap.pack_start(quit_btn, False, False, 0)
        sidebar.pack_end(bot_wrap, False, False, 0)

        shell.pack_start(sidebar, False, False, 0)

        # Content Stack (non-homogeneous so no wide tab can ever force window wider than screen!)
        self.stack = Gtk.Stack()
        self.stack.set_hhomogeneous(False)
        self.stack.set_vhomogeneous(False)
        self.stack.set_transition_type(Gtk.StackTransitionType.CROSSFADE)
        self.stack.set_transition_duration(110)

        self.tab_overview = OverviewTab(on_navigate=self.switch_tab)
        self.tab_apps = AppsTab(
            self.api,
            self.fb,
            on_open_terminal=self._jump_terminal_at,
            on_browse_folder=self._jump_storage_at,
        )
        self.tab_docker = DockerTab(self.api, self.fb)
        self.tab_ports = PortsTunnelsTab(self.api, self.fb, initial_mode="ports")
        self.tab_tunnels = PortsTunnelsTab(self.api, self.fb, initial_mode="tunnels")
        self.tab_procs = ProcessesServicesTab(self.api, self.fb)
        self.tab_storage = StorageTab(self.api, self.fb, on_open_terminal=self._jump_terminal_at)
        self.tab_terminal = TerminalTab(self.api, self.fb)
        self.tab_screen = ScreenStreamTab(self.api, self.fb)
        self.tab_settings = SettingsAuditTab(self.api, self.fb)

        self.stack.add_named(self.tab_overview, "overview")
        self.stack.add_named(self.tab_apps, "apps")
        self.stack.add_named(self.tab_docker, "docker")
        self.stack.add_named(self.tab_ports, "ports")
        self.stack.add_named(self.tab_tunnels, "tunnels")
        self.stack.add_named(self.tab_procs, "processes")
        self.stack.add_named(self.tab_storage, "storage")
        self.stack.add_named(self.tab_terminal, "terminal")
        self.stack.add_named(self.tab_screen, "screen")
        self.stack.add_named(self.tab_settings, "settings")

        shell.pack_start(self.stack, True, True, 0)
        self.root_stack.add_named(shell, "app")

    def _init_tray_indicator(self, icon_path: str):
        self.indicator = None
        try:
            self.indicator = AyatanaAppIndicator3.Indicator.new(
                "nexusops-desktop",
                icon_path if os.path.exists(icon_path) else "utilities-system-monitor",
                AyatanaAppIndicator3.IndicatorCategory.SYSTEM_SERVICES,
            )
            self.indicator.set_status(AyatanaAppIndicator3.IndicatorStatus.ACTIVE)

            menu = Gtk.Menu()
            item_open = Gtk.MenuItem(label="Mở NexusOps Dashboard")
            item_open.connect("activate", lambda *_: self._present_window("overview"))
            menu.append(item_open)

            item_term = Gtk.MenuItem(label="Mở nhanh Native Terminal")
            item_term.connect("activate", lambda *_: self._present_window("terminal"))
            menu.append(item_term)

            menu.append(Gtk.SeparatorMenuItem())
            item_quit = Gtk.MenuItem(label="Thoát NexusOps Desktop")
            item_quit.connect("activate", lambda *_: self._quit_app())
            menu.append(item_quit)
            menu.show_all()
            self.indicator.set_menu(menu)
        except Exception:
            self.indicator = None

    def _present_window(self, tab_id: str):
        self.show_all()
        self.present()
        self.switch_tab(tab_id)

    def _on_window_close(self, *_):
        if self.force_quit or self.indicator is None:
            Gtk.main_quit()
            return False
        self.hide()
        return True

    def _quit_app(self):
        self.force_quit = True
        Gtk.main_quit()

    def _enter_dashboard(self):
        self.root_stack.set_visible_child_name("app")
        self.switch_tab("overview")
        self._poll_overview()
        GLib.timeout_add(2500, self._poll_overview_tick)

    def _poll_overview_tick(self):
        # Only poll heavy full overview frequently if window is visible, or lightweight tick for tray
        self._poll_overview()
        return True

    def _poll_overview(self):
        self.api.call_async("GET", "/api/system/overview", on_success=self._on_overview_data)

    def _on_overview_data(self, ov: dict):
        snap = ov.get("snapshot") or {}
        if snap:
            cpu = snap.get("cpuPercent", 0)
            ram = snap.get("memPercent", 0)
            rx = snap.get("totalNetRxSec", 0)
            self.lbl_sidebar_host.set_text(snap.get("hostname", "tdat-server"))
            self.lbl_mini_cpu.set_text(f"CPU: {cpu:.1f}%")
            self.lbl_mini_ram.set_text(f"RAM: {ram:.1f}%")
            self.lbl_mini_net.set_text(f"Net: ↓{format_rate(rx)}")
            if self.indicator:
                self.indicator.set_label(f" {cpu:.0f}% CPU • {ram:.0f}% RAM", "")

        # Update sidebar badges
        self._set_badge("apps", ov.get("appsTotal"))
        d_st = ov.get("dockerStatus") or {}
        if d_st.get("available"):
            self._set_badge("docker", d_st.get("running"))
        p_sum = ov.get("portSummary") or {}
        self._set_badge("ports", p_sum.get("listeningTcp"))
        self._set_badge("tunnels", ov.get("tunnelsTotal"))

        if self.active_tab == "overview" and self.get_visible():
            self.tab_overview.update_overview(ov)
        elif self.active_tab == "processes" and self.tab_procs.mode == "processes" and self.get_visible():
            self.tab_procs.reload()

    def _set_badge(self, tab_id: str, val):
        lbl = self.nav_badges.get(tab_id)
        if not lbl:
            return
        if val is not None and val != "":
            lbl.set_text(str(val))
            lbl.show()
        else:
            lbl.hide()

    def _jump_terminal_at(self, dir_path: str):
        self.switch_tab("terminal")
        self.tab_terminal.open_at_dir(dir_path)

    def _jump_storage_at(self, dir_path: str):
        self.switch_tab("storage")
        self.tab_storage.reload(path_override=dir_path)

    def switch_tab(self, tab_id: str):
        prev_tab = self.active_tab
        if prev_tab == "screen" and tab_id != "screen":
            self.tab_screen.deactivate()
        self.active_tab = tab_id
        for tid, btn in self.nav_buttons.items():
            ctx = btn.get_style_context()
            if tid == tab_id:
                ctx.remove_class("nav-btn")
                ctx.add_class("nav-btn-active")
            else:
                ctx.remove_class("nav-btn-active")
                ctx.add_class("nav-btn")

        self.stack.set_visible_child_name(tab_id)

        if tab_id == "overview":
            self._poll_overview()
        elif tab_id == "apps":
            self.tab_apps.reload()
        elif tab_id == "docker":
            self.tab_docker.reload()
        elif tab_id == "ports":
            self.tab_ports.set_mode("ports")
            self.tab_ports.reload()
        elif tab_id == "tunnels":
            self.tab_tunnels.set_mode("tunnels")
            self.tab_tunnels.reload()
        elif tab_id == "processes":
            self.tab_procs.reload()
        elif tab_id == "storage":
            self.tab_storage.reload()
        elif tab_id == "terminal":
            self.tab_terminal.reload_snippets()
            self.tab_terminal.vte.grab_focus()
        elif tab_id == "screen":
            self.tab_screen.activate()
        elif tab_id == "settings":
            self.tab_settings.reload()


def main():
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    apply_dark_theme()
    win = NexusOpsDesktopWindow()
    win.show_all()
    win.tab_terminal.btn_cancel_edit.hide()
    if "--terminal" in sys.argv:
        win.switch_tab("terminal")
    Gtk.main()


if __name__ == "__main__":
    main()
