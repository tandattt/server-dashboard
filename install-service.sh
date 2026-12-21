#!/usr/bin/env bash
set -euo pipefail

if [ "$EUID" -ne 0 ]; then
  echo "Vui lòng chạy bằng sudo: sudo bash /home/tdat/src/server-dashboard/install-service.sh"
  exit 1
fi

APP_DIR="/home/tdat/src/server-dashboard"
BIN_PATH="$APP_DIR/server-dashboard"

if [ ! -x "$BIN_PATH" ]; then
  echo "Không tìm thấy file thực thi $BIN_PATH — hãy chạy ./build.sh trước."
  exit 1
fi

# Tắt bản user-level service (nếu đang bật) để chuyển sang dịch vụ root toàn hệ thống
if [ -d /run/user/1000 ]; then
  sudo -u tdat XDG_RUNTIME_DIR=/run/user/1000 systemctl --user stop server-dashboard.service >/dev/null 2>&1 || true
fi
/usr/bin/fuser -k 9090/tcp >/dev/null 2>&1 || true

# Bật linger cho user tdat và cấp quyền ACL tự động mỗi lần khởi động
loginctl enable-linger tdat >/dev/null 2>&1 || true
if command -v setfacl >/dev/null 2>&1 && [ -S /var/run/docker.sock ]; then
  setfacl -m u:tdat:rw /var/run/docker.sock || true
fi

cat >/etc/systemd/system/server-dashboard.service <<EOF
[Unit]
Description=NexusOps Server Control Center (Go + Embedded React)
After=network-online.target snap.docker.dockerd.service
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=$APP_DIR
Environment="DASHBOARD_DATA_DIR=$APP_DIR/data"
Environment="DASHBOARD_ADDR=:9090"
Environment="PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin:/home/tdat/.local/go/bin"
ExecStartPre=-/usr/bin/fuser -k 9090/tcp
ExecStart=$BIN_PATH
ExecStartPost=-/usr/bin/setfacl -m u:tdat:rw /var/run/docker.sock
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# Đảm bảo thư mục data vẫn đọc được thuận tiện
chown -R tdat:tdat "$APP_DIR/data" 2>/dev/null || true

systemctl daemon-reload
systemctl enable --now server-dashboard.service
systemctl status server-dashboard.service --no-pager
echo ""
echo "=============================================================="
echo " Đã cài đặt và bật tự khởi động server-dashboard.service (ROOT)!"
echo " Truy cập tại: http://localhost:9090 (hoặc IP LAN:9090)"
echo "=============================================================="
