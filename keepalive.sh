#!/usr/bin/env bash
set -euo pipefail

# Nếu đã cài dịch vụ cấp hệ thống (root), nhường hoàn toàn cho systemd root quản lý
if [ -f /etc/systemd/system/server-dashboard.service ]; then
  exit 0
fi

APP_DIR="/home/tdat/src/server-dashboard"
UID_NUM="$(id -u)"

# Nếu systemd --user đang hoạt động (đã đăng nhập phiên user), kích hoạt qua systemd --user
if [ -d "/run/user/$UID_NUM" ] && XDG_RUNTIME_DIR="/run/user/$UID_NUM" /usr/bin/systemctl --user is-system-running >/dev/null 2>&1; then
  if ! XDG_RUNTIME_DIR="/run/user/$UID_NUM" /usr/bin/systemctl --user is-active --quiet server-dashboard.service; then
    XDG_RUNTIME_DIR="/run/user/$UID_NUM" /usr/bin/systemctl --user start server-dashboard.service >/dev/null 2>&1 || true
  fi
  exit 0
fi

# Trường hợp máy vừa bật nguồn (chưa ai đăng nhập vào màn hình Desktop): tự chạy trực tiếp với flock chống trùng lặp
if ! /usr/bin/ss -tln | grep -q ':9090 '; then
  mkdir -p "$APP_DIR/data"
  cd "$APP_DIR"
  export DASHBOARD_DATA_DIR="$APP_DIR/data"
  export DASHBOARD_ADDR=":9090"
  export PATH="/home/tdat/.local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin"
  nohup /usr/bin/flock -n /tmp/nexusops-dashboard.lock "$APP_DIR/server-dashboard" >>"$APP_DIR/data/boot.log" 2>&1 &
fi
