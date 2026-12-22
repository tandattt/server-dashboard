import json
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from gi.repository import GLib


def format_bytes(num: float, decimals: int = 1) -> str:
    if not num or num <= 0:
        return "0 B"
    for unit in ["B", "KB", "MB", "GB", "TB"]:
        if num < 1024.0 or unit == "TB":
            if unit == "B":
                return f"{int(num)} B"
            return f"{num:.{decimals}f} {unit}"
        num /= 1024.0
    return f"{num:.1f} TB"


def format_rate(num: float) -> str:
    return f"{format_bytes(num)}/s"


def format_uptime(sec: int) -> str:
    if not sec or sec <= 0:
        return "0s"
    sec = int(sec)
    days = sec // 86400
    hours = (sec % 86400) // 3600
    mins = (sec % 3600) // 60
    if days > 0:
        return f"{days}d {hours}h {mins}m"
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{mins}m {sec % 60}s"


class APIClient:
    """Lightweight threaded HTTP client connecting to the local Go daemon (127.0.0.1:9090)."""

    def __init__(self, base_url: str = "http://127.0.0.1:9090", settings_path: str = "/home/tdat/src/server-dashboard/data/settings.json"):
        self.base_url = base_url.rstrip("/")
        self.settings_path = settings_path
        self.token = ""
        self.username = "admin"

    def auto_login_local(self) -> bool:
        """Automatically authenticates on local loopback using data/.local-desktop-key (zero plaintext password)."""
        try:
            key_path = os.path.join(os.path.dirname(self.settings_path), ".local-desktop-key")
            if os.path.exists(key_path):
                with open(key_path, "r", encoding="utf-8") as f:
                    key = f.read().strip()
                if key:
                    res = self.request_sync("POST", "/api/auth/local-desktop", {"key": key}, timeout=4)
                    self.token = res.get("token", "")
                    self.username = res.get("username", "admin")
                    if self.token:
                        return True
        except Exception:
            pass
        return False

    def login_sync(self, username: str, password: str) -> bool:
        res = self.request_sync("POST", "/api/auth/login", {"username": username, "password": password}, timeout=4)
        self.token = res.get("token", "")
        self.username = res.get("username", username)
        return bool(self.token)

    def request_sync(self, method: str, path: str, body=None, timeout: float = 12.0):
        url = self.base_url + path
        headers = {"Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                err_msg = parsed.get("error") or f"HTTP {e.code}"
                if parsed.get("output"):
                    err_msg = f"{err_msg}\n{parsed['output']}"
            except Exception:
                err_msg = raw or f"HTTP {e.code}"
            raise RuntimeError(err_msg) from e
        except Exception as e:
            raise RuntimeError(str(e)) from e

    def fetch_raw_bytes_sync(self, file_path: str, timeout: float = 8.0) -> bytes:
        q = urllib.parse.urlencode({"path": file_path})
        url = f"{self.base_url}/api/storage/raw?{q}"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.token}"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()

    def fetch_screen_frame_sync(self, timeout: float = 4.0):
        url = f"{self.base_url}/api/screen/frame"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.token}"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            hdrs = {
                "backend": resp.headers.get("X-Screen-Backend", ""),
                "monitor": resp.headers.get("X-Screen-Monitor", ""),
                "logicalW": int(resp.headers.get("X-Logical-Width", "1920") or 1920),
                "logicalH": int(resp.headers.get("X-Logical-Height", "1080") or 1080),
                "streamW": int(resp.headers.get("X-Stream-Width", "1280") or 1280),
                "streamH": int(resp.headers.get("X-Stream-Height", "720") or 720),
            }
            return resp.read(), hdrs

    def call_async(self, method: str, path: str, body=None, on_success=None, on_error=None, timeout: float = 15.0):
        def worker():
            try:
                result = self.request_sync(method, path, body=body, timeout=timeout)
                if on_success:
                    GLib.idle_add(on_success, result)
            except Exception as exc:
                if on_error:
                    GLib.idle_add(on_error, str(exc))

        t = threading.Thread(target=worker, daemon=True)
        t.start()
