#!/usr/bin/env bash
set -euo pipefail

export PATH="/home/tdat/.local/go/bin:/home/tdat/.nvm/versions/node/v24.16.0/bin:$PATH"
export NODE_OPTIONS="--max-old-space-size=512"
export GOMAXPROCS=2
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "[1/2] Building React + TypeScript Frontend..."
cd "$ROOT_DIR/web"
npm run build

echo "[2/2] Building standalone Go binary (with embedded Frontend)..."
cd "$ROOT_DIR"
go build -ldflags="-s -w" -o server-dashboard.new .
mv -f server-dashboard.new server-dashboard

ls -lh "$ROOT_DIR/server-dashboard"
if systemctl is-active --quiet server-dashboard.service 2>/dev/null; then
  echo "Detected root systemd service -> run: sudo systemctl restart server-dashboard"
elif systemctl --user is-active --quiet server-dashboard.service 2>/dev/null; then
  systemctl --user restart server-dashboard.service
  echo "Restarted systemd --user server-dashboard.service automatically!"
fi
echo "Done! Dashboard is at http://localhost:9090"
