import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gtk, Gdk, GLib, Pango

DARK_CSS = b"""
window, .main-bg {
  background-color: #020617;
  color: #e2e8f0;
  font-family: "Inter", "Ubuntu", system-ui, sans-serif;
}

.sidebar {
  background-color: #0b1120;
  border-right: 1px solid #1e293b;
}

.card {
  background-color: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 14px;
  padding: 14px;
}

.card-subtle {
  background-color: #090e1a;
  border: 1px solid #1e293b;
  border-radius: 10px;
  padding: 10px;
}

.hero-banner {
  background-image: linear-gradient(90deg, #0f172a, #0c1a2e);
  border: 1px solid #1e293b;
  border-radius: 14px;
  padding: 14px;
}

.nav-btn {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 10px;
  padding: 9px 12px;
  color: #94a3b8;
  font-weight: 600;
  font-size: 12.5px;
}

.nav-btn:hover {
  background-color: #152033;
  color: #f1f5f9;
}

.nav-btn-active {
  background-color: rgba(6, 182, 212, 0.16);
  border: 1px solid rgba(6, 182, 212, 0.38);
  border-radius: 10px;
  padding: 9px 12px;
  color: #67e8f9;
  font-weight: 700;
  font-size: 12.5px;
}

.nav-badge {
  background-color: #1e293b;
  color: #cbd5e1;
  border-radius: 6px;
  padding: 1px 6px;
  font-family: monospace;
  font-size: 10.5px;
}

.btn {
  background-color: #1e293b;
  border: 1px solid #334155;
  border-radius: 9px;
  padding: 5px 11px;
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 600;
}

.btn:hover {
  background-color: #283548;
}

.btn-cyan {
  background-color: rgba(6, 182, 212, 0.18);
  border: 1px solid rgba(6, 182, 212, 0.42);
  border-radius: 9px;
  padding: 5px 11px;
  color: #67e8f9;
  font-size: 12px;
  font-weight: 700;
}

.btn-cyan:hover {
  background-color: rgba(6, 182, 212, 0.3);
}

.btn-cyan-solid {
  background-color: #06b6d4;
  border: 1px solid #22d3ee;
  border-radius: 9px;
  padding: 6px 14px;
  color: #020617;
  font-size: 12px;
  font-weight: 800;
}

.btn-emerald {
  background-color: rgba(16, 185, 129, 0.16);
  border: 1px solid rgba(16, 185, 129, 0.4);
  border-radius: 9px;
  padding: 5px 10px;
  color: #6ee7b7;
  font-size: 12px;
  font-weight: 700;
}

.btn-emerald:hover {
  background-color: rgba(16, 185, 129, 0.28);
}

.btn-amber {
  background-color: rgba(245, 158, 11, 0.16);
  border: 1px solid rgba(245, 158, 11, 0.4);
  border-radius: 9px;
  padding: 5px 10px;
  color: #fcd34d;
  font-size: 12px;
  font-weight: 700;
}

.btn-amber:hover {
  background-color: rgba(245, 158, 11, 0.28);
}

.btn-rose {
  background-color: rgba(244, 63, 94, 0.16);
  border: 1px solid rgba(244, 63, 94, 0.42);
  border-radius: 9px;
  padding: 5px 10px;
  color: #fda4af;
  font-size: 12px;
  font-weight: 700;
}

.btn-rose:hover {
  background-color: rgba(244, 63, 94, 0.3);
}

.btn-rose-solid {
  background-color: #e11d48;
  border: 1px solid #fb7185;
  border-radius: 9px;
  padding: 6px 14px;
  color: #ffffff;
  font-size: 12px;
  font-weight: 800;
}

.btn-purple {
  background-color: rgba(168, 85, 247, 0.16);
  border: 1px solid rgba(168, 85, 247, 0.4);
  border-radius: 9px;
  padding: 5px 10px;
  color: #d8b4fe;
  font-size: 12px;
  font-weight: 700;
}

.pill-online {
  background-color: rgba(16, 185, 129, 0.16);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #34d399;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 700;
}

.pill-offline {
  background-color: rgba(244, 63, 94, 0.14);
  border: 1px solid rgba(244, 63, 94, 0.3);
  color: #fb7185;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 700;
}

.pill-warn {
  background-color: rgba(245, 158, 11, 0.16);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fbbf24;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 700;
}

.pill-tech {
  background-color: #1e293b;
  border: 1px solid #334155;
  color: #cbd5e1;
  border-radius: 6px;
  padding: 2px 7px;
  font-size: 11px;
}

.pill-domain {
  background-color: rgba(99, 102, 241, 0.16);
  border: 1px solid rgba(99, 102, 241, 0.38);
  color: #a5b4fc;
  border-radius: 7px;
  padding: 2px 8px;
  font-size: 11px;
}

.alert-warn {
  background-color: rgba(245, 158, 11, 0.13);
  border: 1px solid rgba(245, 158, 11, 0.38);
  border-radius: 11px;
  padding: 9px 13px;
  color: #fde68a;
}

.alert-crit {
  background-color: rgba(244, 63, 94, 0.14);
  border: 1px solid rgba(244, 63, 94, 0.42);
  border-radius: 11px;
  padding: 9px 13px;
  color: #fecdd3;
}

.toast-success {
  background-color: #0b1727;
  border: 1px solid #10b981;
  border-radius: 12px;
  padding: 10px 14px;
  color: #a7f3d0;
}

.toast-error {
  background-color: #1a0b14;
  border: 1px solid #f43f5e;
  border-radius: 12px;
  padding: 10px 14px;
  color: #fecdd3;
}

.toast-info {
  background-color: #0b1727;
  border: 1px solid #06b6d4;
  border-radius: 12px;
  padding: 10px 14px;
  color: #a5f3fc;
}

.modal-card {
  background-color: #0f172a;
  border: 1px solid #334155;
  border-radius: 16px;
  padding: 18px;
}

entry, textview, combobox button {
  background-color: #020617;
  color: #f1f5f9;
  border: 1px solid #334155;
  border-radius: 8px;
  padding: 5px 9px;
  caret-color: #22d3ee;
}

entry:focus {
  border-color: #06b6d4;
}

treeview.view {
  background-color: #090e1a;
  color: #e2e8f0;
  font-size: 12px;
}

treeview.view:selected {
  background-color: rgba(6, 182, 212, 0.24);
  color: #ffffff;
}

treeview.view header button {
  background-color: #0f172a;
  color: #94a3b8;
  border-bottom: 1px solid #1e293b;
  font-weight: 700;
  font-size: 11.5px;
  padding: 6px 8px;
}

scrollbar slider {
  background-color: #334155;
  border-radius: 999px;
  min-width: 6px;
  min-height: 6px;
}

.code-view, .code-view text {
  background-color: #020617;
  color: #e2e8f0;
  font-family: "JetBrains Mono", "Ubuntu Mono", monospace;
  font-size: 12px;
}

.muted {
  color: #94a3b8;
}

.mono {
  font-family: "JetBrains Mono", "Ubuntu Mono", monospace;
}

.title-lg {
  font-size: 16px;
  font-weight: 800;
  color: #ffffff;
}

.title-md {
  font-size: 13.5px;
  font-weight: 700;
  color: #f8fafc;
}
"""


def apply_dark_theme():
    settings = Gtk.Settings.get_default()
    if settings:
        settings.set_property("gtk-application-prefer-dark-theme", True)
    provider = Gtk.CssProvider()
    provider.load_from_data(DARK_CSS)
    screen = Gdk.Screen.get_default()
    if screen:
        Gtk.StyleContext.add_provider_for_screen(
            screen, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )


def add_cls(widget, *classes):
    ctx = widget.get_style_context()
    for c in classes:
        if c:
            ctx.add_class(c)
    return widget


def make_label(text, cls=None, xalign=0.0, wrap=False, selectable=False, ellipsize=False):
    lbl = Gtk.Label(label=text)
    lbl.set_xalign(xalign)
    if wrap:
        lbl.set_line_wrap(True)
        lbl.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR)
    if selectable:
        lbl.set_selectable(True)
    if ellipsize:
        lbl.set_ellipsize(Pango.EllipsizeMode.END)
    if cls:
        for c in cls.split():
            add_cls(lbl, c)
    return lbl


def make_btn(label, cls="btn", on_click=None, tooltip=None):
    b = Gtk.Button(label=label)
    for c in cls.split():
        add_cls(b, c)
    if tooltip:
        b.set_tooltip_text(tooltip)
    if on_click:
        b.connect("clicked", on_click)
    return b


class FeedbackManager:
    """Non-blocking custom Toast notifications & custom Dark Confirmation / Code Viewer Modals (Zero system alert dialogs)."""

    def __init__(self, parent_window: Gtk.Window, toast_box: Gtk.Box):
        self.parent = parent_window
        self.toast_box = toast_box

    def toast(self, title: str, detail: str = "", kind: str = "info"):
        cls = {
            "success": "toast-success",
            "error": "toast-error",
            "info": "toast-info",
            "warning": "alert-warn",
        }.get(kind, "toast-info")

        card = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10), cls)
        vbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        t_lbl = make_label(title, xalign=0)
        t_lbl.set_markup(f"<b>{GLib.markup_escape_text(title)}</b>")
        vbox.pack_start(t_lbl, False, False, 0)
        if detail:
            d_lbl = make_label(detail, cls="muted", xalign=0, wrap=True)
            d_lbl.set_max_width_chars(44)
            vbox.pack_start(d_lbl, False, False, 0)

        close_btn = make_btn("✕", cls="btn")
        card.pack_start(vbox, True, True, 0)
        card.pack_end(close_btn, False, False, 0)

        def dismiss(*_):
            if card.get_parent() is not None:
                self.toast_box.remove(card)
            return False

        close_btn.connect("clicked", dismiss)
        self.toast_box.pack_start(card, False, False, 0)
        card.show_all()

        # Cap stacked toasts at 4
        children = self.toast_box.get_children()
        if len(children) > 4:
            self.toast_box.remove(children[0])

        GLib.timeout_add(5500 if kind == "error" else 3600, dismiss)

    def confirm(self, title: str, message: str, target: str = "", confirm_text: str = "Xác nhận", danger: bool = True, on_confirm=None):
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_transient_for(self.parent)
        win.set_modal(True)
        win.set_decorated(False)
        win.set_resizable(False)
        win.set_position(Gtk.WindowPosition.CENTER_ON_PARENT)
        win.set_default_size(430, -1)

        outer = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12), "modal-card")
        win.add(outer)

        hdr = make_label(title, cls="title-md", xalign=0)
        outer.pack_start(hdr, False, False, 0)

        if target:
            tgt = add_cls(make_label(target, cls="mono", xalign=0), "card-subtle")
            outer.pack_start(tgt, False, False, 0)

        msg = make_label(message, cls="muted", xalign=0, wrap=True)
        msg.set_max_width_chars(52)
        outer.pack_start(msg, False, False, 0)

        btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        btn_row.set_halign(Gtk.Align.END)
        cancel_btn = make_btn("Hủy bỏ", cls="btn", on_click=lambda *_: win.destroy())
        ok_cls = "btn-rose-solid" if danger else "btn-cyan-solid"

        def do_ok(*_):
            win.destroy()
            if on_confirm:
                on_confirm()

        ok_btn = make_btn(confirm_text, cls=ok_cls, on_click=do_ok)
        btn_row.pack_start(cancel_btn, False, False, 0)
        btn_row.pack_start(ok_btn, False, False, 0)
        outer.pack_start(btn_row, False, False, 4)

        def on_key(_w, ev):
            if ev.keyval == Gdk.KEY_Escape:
                win.destroy()
                return True
            return False

        win.connect("key-press-event", on_key)
        win.show_all()

    def show_text_viewer(self, title: str, content: str, extra_button=None):
        """Non-blocking dark code/log viewer window (supports optional toggle button e.g. unmask secret)."""
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_title(title)
        win.set_transient_for(self.parent)
        win.set_default_size(840, 560)
        win.set_position(Gtk.WindowPosition.CENTER_ON_PARENT)

        root = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        win.add(root)

        top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        title_lbl = make_label(title, cls="title-md mono", xalign=0, ellipsize=True)
        top.pack_start(title_lbl, True, True, 0)

        tv = add_cls(Gtk.TextView(), "code-view")
        tv.set_editable(False)
        tv.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        tv.set_left_margin(12)
        tv.set_right_margin(12)
        tv.set_top_margin(10)
        tv.set_bottom_margin(10)
        buf = tv.get_buffer()
        buf.set_text(content or "")

        if extra_button:
            btn_lbl, cb = extra_button
            eb = make_btn(btn_lbl, cls="btn-cyan")
            eb.connect("clicked", lambda b: cb(b, buf))
            top.pack_end(eb, False, False, 0)

        close_b = make_btn("Đóng (Esc)", cls="btn", on_click=lambda *_: win.destroy())
        top.pack_end(close_b, False, False, 0)
        root.pack_start(top, False, False, 0)

        sw = Gtk.ScrolledWindow()
        sw.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        sw.add(tv)
        root.pack_start(sw, True, True, 0)

        win.connect("key-press-event", lambda _w, ev: win.destroy() if ev.keyval == Gdk.KEY_Escape else False)
        win.show_all()
