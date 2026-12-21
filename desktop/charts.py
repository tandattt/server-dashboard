import math
import cairo
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Pango


def hex_rgb(h: str):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


class CairoRadialGauge(Gtk.Box):
    """Hardware-light Cairo radial gauge card matching the NOC dashboard design."""

    def __init__(self, label: str, unit: str = "%", warn_at: float = 75.0, crit_at: float = 90.0, max_val: float = 100.0):
        super().__init__(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        self.get_style_context().add_class("card")

        self.label_text = label
        self.unit = unit
        self.warn_at = warn_at
        self.crit_at = crit_at
        self.max_val = max_val
        self.value = 0.0

        self.canvas = Gtk.DrawingArea()
        self.canvas.set_size_request(68, 68)
        self.canvas.connect("draw", self._on_draw)
        self.pack_start(self.canvas, False, False, 0)

        right = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3)
        right.set_valign(Gtk.Align.CENTER)

        self.lbl_title = Gtk.Label(label=label.upper())
        self.lbl_title.set_xalign(0)
        self.lbl_title.set_ellipsize(Pango.EllipsizeMode.END)
        self.lbl_title.get_style_context().add_class("muted")

        self.lbl_sub = Gtk.Label(label="--")
        self.lbl_sub.set_xalign(0)
        self.lbl_sub.set_ellipsize(Pango.EllipsizeMode.END)

        self.lbl_foot = Gtk.Label(label="")
        self.lbl_foot.set_xalign(0)
        self.lbl_foot.set_ellipsize(Pango.EllipsizeMode.END)
        self.lbl_foot.get_style_context().add_class("muted")

        right.pack_start(self.lbl_title, False, False, 0)
        right.pack_start(self.lbl_sub, False, False, 0)
        right.pack_start(self.lbl_foot, False, False, 0)
        self.pack_start(right, True, True, 0)

    def update(self, value: float, subtitle: str = "", footer: str = ""):
        self.value = float(value or 0.0)
        self.lbl_sub.set_text(subtitle)
        self.lbl_foot.set_text(footer)
        self.canvas.queue_draw()

    def _on_draw(self, widget, cr: cairo.Context):
        w = widget.get_allocated_width()
        h = widget.get_allocated_height()
        cx, cy = w / 2.0, h / 2.0
        radius = min(w, h) / 2.0 - 7.0

        # Track circle
        cr.set_line_width(7.0)
        cr.set_source_rgba(0.2, 0.26, 0.34, 0.45)
        cr.arc(cx, cy, radius, 0, 2 * math.pi)
        cr.stroke()

        # Value arc
        pct = max(0.0, min(1.0, self.value / self.max_val if self.max_val > 0 else 0.0))
        if self.value >= self.crit_at:
            r, g, b = hex_rgb("#f43f5e")
        elif self.value >= self.warn_at:
            r, g, b = hex_rgb("#f59e0b")
        else:
            r, g, b = hex_rgb("#06b6d4")

        if pct > 0.002:
            cr.set_source_rgb(r, g, b)
            cr.set_line_cap(cairo.LINE_CAP_ROUND)
            start_ang = -math.pi / 2.0
            end_ang = start_ang + pct * 2.0 * math.pi
            cr.arc(cx, cy, radius, start_ang, end_ang)
            cr.stroke()

        # Center value text
        cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(14.5)
        txt = f"{self.value:.1f}{self.unit}"
        ext = cr.text_extents(txt)
        cr.set_source_rgb(0.95, 0.97, 1.0)
        cr.move_to(cx - ext.width / 2.0 - ext.x_bearing, cy - ext.height / 2.0 - ext.y_bearing)
        cr.show_text(txt)
        return False


class CairoMultiAreaChart(Gtk.Box):
    """Anti-aliased Cairo multi-series real-time area chart."""

    def __init__(self, title: str, series, max_y=None, formatter=None):
        """series: list of (key, label, hex_color)"""
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.get_style_context().add_class("card")
        self.series = series
        self.max_y = max_y
        self.formatter = formatter or (lambda v: f"{v:.1f}%")
        self.data = []

        hdr = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3)
        lbl = Gtk.Label(label=title)
        lbl.set_xalign(0)
        lbl.set_ellipsize(Pango.EllipsizeMode.END)
        lbl.get_style_context().add_class("title-md")
        hdr.pack_start(lbl, False, False, 0)

        self.legend_lbl = Gtk.Label(label="")
        self.legend_lbl.set_xalign(0.0)
        self.legend_lbl.set_ellipsize(Pango.EllipsizeMode.END)
        self.legend_lbl.get_style_context().add_class("mono")
        hdr.pack_start(self.legend_lbl, False, False, 0)
        self.pack_start(hdr, False, False, 0)

        self.canvas = Gtk.DrawingArea()
        self.canvas.set_size_request(-1, 145)
        self.canvas.connect("draw", self._on_draw)
        self.pack_start(self.canvas, True, True, 0)

    def set_data(self, history_points):
        self.data = list(history_points or [])
        if self.data:
            last = self.data[-1]
            parts = []
            for key, label, color in self.series:
                val = float(last.get(key, 0.0) or 0.0)
                parts.append(f'<span foreground="{color}">●</span> {label}: <b>{self.formatter(val)}</b>')
            self.legend_lbl.set_markup("   ".join(parts))
        self.canvas.queue_draw()

    def _on_draw(self, widget, cr: cairo.Context):
        w = widget.get_allocated_width()
        h = widget.get_allocated_height()
        pad = 6.0
        pw = max(10.0, w - 2 * pad)
        ph = max(10.0, h - 2 * pad)

        # Dashed horizontal reference lines
        cr.set_line_width(1.0)
        cr.set_dash([4.0, 4.0])
        cr.set_source_rgba(0.2, 0.26, 0.34, 0.45)
        for frac in (0.25, 0.5, 0.75):
            y = pad + ph * frac
            cr.move_to(pad, y)
            cr.line_to(pad + pw, y)
            cr.stroke()
        cr.set_dash([])

        if not self.data:
            return False

        top_y = float(self.max_y or 0.0)
        if not self.max_y:
            for d in self.data:
                for key, _, _ in self.series:
                    v = float(d.get(key, 0.0) or 0.0)
                    if v > top_y:
                        top_y = v
            top_y = top_y * 1.15 if top_y > 0 else 100.0

        n = len(self.data)
        for key, _, color in self.series:
            r, g, b = hex_rgb(color)
            pts = []
            for i, d in enumerate(self.data):
                x = (pad + pw) if n == 1 else (pad + (i / (n - 1.0)) * pw)
                val = max(0.0, float(d.get(key, 0.0) or 0.0))
                ratio = min(1.0, val / top_y)
                y = pad + ph - ratio * ph
                pts.append((x, y))

            # Translucent gradient area fill
            grad = cairo.LinearGradient(0, pad, 0, pad + ph)
            grad.add_color_stop_rgba(0.0, r, g, b, 0.26)
            grad.add_color_stop_rgba(1.0, r, g, b, 0.01)
            cr.move_to(pts[0][0], pad + ph)
            for x, y in pts:
                cr.line_to(x, y)
            cr.line_to(pts[-1][0], pad + ph)
            cr.close_path()
            cr.set_source(grad)
            cr.fill()

            # Crisp stroke line
            cr.set_line_width(2.0)
            cr.set_source_rgb(r, g, b)
            for idx, (x, y) in enumerate(pts):
                if idx == 0:
                    cr.move_to(x, y)
                else:
                    cr.line_to(x, y)
            cr.stroke()

        return False


class CairoProgressBar(Gtk.DrawingArea):
    """Compact rounded color-coded horizontal usage bar."""

    def __init__(self, height: int = 8, warn_at: float = 75.0, crit_at: float = 88.0, base_color: str = "#06b6d4"):
        super().__init__()
        self.set_size_request(-1, height)
        self.warn_at = warn_at
        self.crit_at = crit_at
        self.base_color = base_color
        self.percent = 0.0
        self.connect("draw", self._on_draw)

    def set_percent(self, pct: float):
        self.percent = max(0.0, min(100.0, float(pct or 0.0)))
        self.queue_draw()

    def _on_draw(self, widget, cr: cairo.Context):
        w = widget.get_allocated_width()
        h = widget.get_allocated_height()
        cr.set_source_rgba(0.12, 0.16, 0.23, 1.0)
        cr.rectangle(0, 0, w, h)
        cr.fill()

        fill_w = (self.percent / 100.0) * w
        if fill_w > 1.0:
            if self.percent >= self.crit_at:
                r, g, b = hex_rgb("#f43f5e")
            elif self.percent >= self.warn_at:
                r, g, b = hex_rgb("#f59e0b")
            else:
                r, g, b = hex_rgb(self.base_color)
            cr.set_source_rgb(r, g, b)
            cr.rectangle(0, 0, fill_w, h)
            cr.fill()
        return False
