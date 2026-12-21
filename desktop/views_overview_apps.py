import urllib.parse
import webbrowser
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib

from api_client import APIClient, format_bytes, format_rate, format_uptime
from charts import CairoRadialGauge, CairoMultiAreaChart, CairoProgressBar
from theme import add_cls, make_btn, make_label, FeedbackManager


def clear_container(box: Gtk.Container):
    for ch in box.get_children():
        box.remove(ch)


class OverviewTab(Gtk.ScrolledWindow):
    def __init__(self, on_navigate):
        super().__init__()
        self.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.on_navigate = on_navigate

        self.root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.root.set_margin_top(12)
        self.root.set_margin_bottom(14)
        self.root.set_margin_start(14)
        self.root.set_margin_end(14)
        self.add(self.root)

        # Alerts box
        self.alerts_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        self.root.pack_start(self.alerts_box, False, False, 0)

        # Hero Host Banner
        banner = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10), "hero-banner")
        b_left = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        self.lbl_host = make_label("Đang kết nối máy chủ...", cls="title-lg", ellipsize=True)
        self.lbl_host_sub = make_label("", cls="muted", ellipsize=True)
        b_left.pack_start(self.lbl_host, False, False, 0)
        b_left.pack_start(self.lbl_host_sub, False, False, 0)
        banner.pack_start(b_left, True, True, 0)

        b_right = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        b_right.set_valign(Gtk.Align.CENTER)
        self.btn_jump_apps = make_btn("Ứng dụng: --", cls="btn-emerald", on_click=lambda *_: self.on_navigate("apps"))
        self.btn_jump_ports = make_btn("Ports: --", cls="btn-cyan", on_click=lambda *_: self.on_navigate("ports"))
        self.btn_jump_tunnels = make_btn("Domains: --", cls="btn-purple", on_click=lambda *_: self.on_navigate("tunnels"))
        b_right.pack_start(self.btn_jump_apps, False, False, 0)
        b_right.pack_start(self.btn_jump_ports, False, False, 0)
        b_right.pack_start(self.btn_jump_tunnels, False, False, 0)
        banner.pack_end(b_right, False, False, 0)
        self.root.pack_start(banner, False, False, 0)

        # 4 Hero Radial Gauges
        gauges_grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)
        self.g_cpu = CairoRadialGauge("Tải CPU", "%", 75, 90, 100)
        self.g_ram = CairoRadialGauge("Bộ nhớ RAM", "%", 78, 90, 100)
        self.g_swap = CairoRadialGauge("Bộ nhớ Swap", "%", 75, 90, 100)
        self.g_temp = CairoRadialGauge("Nhiệt độ", "°C", 75, 86, 105)
        gauges_grid.attach(self.g_cpu, 0, 0, 1, 1)
        gauges_grid.attach(self.g_ram, 1, 0, 1, 1)
        gauges_grid.attach(self.g_swap, 2, 0, 1, 1)
        gauges_grid.attach(self.g_temp, 3, 0, 1, 1)
        self.root.pack_start(gauges_grid, False, False, 0)

        # 2 Real-time Cairo Area Charts
        charts_grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)
        self.chart_res = CairoMultiAreaChart(
            "Biểu đồ Tài nguyên Thời gian thực (CPU / RAM / Swap)",
            [("cpu", "CPU", "#06b6d4"), ("mem", "RAM", "#10b981"), ("swap", "Swap", "#f59e0b")],
            max_y=100.0,
        )
        self.chart_io = CairoMultiAreaChart(
            "Băng thông Mạng & Đọc/Ghi Ổ cứng (I/O)",
            [
                ("netRx", "Net RX", "#38bdf8"),
                ("netTx", "Net TX", "#a855f7"),
                ("diskRead", "Disk R", "#34d399"),
                ("diskWrite", "Disk W", "#fb7185"),
            ],
            formatter=format_rate,
        )
        charts_grid.attach(self.chart_res, 0, 0, 1, 1)
        charts_grid.attach(self.chart_io, 1, 0, 1, 1)
        self.root.pack_start(charts_grid, False, False, 0)

        # Middle 3 columns: Per-core CPU | Disks & NICs | Core Agents
        mid_grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)

        core_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        core_card.pack_start(make_label("Chi tiết từng luồng CPU", cls="title-md"), False, False, 0)
        self.cores_grid = Gtk.Grid(column_spacing=8, row_spacing=8, column_homogeneous=True)
        self.core_widgets = []
        core_card.pack_start(self.cores_grid, False, False, 0)
        mid_grid.attach(core_card, 0, 0, 1, 1)

        io_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        io_card.pack_start(make_label("Phân vùng Ổ cứng & Card Mạng", cls="title-md"), False, False, 0)
        self.disks_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        self.nics_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=5)
        io_card.pack_start(self.disks_box, False, False, 0)
        io_card.pack_start(self.nics_box, False, False, 0)
        mid_grid.attach(io_card, 1, 0, 1, 1)

        agents_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        agents_card.pack_start(make_label("Dịch vụ Hạ tầng Cốt lõi", cls="title-md"), False, False, 0)
        self.agents_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=5)
        agents_card.pack_start(self.agents_box, False, False, 0)
        mid_grid.attach(agents_card, 2, 0, 1, 1)

        self.root.pack_start(mid_grid, False, False, 0)

        # Bottom 2 columns: Active Apps & Top Processes
        bot_grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)

        apps_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        ahdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        ahdr.pack_start(make_label("Hệ sinh thái Ứng dụng (/home/tdat/src & container)", cls="title-md"), True, True, 0)
        ahdr.pack_end(make_btn("Xem tất cả →", cls="btn", on_click=lambda *_: self.on_navigate("apps")), False, False, 0)
        apps_card.pack_start(ahdr, False, False, 0)
        self.quick_apps_grid = Gtk.Grid(column_spacing=8, row_spacing=8, column_homogeneous=True)
        apps_card.pack_start(self.quick_apps_grid, False, False, 0)
        bot_grid.attach(apps_card, 0, 0, 1, 1)

        proc_card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        phdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        phdr.pack_start(make_label("Top Tiến trình tiêu thụ Tài nguyên", cls="title-md"), True, True, 0)
        phdr.pack_end(make_btn("Quản lý →", cls="btn", on_click=lambda *_: self.on_navigate("processes")), False, False, 0)
        proc_card.pack_start(phdr, False, False, 0)
        self.top_procs_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        proc_card.pack_start(self.top_procs_box, False, False, 0)
        bot_grid.attach(proc_card, 1, 0, 1, 1)

        self.root.pack_start(bot_grid, False, False, 0)

    def update_overview(self, ov: dict):
        snap = ov.get("snapshot") or {}
        hist = ov.get("history") or []
        if not snap:
            return

        # Alerts
        clear_container(self.alerts_box)
        for al in snap.get("alerts") or []:
            cls = "alert-crit" if al.get("severity") == "critical" else "alert-warn"
            row = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8), cls)
            lbl = make_label(f"[{al.get('category')}] {al.get('message')}", wrap=True)
            row.pack_start(lbl, True, True, 0)
            self.alerts_box.pack_start(row, False, False, 0)
        self.alerts_box.show_all()

        # Banner
        self.lbl_host.set_text(f"● {snap.get('hostname', 'Server')}  ({snap.get('platform', '')} • Kernel {snap.get('kernel', '')})")
        ac = "AC Mains (Đang cắm sạc)" if snap.get("power", {}).get("acOnline", True) else "ĐANG CHẠY BẰNG PIN!"
        self.lbl_host_sub.set_text(
            f"{snap.get('cpuModel', '')} ({snap.get('cpuCores', 0)} luồng @ {int(snap.get('cpuMhz', 0))} MHz)  •  "
            f"Uptime: {format_uptime(snap.get('uptimeSec', 0))}  •  Tiến trình: {snap.get('processCount', 0)}  •  Nguồn: {ac}"
        )

        self.btn_jump_apps.set_label(f"Ứng dụng: {ov.get('appsRunning', 0)}/{ov.get('appsTotal', 0)} chạy")
        psum = ov.get("portSummary") or {}
        self.btn_jump_ports.set_label(f"Ports: {psum.get('listeningTcp', 0)} TCP • {psum.get('listeningUdp', 0)} UDP")
        self.btn_jump_tunnels.set_label(f"Domains: {ov.get('tunnelsHealthy', 0)}/{ov.get('tunnelsTotal', 0)} Online")

        # Gauges
        self.g_cpu.update(
            snap.get("cpuPercent", 0),
            f"Load: {snap.get('load1', 0)} / {snap.get('load5', 0)} / {snap.get('load15', 0)}",
            f"{snap.get('cpuCores', 0)} Threads • {int(snap.get('cpuMhz', 0))} MHz",
        )
        self.g_ram.update(
            snap.get("memPercent", 0),
            f"{format_bytes(snap.get('memUsed', 0))} / {format_bytes(snap.get('memTotal', 0))}",
            f"Khả dụng: {format_bytes(snap.get('memAvailable', 0))}",
        )
        self.g_swap.update(
            snap.get("swapPercent", 0),
            f"{format_bytes(snap.get('swapUsed', 0))} / {format_bytes(snap.get('swapTotal', 0))}",
            f"Trống: {format_bytes(snap.get('swapFree', 0))}",
        )
        therms = snap.get("thermals") or []
        t_sub = " • ".join(f"{t['label']}: {t['tempC']}°C" for t in therms[:2]) if therms else "Thermal OK"
        self.g_temp.update(snap.get("maxTempC", 0), t_sub, ac)

        # Charts
        self.chart_res.set_data(hist)
        self.chart_io.set_data(hist)

        # Per-core bars
        per_core = snap.get("perCore") or []
        if len(self.core_widgets) != len(per_core):
            clear_container(self.cores_grid)
            self.core_widgets = []
            for idx in range(len(per_core)):
                cbox = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4), "card-subtle")
                top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
                top.pack_start(make_label(f"Core #{idx}", cls="mono muted"), True, True, 0)
                val_lbl = make_label("0%", cls="mono")
                top.pack_end(val_lbl, False, False, 0)
                bar = CairoProgressBar(height=7)
                cbox.pack_start(top, False, False, 0)
                cbox.pack_start(bar, False, False, 0)
                self.cores_grid.attach(cbox, idx % 2, idx // 2, 1, 1)
                self.core_widgets.append((val_lbl, bar))
            self.cores_grid.show_all()

        for idx, pct in enumerate(per_core):
            lbl, bar = self.core_widgets[idx]
            lbl.set_text(f"{pct:.1f}%")
            bar.set_percent(pct)

        # Disks
        clear_container(self.disks_box)
        for d in snap.get("disks") or []:
            dbox = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4), "card-subtle")
            top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
            top.pack_start(make_label(f"{d['mountpoint']} ({d['device']})", cls="mono", ellipsize=True), True, True, 0)
            top.pack_end(make_label(f"{d['usedPercent']}%", cls="mono"), False, False, 0)
            bar = CairoProgressBar(height=7, warn_at=80, crit_at=90, base_color="#10b981")
            bar.set_percent(d.get("usedPercent", 0))
            sub = make_label(f"Dùng {format_bytes(d['used'])} • Trống {format_bytes(d['free'])}", cls="muted", ellipsize=True)
            dbox.pack_start(top, False, False, 0)
            dbox.pack_start(bar, False, False, 0)
            dbox.pack_start(sub, False, False, 0)
            self.disks_box.pack_start(dbox, False, False, 0)
        self.disks_box.show_all()

        # NICs
        clear_container(self.nics_box)
        for nic in (snap.get("interfaces") or [])[:4]:
            nbox = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card-subtle")
            ip = (nic.get("addresses") or [""])[0].split("/")[0]
            name_txt = f"{nic['name']} ({ip})" if ip else nic["name"]
            nbox.pack_start(make_label(name_txt, cls="mono", ellipsize=True), True, True, 0)
            rate_lbl = make_label(f"↓{format_rate(nic.get('rxBytesSec', 0))}  ↑{format_rate(nic.get('txBytesSec', 0))}", cls="mono muted")
            nbox.pack_end(rate_lbl, False, False, 0)
            self.nics_box.pack_start(nbox, False, False, 0)
        self.nics_box.show_all()

        # Agents
        clear_container(self.agents_box)
        for ag in ov.get("agents") or []:
            row = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card-subtle")
            row.pack_start(make_label(ag.get("name", ""), ellipsize=True), True, True, 0)
            pill_cls = "pill-online" if ag.get("active") else "pill-offline"
            row.pack_end(make_label(ag.get("state", ""), cls=f"mono {pill_cls}"), False, False, 0)
            self.agents_box.pack_start(row, False, False, 0)
        self.agents_box.show_all()

        # Quick Apps
        clear_container(self.quick_apps_grid)
        for i, app in enumerate((ov.get("apps") or [])[:8]):
            abox = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3), "card-subtle")
            top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
            top.pack_start(make_label(app.get("name", ""), ellipsize=True), True, True, 0)
            st = app.get("status", "")
            pcls = "pill-online" if st == "running" else ("pill-warn" if st == "partial" else "pill-tech")
            top.pack_end(make_label(st.upper(), cls=pcls), False, False, 0)
            ports_txt = " ".join(f":{p['port']}" for p in (app.get("ports") or []))
            dom = (app.get("publicDomains") or [""])[0]
            meta = f"{ports_txt}  {dom}".strip() or app.get("path", "")
            abox.pack_start(top, False, False, 0)
            abox.pack_start(make_label(meta, cls="mono muted", ellipsize=True), False, False, 0)
            self.quick_apps_grid.attach(abox, i % 2, i // 2, 1, 1)
        self.quick_apps_grid.show_all()

        # Top Processes
        clear_container(self.top_procs_box)
        for p in (ov.get("topProcesses") or [])[:8]:
            prow = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8), "card-subtle")
            prow.pack_start(make_label(f"{p['pid']:>7}  {p['name']}", cls="mono", ellipsize=True), True, True, 0)
            prow.pack_end(
                make_label(f"{p['cpuPercent']:.1f}% CPU  •  {format_bytes(p['rssBytes'])}", cls="mono muted"),
                False,
                False,
                0,
            )
            self.top_procs_box.pack_start(prow, False, False, 0)
        self.top_procs_box.show_all()


class AppsTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager, on_open_terminal, on_browse_folder):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.on_open_terminal = on_open_terminal
        self.on_browse_folder = on_browse_folder
        self.apps = []
        self.status_filter = "all"

        # Toolbar (2 compact rows so it never overflows horizontally)
        tbar = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")
        trow1 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        trow1.pack_start(make_label("Hệ sinh thái Ứng dụng (/home/tdat/src & container)", cls="title-md", ellipsize=True), True, True, 0)
        refresh_btn = make_btn("⟳ Làm mới", cls="btn-cyan", on_click=lambda *_: self.reload())
        trow1.pack_end(refresh_btn, False, False, 0)
        tbar.pack_start(trow1, False, False, 0)

        trow2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.search_entry = Gtk.Entry()
        self.search_entry.set_placeholder_text("Tìm app, port, domain, .NET, Next.js...")
        self.search_entry.connect("changed", lambda *_: self.render_cards())
        trow2.pack_start(self.search_entry, True, True, 0)

        for fid, flabel in [("all", "Tất cả"), ("running", "Đang chạy"), ("stopped", "Đã dừng"), ("infrastructure", "Databases")]:
            b = make_btn(flabel, cls="btn", on_click=lambda _b, f=fid: self._set_filter(f))
            trow2.pack_start(b, False, False, 0)

        tbar.pack_start(trow2, False, False, 0)
        self.pack_start(tbar, False, False, 0)

        sw = Gtk.ScrolledWindow()
        sw.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True)
        sw.add(self.grid)
        self.pack_start(sw, True, True, 0)

    def _set_filter(self, f: str):
        self.status_filter = f
        self.render_cards()

    def reload(self):
        self.api.call_async(
            "GET",
            "/api/apps",
            on_success=self._on_loaded,
            on_error=lambda err: self.fb.toast("Không thể tải danh sách ứng dụng", err, "error"),
        )

    def _on_loaded(self, res: dict):
        self.apps = res.get("apps") or []
        self.render_cards()

    def render_cards(self):
        clear_container(self.grid)
        q = self.search_entry.get_text().strip().lower()

        filtered = []
        for a in self.apps:
            st = a.get("status", "")
            if self.status_filter == "running" and st not in ("running", "partial"):
                continue
            if self.status_filter == "stopped" and st != "stopped":
                continue
            if self.status_filter == "infrastructure" and a.get("category") != "infrastructure":
                continue
            if q:
                hay = " ".join(
                    [
                        a.get("name", ""),
                        a.get("path", ""),
                        " ".join(a.get("techStack") or []),
                        " ".join(a.get("publicDomains") or []),
                        " ".join(str(p.get("port")) for p in (a.get("ports") or [])),
                    ]
                ).lower()
                if q not in hay:
                    continue
            filtered.append(a)

        for idx, app in enumerate(filtered):
            card = self._build_app_card(app)
            self.grid.attach(card, idx % 2, idx // 2, 1, 1)

        self.grid.show_all()

    def _build_app_card(self, app: dict) -> Gtk.Widget:
        card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "card")

        # Header
        hdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        name_lbl = make_label(app.get("name", ""), cls="title-md", ellipsize=True)
        hdr.pack_start(name_lbl, True, True, 0)

        st = app.get("status", "")
        st_cls = "pill-online" if st == "running" else ("pill-warn" if st == "partial" else "pill-offline")
        st_txt = "● ĐANG CHẠY" if st == "running" else ("◐ MỘT PHẦN" if st == "partial" else ("○ ĐÃ DỪNG" if st == "stopped" else "SOURCE/JAR"))
        hdr.pack_end(make_label(st_txt, cls=st_cls), False, False, 0)
        hdr.pack_end(make_label(format_bytes(app.get("diskBytes", 0)), cls="mono muted"), False, False, 0)
        card.pack_start(hdr, False, False, 0)

        card.pack_start(make_label(app.get("path", ""), cls="mono muted", ellipsize=True), False, False, 0)

        # Tech badges
        techs = app.get("techStack") or []
        if techs:
            trow = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=5)
            for t in techs[:5]:
                trow.pack_start(make_label(t, cls="pill-tech"), False, False, 0)
            card.pack_start(trow, False, False, 0)

        # Ports & Domains
        ports = app.get("ports") or []
        doms = app.get("publicDomains") or []
        if ports or doms:
            net_box = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=5), "card-subtle")
            if ports:
                prow = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
                prow.pack_start(make_label("Ports:", cls="muted"), False, False, 0)
                for p in ports:
                    p_cls = "pill-online" if p.get("online") else "pill-offline"
                    extra = f" {p['latencyMs']}ms" if p.get("online") else ""
                    if p.get("httpStatus"):
                        extra += f" HTTP {p['httpStatus']}"
                    prow.pack_start(make_label(f":{p['port']}{extra}", cls=f"mono {p_cls}"), False, False, 0)
                net_box.pack_start(prow, False, False, 0)

            if doms:
                drow = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
                drow.pack_start(make_label("Domains:", cls="muted"), False, False, 0)
                for dom in doms[:3]:
                    dbtn = make_btn(f"🌐 {dom}", cls="pill-domain", on_click=lambda _b, d=dom: webbrowser.open(f"https://{d}"))
                    drow.pack_start(dbtn, False, False, 0)
                net_box.pack_start(drow, False, False, 0)
            card.pack_start(net_box, False, False, 0)

        # Extras (Camera AI alerts, external storage...)
        for ex in app.get("extras") or []:
            card.pack_start(
                make_label(f"✦ {ex.get('label')}: {ex.get('value')}", cls="mono muted", ellipsize=True),
                False,
                False,
                0,
            )

        # Inspectable config files (wrapping FlowBox so cards stay narrow)
        cfiles = app.get("configFiles") or []
        if cfiles:
            cf_flow = Gtk.FlowBox()
            cf_flow.set_selection_mode(Gtk.SelectionMode.NONE)
            cf_flow.set_min_children_per_line(1)
            cf_flow.set_max_children_per_line(5)
            cf_flow.set_column_spacing(4)
            cf_flow.set_row_spacing(4)
            for cf in cfiles[:5]:
                cf_flow.add(make_btn(cf, cls="btn mono", on_click=lambda _b, a=app, f=cf: self.open_config(a, f, True)))
            card.pack_start(cf_flow, False, False, 0)

        # Action footer
        act_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        if app.get("primaryCompose"):
            act_row.pack_start(make_btn("▶ Up", cls="btn-emerald", on_click=lambda _b, a=app: self.compose_act(a, "up")), False, False, 0)
            act_row.pack_start(make_btn("↻", cls="btn-amber", tooltip="Restart", on_click=lambda _b, a=app: self.compose_act(a, "restart")), False, False, 0)
            act_row.pack_start(make_btn("■", cls="btn-rose", tooltip="Stop", on_click=lambda _b, a=app: self.compose_act(a, "stop")), False, False, 0)
            act_row.pack_start(make_btn("Logs", cls="btn", on_click=lambda _b, a=app: self.compose_act(a, "logs")), False, False, 0)

        act_row.pack_end(
            make_btn(">_ Term", cls="btn-cyan", on_click=lambda _b, p=app["path"]: self.on_open_terminal(p)),
            False,
            False,
            0,
        )
        act_row.pack_end(
            make_btn("📁 Files", cls="btn", on_click=lambda _b, p=app["path"]: self.on_browse_folder(p)),
            False,
            False,
            0,
        )
        card.pack_end(act_row, False, False, 0)
        return card

    def open_config(self, app: dict, filename: str, mask: bool = True):
        q = urllib.parse.urlencode({"id": app["id"], "file": filename, "mask": "true" if mask else "false"})
        is_secret_file = filename.startswith(".env") or "appsettings" in filename.lower()

        def on_ok(res):
            state = {"masked": mask}

            def toggle_secret(btn, text_buf):
                state["masked"] = not state["masked"]
                nq = urllib.parse.urlencode({"id": app["id"], "file": filename, "mask": "true" if state["masked"] else "false"})
                self.api.call_async(
                    "GET",
                    f"/api/apps/file?{nq}",
                    on_success=lambda r2: (
                        text_buf.set_text(r2.get("content", "")),
                        btn.set_label("Hiện Secret" if state["masked"] else "Ẩn Secret"),
                    ),
                    on_error=lambda err: self.fb.toast("Lỗi đọc tệp", err, "error"),
                )

            extra = ("Hiện Secret", toggle_secret) if is_secret_file else None
            self.fb.show_text_viewer(f"{app['name']} — {filename}", res.get("content", ""), extra_button=extra)

        self.api.call_async(
            "GET",
            f"/api/apps/file?{q}",
            on_success=on_ok,
            on_error=lambda err: self.fb.toast(f"Không thể đọc {filename}", err, "error"),
        )

    def compose_act(self, app: dict, action: str):
        def execute():
            self.fb.toast(f"Đang chạy Compose {action.upper()}...", app["name"], "info")
            self.api.call_async(
                "POST",
                "/api/apps/action",
                body={"id": app["id"], "composeFile": app.get("primaryCompose", ""), "action": action},
                timeout=60.0,
                on_success=lambda res: (
                    self.fb.toast(f"Compose {action.upper()} thành công", app["name"], "success") if action != "logs" else None,
                    self.fb.show_text_viewer(f"Docker Compose [{action.upper()}] — {app['name']}", res.get("output") or "(Hoàn tất)"),
                    self.reload() if action != "logs" else None,
                ),
                on_error=lambda err: self.fb.toast(f"Lỗi Compose {action.upper()} ({app['name']})", err, "error"),
            )

        if action == "stop":
            self.fb.confirm(
                "Dừng ứng dụng Docker Compose",
                f"Toàn bộ container của dự án \"{app['name']}\" sẽ tạm dừng phục vụ.",
                target=app["name"],
                confirm_text="Dừng ứng dụng",
                danger=True,
                on_confirm=execute,
            )
        else:
            execute()
