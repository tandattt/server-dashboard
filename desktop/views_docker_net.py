import json
import urllib.parse
import webbrowser
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk

from api_client import APIClient, format_bytes
from theme import add_cls, make_btn, make_label, FeedbackManager


def clear_box(box: Gtk.Container):
    for ch in box.get_children():
        box.remove(ch)


class DockerTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.mode = "containers"

        # Header bar
        hbar = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card")
        self.lbl_title = make_label("Docker Engine", cls="title-md", ellipsize=True)
        hbar.pack_start(self.lbl_title, True, True, 0)

        for mid, mlabel in [("containers", "Containers"), ("images", "Images"), ("volumes", "Volumes"), ("networks", "Networks")]:
            hbar.pack_start(make_btn(mlabel, cls="btn", on_click=lambda _b, m=mid: self.switch_mode(m)), False, False, 0)

        self.chk_stats = Gtk.CheckButton(label="Stats")
        self.chk_stats.set_active(True)
        self.chk_stats.connect("toggled", lambda *_: self.reload())
        hbar.pack_start(self.chk_stats, False, False, 0)

        hbar.pack_start(make_btn("⟳", cls="btn-cyan", tooltip="Làm mới", on_click=lambda *_: self.reload()), False, False, 0)
        self.pack_start(hbar, False, False, 0)

        sw = Gtk.ScrolledWindow()
        sw.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.content_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        sw.add(self.content_box)
        self.pack_start(sw, True, True, 0)

    def switch_mode(self, m: str):
        self.mode = m
        self.reload()

    def reload(self):
        if self.mode == "containers":
            st_flag = "true" if self.chk_stats.get_active() else "false"
            self.api.call_async(
                "GET",
                f"/api/docker/containers?stats={st_flag}",
                on_success=self._render_containers,
                on_error=lambda err: self.fb.toast("Lỗi kết nối Docker", err, "error"),
            )
        else:
            self.api.call_async(
                "GET",
                "/api/docker/resources",
                on_success=self._render_resources,
                on_error=lambda err: self.fb.toast("Lỗi đọc tài nguyên Docker", err, "error"),
            )

    def _render_containers(self, res: dict):
        clear_box(self.content_box)
        st = res.get("status") or {}
        if not st.get("available"):
            warn = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8), "alert-warn")
            warn.pack_start(make_label(f"Chưa có quyền truy cập {st.get('socketPath', '/var/run/docker.sock')}", cls="title-md"), False, False, 0)
            if st.get("fixHint"):
                warn.pack_start(make_label(st["fixHint"], cls="mono", selectable=True, wrap=True), False, False, 0)
            self.content_box.pack_start(warn, False, False, 0)
            self.content_box.show_all()
            return

        self.lbl_title.set_text(
            f"Quản trị Docker Engine  (v{st.get('serverVersion', '')} • {st.get('running', 0)}/{st.get('containers', 0)} running)"
        )

        for c in res.get("containers") or []:
            running = c.get("state") == "running"
            card = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")

            # Row 1: Name + Status + Compose (left) | Live Stats (right)
            r1 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            dot = "●" if running else "○"
            r1.pack_start(make_label(f"{dot} {c['name']} ({c['shortId']})", cls="title-md mono", ellipsize=True), False, False, 0)
            r1.pack_start(
                make_label(c.get("status", ""), cls="pill-online" if running else "pill-tech"),
                False,
                False,
                0,
            )
            if c.get("composeProject"):
                r1.pack_start(make_label(f"compose: {c['composeProject']}", cls="pill-domain mono"), False, False, 0)

            if running and c.get("hasStats"):
                r1.pack_end(
                    make_label(
                        f"CPU {c.get('cpuPercent', 0):.1f}%  •  RAM {format_bytes(c.get('memUsage', 0))}  •  "
                        f"↓{format_bytes(c.get('netRx', 0), 0)} ↑{format_bytes(c.get('netTx', 0), 0)}",
                        cls="mono muted",
                    ),
                    False,
                    False,
                    0,
                )
            card.pack_start(r1, False, False, 0)

            # Row 2: Image & Ports (left, ellipsized) | Action buttons (right)
            r2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            ports = c.get("ports") or []
            ptxt = "  ".join(
                (f"{p.get('IP') or '0.0.0.0'}:{p['PublicPort']}→{p['PrivatePort']}" if p.get("PublicPort") else f"{p['PrivatePort']}/{p['Type']}")
                for p in ports[:4]
            )
            meta_txt = f"{c.get('image', '')}" + (f"   [{ptxt}]" if ptxt else "")
            r2.pack_start(make_label(meta_txt, cls="mono muted", ellipsize=True), True, True, 0)

            acts = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=5)
            cid, cname = c["id"], c["name"]
            if not running:
                acts.pack_start(make_btn("▶ Start", cls="btn-emerald", on_click=lambda _b, i=cid, n=cname: self.container_act(i, n, "start")), False, False, 0)
            else:
                acts.pack_start(make_btn("↻ Restart", cls="btn-amber", on_click=lambda _b, i=cid, n=cname: self.container_act(i, n, "restart")), False, False, 0)
                acts.pack_start(make_btn("■ Stop", cls="btn-rose", on_click=lambda _b, i=cid, n=cname: self.container_act(i, n, "stop")), False, False, 0)

            acts.pack_start(make_btn("Logs", cls="btn", on_click=lambda _b, item=c: self.show_logs(item)), False, False, 0)
            acts.pack_start(make_btn("Inspect", cls="btn", on_click=lambda _b, item=c: self.show_inspect(item)), False, False, 0)
            acts.pack_start(make_btn("🗑", cls="btn-rose", tooltip="Xóa container", on_click=lambda _b, i=cid, n=cname: self.container_act(i, n, "remove")), False, False, 0)
            r2.pack_end(acts, False, False, 0)
            card.pack_start(r2, False, False, 0)

            self.content_box.pack_start(card, False, False, 0)

        self.content_box.show_all()

    def container_act(self, cid: str, cname: str, action: str):
        def run():
            self.api.call_async(
                "POST",
                "/api/docker/container/action",
                body={"id": cid, "action": action},
                on_success=lambda _: (
                    self.fb.toast(f"Đã {action.upper()} container", cname, "success"),
                    self.reload(),
                ),
                on_error=lambda err: self.fb.toast(f"Không thể {action} {cname}", err, "error"),
            )

        if action == "remove":
            self.fb.confirm(
                "Xóa vĩnh viễn Container",
                "Container này sẽ bị dừng và xóa khỏi Docker Engine. Dữ liệu không gắn Volume ngoài sẽ bị mất.",
                target=cname,
                confirm_text="Xóa Container",
                danger=True,
                on_confirm=run,
            )
        elif action == "stop":
            self.fb.confirm(
                "Dừng Container đang chạy",
                "Ứng dụng gắn với container này sẽ tạm ngừng phục vụ cho đến khi bật lại.",
                target=cname,
                confirm_text="Dừng Container",
                danger=True,
                on_confirm=run,
            )
        else:
            run()

    def show_logs(self, c: dict):
        self.api.call_async(
            "GET",
            f"/api/docker/container/logs?id={c['id']}&tail=300",
            on_success=lambda res: self.fb.show_text_viewer(f"Container Logs — {c['name']} ({c['shortId']})", res.get("logs") or "(Chưa có log)"),
            on_error=lambda err: self.fb.toast("Không thể đọc Container Logs", err, "error"),
        )

    def show_inspect(self, c: dict):
        self.api.call_async(
            "GET",
            f"/api/docker/container/inspect?id={c['id']}",
            on_success=lambda res: self.fb.show_text_viewer(
                f"Docker Inspect — {c['name']}", json.dumps(res.get("inspect"), indent=2, ensure_ascii=False)
            ),
            on_error=lambda err: self.fb.toast("Không thể đọc Docker Inspect", err, "error"),
        )

    def _render_resources(self, res: dict):
        clear_box(self.content_box)
        if self.mode == "images":
            top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
            imgs = res.get("images") or []
            top.pack_start(make_label(f"Tổng số {len(imgs)} Docker Images", cls="muted"), True, True, 0)
            top.pack_end(make_btn("🗑 Dọn dẹp Images thừa (Prune)", cls="btn-rose", on_click=lambda *_: self._prune_images()), False, False, 0)
            self.content_box.pack_start(top, False, False, 0)

            for img in imgs:
                row = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10), "card-subtle")
                tags = ", ".join(img.get("repoTags") or [])
                row.pack_start(make_label(f"{tags}   ({img.get('shortId', '')})", cls="mono", ellipsize=True), True, True, 0)
                row.pack_end(
                    make_btn("Xóa", cls="btn-rose", on_click=lambda _b, iid=img["id"], t=tags: self._delete_image(iid, t)),
                    False,
                    False,
                    0,
                )
                row.pack_end(make_label(format_bytes(img.get("size", 0)), cls="mono"), False, False, 8)
                self.content_box.pack_start(row, False, False, 0)

        elif self.mode == "volumes":
            for v in res.get("volumes") or []:
                row = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2), "card-subtle")
                row.pack_start(make_label(f"{v.get('name')}  [{v.get('driver')}]", cls="mono"), False, False, 0)
                row.pack_start(make_label(v.get("mountpoint", ""), cls="mono muted", ellipsize=True), False, False, 0)
                self.content_box.pack_start(row, False, False, 0)

        elif self.mode == "networks":
            for n in res.get("networks") or []:
                row = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10), "card-subtle")
                row.pack_start(
                    make_label(f"{n.get('name')} ({n.get('id')})  •  driver: {n.get('driver')}  •  subnet: {n.get('subnet') or '--'}", cls="mono"),
                    True,
                    True,
                    0,
                )
                row.pack_end(make_label(f"{n.get('containers', 0)} containers", cls="pill-online mono"), False, False, 0)
                self.content_box.pack_start(row, False, False, 0)

        self.content_box.show_all()

    def _prune_images(self):
        self.fb.confirm(
            "Dọn dẹp Docker Images thừa",
            "Toàn bộ Docker Images không còn gắn với container nào sẽ bị xóa để giải phóng ổ cứng.",
            confirm_text="Dọn dẹp ngay",
            danger=False,
            on_confirm=lambda: self.api.call_async(
                "POST",
                "/api/docker/images/prune",
                on_success=lambda r: (
                    self.fb.toast("Đã dọn dẹp Images", f"Giải phóng {format_bytes(r.get('spaceReclaimed', 0))}", "success"),
                    self.reload(),
                ),
                on_error=lambda err: self.fb.toast("Lỗi Prune Images", err, "error"),
            ),
        )

    def _delete_image(self, image_id: str, label: str):
        self.fb.confirm(
            "Xóa Docker Image",
            "Bạn có chắc chắn muốn xóa Docker Image này khỏi máy chủ?",
            target=label,
            confirm_text="Xóa Image",
            danger=True,
            on_confirm=lambda: self.api.call_async(
                "DELETE",
                f"/api/docker/image?id={urllib.parse.quote(image_id)}",
                on_success=lambda _: (self.fb.toast("Đã xóa Docker Image", label, "success"), self.reload()),
                on_error=lambda err: self.fb.toast("Không thể xóa Docker Image", err, "error"),
            ),
        )


class PortsTunnelsTab(Gtk.Box):
    def __init__(self, api: APIClient, fb: FeedbackManager, initial_mode: str = "ports"):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.set_margin_top(12)
        self.set_margin_bottom(12)
        self.set_margin_start(14)
        self.set_margin_end(14)

        self.api = api
        self.fb = fb
        self.mode = initial_mode
        self.ports_data = []
        self.ports_summary = {}
        self.tunnels_data = {}

        # Top Switcher + Probe Bar (2 compact rows so it fits narrow screens)
        top = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
        r1 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        r1.pack_start(make_btn("📡 Bảng Port & Socket", cls="btn-cyan", on_click=lambda *_: self.set_mode("ports")), False, False, 0)
        r1.pack_start(make_btn("🌐 Cloudflare, FRP & Nginx", cls="btn-purple", on_click=lambda *_: self.set_mode("tunnels")), False, False, 0)

        self.search_entry = Gtk.Entry()
        self.search_entry.set_placeholder_text("Lọc port, app, domain...")
        self.search_entry.connect("changed", lambda *_: self.render())
        r1.pack_start(self.search_entry, True, True, 0)
        r1.pack_end(make_btn("⟳ Quét lại", cls="btn", on_click=lambda *_: self.reload()), False, False, 0)
        top.pack_start(r1, False, False, 0)

        r2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        r2.pack_start(make_label("Test kết nối Port / URL:", cls="muted"), False, False, 0)
        self.probe_entry = Gtk.Entry()
        self.probe_entry.set_text("127.0.0.1:5004")
        self.probe_entry.connect("activate", lambda *_: self.run_probe())
        r2.pack_start(self.probe_entry, True, True, 0)
        r2.pack_end(make_btn("Test Ping / HTTP", cls="btn-emerald", on_click=lambda *_: self.run_probe()), False, False, 0)
        top.pack_start(r2, False, False, 0)
        self.pack_start(top, False, False, 0)

        sw = Gtk.ScrolledWindow()
        sw.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        self.body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        sw.add(self.body)
        self.pack_start(sw, True, True, 0)

    def set_mode(self, mode: str):
        self.mode = mode
        self.render()

    def reload(self):
        self.api.call_async("GET", "/api/ports", on_success=self._on_ports, on_error=lambda e: self.fb.toast("Lỗi quét Port", e, "error"))
        self.api.call_async("GET", "/api/tunnels", on_success=self._on_tunnels, on_error=lambda e: self.fb.toast("Lỗi quét Tunnel", e, "error"))

    def _on_ports(self, res):
        self.ports_data = res.get("ports") or []
        self.ports_summary = res.get("summary") or {}
        if self.mode == "ports":
            self.render()

    def _on_tunnels(self, res):
        self.tunnels_data = res or {}
        if self.mode == "tunnels":
            self.render()

    def run_probe(self, target_override=None):
        target = target_override or self.probe_entry.get_text().strip()
        if not target:
            return
        if target_override:
            self.probe_entry.set_text(target_override)
        self.api.call_async(
            "POST",
            "/api/ports/probe",
            body={"target": target},
            on_success=lambda r: self.fb.toast(
                f"{'ONLINE' if r.get('reachable') else 'OFFLINE'} — {r.get('target')}",
                f"Độ trễ: {r.get('latencyMs', 0)} ms"
                + (f" • HTTP {r['httpStatus']}" if r.get("httpStatus") else "")
                + (f" • {r['error']}" if r.get("error") else ""),
                "success" if r.get("reachable") else "error",
            ),
            on_error=lambda err: self.fb.toast("Probe thất bại", err, "error"),
        )

    def render(self):
        clear_box(self.body)
        q = self.search_entry.get_text().strip().lower()

        if self.mode == "ports":
            s = self.ports_summary
            st_map = s.get("tcpStates") or {}
            sum_lbl = add_cls(
                make_label(
                    f"TCP: {s.get('listeningTcp', 0)}  •  UDP: {s.get('listeningUdp', 0)}  •  "
                    f"Public: {s.get('publicPorts', 0)}  •  Local: {s.get('localOnlyPorts', 0)}  •  "
                    f"ESTABLISHED: {st_map.get('ESTABLISHED', 0)}  •  TIME_WAIT: {st_map.get('TIME_WAIT', 0)}",
                    cls="mono",
                    ellipsize=True,
                ),
                "card-subtle",
            )
            self.body.pack_start(sum_lbl, False, False, 0)

            store = Gtk.ListStore(str, str, str, str, str, str, str, int)
            for p in self.ports_data:
                hay = f"{p.get('port')} {p.get('protocol')} {p.get('appName')} {p.get('process')} {p.get('publicDomain')} {p.get('localAddr')}".lower()
                if q and q not in hay:
                    continue
                proc = f"{p['process']} ({p['pid']})" if p.get("process") else "root/system"
                scope = "0.0.0.0 Public" if p.get("scope") == "public" else "Localhost"
                store.append([
                    f":{p['port']}",
                    p.get("protocol", "").upper(),
                    p.get("localAddr", ""),
                    scope,
                    p.get("appName") or "--",
                    proc,
                    p.get("publicDomain") or "--",
                    int(p["port"]),
                ])

            tv = Gtk.TreeView(model=store)
            for idx, col_title in enumerate(["Port", "Giao thức", "Địa chỉ Bind", "Phạm vi", "Ứng dụng / Dịch vụ", "Tiến trình", "Public Domain"]):
                renderer = Gtk.CellRendererText()
                col = Gtk.TreeViewColumn(col_title, renderer, text=idx)
                col.set_resizable(True)
                tv.append_column(col)

            tv.connect("row-activated", lambda view, path, _col: self.run_probe(f"127.0.0.1:{view.get_model()[path][7]}"))
            self.body.pack_start(tv, True, True, 0)

        else:
            tname = self.tunnels_data.get("tunnelName") or "proxypal"
            cf_hdr = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            cf_hdr.pack_start(
                make_label(f"Cloudflare Tunnel ({tname}) — /etc/cloudflared/config.yml", cls="title-md", ellipsize=True),
                True,
                True,
                0,
            )
            cf_hdr.pack_end(
                make_btn("↻ Restart Cloudflared", cls="btn-amber", on_click=lambda *_: self._restart_cloudflared()),
                False,
                False,
                0,
            )
            self.body.pack_start(cf_hdr, False, False, 0)

            # Always-visible Add / Update Cloudflare Domain & Port form
            cf_form = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), "card")
            fr1 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            self.cf_host_entry = Gtk.Entry()
            self.cf_host_entry.set_placeholder_text("Tên miền (VD: panel.tdat.site)")
            self.cf_proto_combo = Gtk.ComboBoxText()
            for pid, plbl in [("http", "http://localhost:"), ("https", "https://localhost:"), ("tcp", "tcp://localhost:")]:
                self.cf_proto_combo.append(pid, plbl)
            self.cf_proto_combo.set_active_id("http")
            self.cf_port_entry = Gtk.Entry()
            self.cf_port_entry.set_placeholder_text("Port (VD: 9090)")
            self.cf_port_entry.set_width_chars(12)
            self.cf_port_entry.connect("activate", lambda *_: self._save_cf_route())

            fr1.pack_start(self.cf_host_entry, True, True, 0)
            fr1.pack_start(self.cf_proto_combo, False, False, 0)
            fr1.pack_start(self.cf_port_entry, False, False, 0)
            cf_form.pack_start(fr1, False, False, 0)

            fr2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            self.cf_chk_restart = Gtk.CheckButton(label="Tự động Restart cloudflared sau khi lưu")
            self.cf_chk_restart.set_active(True)
            fr2.pack_start(self.cf_chk_restart, True, True, 0)
            fr2.pack_end(
                make_btn("+ Thêm / Cập nhật Domain", cls="btn-cyan-solid", on_click=lambda *_: self._save_cf_route()),
                False,
                False,
                0,
            )
            cf_form.pack_start(fr2, False, False, 0)
            self.body.pack_start(cf_form, False, False, 0)

            grid = Gtk.Grid(column_spacing=8, row_spacing=8, column_homogeneous=True)
            routes = [
                r for r in (self.tunnels_data.get("cloudflared") or [])
                if not q or q in f"{r.get('hostname')} {r.get('service')} {r.get('appName')}".lower()
            ]
            for idx, rt in enumerate(routes):
                c = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6), "card-subtle")
                lbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
                hbtn = make_btn(f"🌐 {rt['hostname']}", cls="pill-domain", on_click=lambda _b, h=rt["hostname"]: webbrowser.open(f"https://{h}"))
                hbtn.set_halign(Gtk.Align.START)
                app_tag = f" ({rt['appName']})" if rt.get("appName") else ""
                lbox.pack_start(hbtn, False, False, 0)
                lbox.pack_start(make_label(f"→ {rt['service']}{app_tag}", cls="mono muted", ellipsize=True), False, False, 0)
                c.pack_start(lbox, True, True, 0)

                rbox = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
                rbox.set_valign(Gtk.Align.CENTER)
                if rt.get("healthy"):
                    htxt = f"ONLINE {rt.get('latencyMs', 0)}ms"
                    rbox.pack_start(make_label(htxt, cls="pill-online mono"), False, False, 0)
                else:
                    rbox.pack_start(make_label("OFFLINE", cls="pill-offline mono"), False, False, 0)
                rbox.pack_start(
                    make_btn("✎", cls="btn", tooltip="Sửa port của domain này", on_click=lambda _b, r=rt: self._fill_cf_form(r)),
                    False,
                    False,
                    0,
                )
                rbox.pack_start(
                    make_btn("🗑", cls="btn-rose", tooltip="Xóa domain khỏi config.yml", on_click=lambda _b, h=rt["hostname"]: self._delete_cf_route(h)),
                    False,
                    False,
                    0,
                )
                c.pack_end(rbox, False, False, 0)
                grid.attach(c, idx % 2, idx // 2, 1, 1)
            self.body.pack_start(grid, False, False, 0)

            # FRP & Nginx
            for fp in self.tunnels_data.get("frpProxies") or []:
                fcard = add_cls(Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8), "card")
                fcard.pack_start(
                    make_label(
                        f"FRP Proxy [{fp.get('type', '').upper()}] {fp.get('name')}:  {fp.get('localIp')}:{fp.get('localPort')} ⇄ {fp.get('serverAddr')}:{fp.get('remotePort')}",
                        cls="mono",
                    ),
                    True,
                    True,
                    0,
                )
                fcard.pack_end(
                    make_label("Local OK" if fp.get("healthy") else "Local Down", cls="pill-online" if fp.get("healthy") else "pill-offline"),
                    False,
                    False,
                    0,
                )
                self.body.pack_start(fcard, False, False, 0)

            for ns in self.tunnels_data.get("nginxSites") or []:
                ncard = add_cls(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2), "card")
                ncard.pack_start(make_label(f"Nginx Site: {ns.get('name')} ({ns.get('path')})", cls="title-md mono"), False, False, 0)
                ncard.pack_start(
                    make_label(f"listen: {', '.join(ns.get('listens') or ['80'])}  •  server_name: {ns.get('serverName') or '_'}  •  root: {ns.get('root') or '--'}", cls="mono muted"),
                    False,
                    False,
                    0,
                )
                self.body.pack_start(ncard, False, False, 0)

        self.body.show_all()

    def _fill_cf_form(self, rt: dict):
        self.cf_host_entry.set_text(rt.get("hostname", ""))
        self.cf_proto_combo.set_active_id(rt.get("protocol", "http") or "http")
        self.cf_port_entry.set_text(str(rt.get("localPort", "") or ""))
        self.cf_port_entry.grab_focus()

    def _save_cf_route(self):
        host = self.cf_host_entry.get_text().strip()
        port_str = self.cf_port_entry.get_text().strip()
        try:
            port_num = int(port_str)
        except ValueError:
            port_num = 0
        if not host or port_num < 1 or port_num > 65535:
            self.fb.toast("Thiếu thông tin", "Vui lòng nhập Tên miền và Port hợp lệ (1–65535).", "warning")
            return
        proto = self.cf_proto_combo.get_active_id() or "http"
        want_restart = self.cf_chk_restart.get_active()

        def on_ok(res):
            if res.get("overview"):
                self.tunnels_data = res["overview"]
                self.render()
            if want_restart and not res.get("restarted") and res.get("restartMessage"):
                self.fb.toast(f"Đã lưu {host} → {res.get('service')}", res["restartMessage"], "warning")
            else:
                self.fb.toast(
                    f"Đã lưu {host} → {res.get('service')}",
                    "Đã khởi động lại cloudflared.service!" if res.get("restarted") else "Đã cập nhật /etc/cloudflared/config.yml",
                    "success",
                )

        self.api.call_async(
            "POST",
            "/api/tunnels/cloudflared/route",
            body={"hostname": host, "protocol": proto, "port": port_num, "restart": want_restart},
            on_success=on_ok,
            on_error=lambda err: self.fb.toast("Lưu cấu hình Cloudflare thất bại", err, "error"),
        )

    def _delete_cf_route(self, hostname: str):
        want_restart = self.cf_chk_restart.get_active()

        def do_del():
            q = urllib.parse.urlencode({"hostname": hostname, "restart": "true" if want_restart else "false"})
            self.api.call_async(
                "DELETE",
                f"/api/tunnels/cloudflared/route?{q}",
                on_success=lambda res: (
                    setattr(self, "tunnels_data", res.get("overview") or self.tunnels_data),
                    self.render(),
                    self.fb.toast(
                        f"Đã xóa {hostname}",
                        res.get("restartMessage") or "Đã cập nhật /etc/cloudflared/config.yml",
                        "success" if (not want_restart or res.get("restarted")) else "warning",
                    ),
                ),
                on_error=lambda err: self.fb.toast(f"Không thể xóa {hostname}", err, "error"),
            )

        self.fb.confirm(
            "Xóa Domain khỏi Cloudflare Tunnel",
            "Tên miền này sẽ bị gỡ khỏi /etc/cloudflared/config.yml (có sao lưu bản .bak).",
            target=hostname,
            confirm_text="Xóa Domain",
            danger=True,
            on_confirm=do_del,
        )

    def _restart_cloudflared(self):
        self.api.call_async(
            "POST",
            "/api/tunnels/cloudflared/restart",
            on_success=lambda res: (
                self.fb.toast(
                    "Khởi động lại Cloudflared" if res.get("restarted") else "Cần quyền Root để Restart",
                    res.get("message", ""),
                    "success" if res.get("restarted") else "warning",
                ),
                self.reload() if res.get("restarted") else None,
            ),
            on_error=lambda err: self.fb.toast("Restart Cloudflared thất bại", err, "error"),
        )
