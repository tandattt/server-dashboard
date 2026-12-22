# NexusOps — Trung Tâm Trực Quan Hóa & Điều Hành Server

Hệ thống Web Dashboard quản trị toàn diện máy chủ Linux được thiết kế riêng cho hạ tầng `/home/tdat/src` & `/home/tdat/container`, xây dựng bằng **Go** (Backend hệ thống hiệu năng cao, siêu nhẹ RAM) kết hợp **React 19 + TypeScript + Tailwind CSS v4 + Xterm.js** (nhúng trực tiếp vào **1 file binary duy nhất** qua `embed.FS`).

## Tính năng nổi bật

1. **Tổng quan Phần cứng Thời gian thực (WebSocket 2s/lần)**
   - Đo tải tổng CPU và **chi tiết từng luồng CPU (8 threads)**, Load Average (`1m / 5m / 15m`), xung nhịp MHz.
   - Giám sát **Nhiệt độ phần cứng** (`/sys/class/thermal`) và **Nguồn sạc AC / Pin** (`/sys/class/power_supply`).
   - Chi tiết RAM, Cache, Available, **Swap** kèm hệ thống **Cảnh báo thông minh** (OOM Risk, ổ cứng đầy, quá nhiệt, mất nguồn AC).
   - Biểu đồ Time-series thời gian thực cho CPU/RAM/Swap và tốc độ Mạng (RX/TX) + Đọc/Ghi ổ đĩa.

2. **Quản trị Hệ sinh thái Ứng dụng (`/home/tdat/src` & `/home/tdat/container`)**
   - Tự động nhận diện toàn bộ dự án (`Camera`, `coffee`, `cnc`, `FB`, `image-storage-hub`, `mailbox`, `mynote`, `sculptok-dotnet`, `wesculpt`, `mindx/gamemaker`, `mindx/trial-web`, `elearning`, `postgres`, `mysql`...).
   - Tự nhận diện công nghệ (`.NET Core`, `Next.js`, `Python AI / OpenVINO`, `Java Spring Boot`, `PostgreSQL`, `MySQL`), đo dung lượng từng dự án, đếm số ảnh cảnh báo AI của `Camera/alerts` và dung lượng kho ảnh `/home/tdat/storage/image`.
   - Kiểm tra trạng thái sống + độ trễ (ms) + mã HTTP của từng Port và tự ánh xạ với tên miền Public trên **Cloudflare Tunnel**.
   - Điều khiển trực tiếp `docker compose` (`Up`, `Restart`, `Stop`, `Logs`), xem nhanh tệp cấu hình (`docker-compose.yml`, `Dockerfile`, `.env`, `appsettings.json` có nút **Ẩn/Hiện mật khẩu**), mở nhanh **Web Terminal** hoặc **File Explorer** ngay tại thư mục dự án.

3. **Quản trị Docker Engine (`/var/run/docker.sock`)**
   - Theo dõi Containers kèm thông số **CPU%, RAM, Network I/O** trực tiếp.
   - Điều khiển vòng đời (`Start`, `Stop`, `Restart`, `Pause/Unpause`, `Remove`), đọc Container Logs và `Docker Inspect` JSON.
   - Quản lý Images (xóa, dọn dẹp `Prune` giải phóng ổ cứng), Volumes và Networks.

4. **Bảng Port / Socket & Công cụ Kiểm tra Kết nối (Port Prober)**
   - Đọc trực tiếp từ `/proc/net/tcp*` & `/proc/net/udp*` kết hợp ánh xạ inode tiến trình `/proc/<pid>/fd`.
   - Phân loại rõ Port mở công khai (`0.0.0.0`) và Port nội bộ (`127.0.0.1`), thống kê trạng thái kết nối TCP (`ESTABLISHED`, `TIME_WAIT`...).
   - Tích hợp công cụ Test Ping TCP / HTTP URL ngay trên giao diện.

5. **Cloudflare Tunnel, FRP & Nginx Gateway**
   - Đọc trực tiếp `/etc/cloudflared/config.yml` (`*.tdat.site`, `*.carot.site`), `/home/tdat/frp_0.61.1_linux_amd64/frpc.toml` và `/etc/nginx/sites-enabled/*`, tự động ping kiểm tra từng Backend nội bộ xem domain nào đang sống hay đang tắt.

6. **Quản lý Tiến trình (htop Web) & Dịch vụ Systemd**
   - Tìm kiếm, sắp xếp tiến trình theo CPU%, RAM, PID, Uptime và gửi tín hiệu `SIGTERM` / `SIGKILL`.
   - Quản lý các dịch vụ `systemd` (`cloudflared`, `nginx`, `snap.docker.dockerd`, `frpc`, `tailscaled`, `rustdesk`, `xrdp`, `ssh`...) và đọc nhật ký `journalctl`.

7. **Trình duyệt Dung lượng, Tệp, Log & Xem Ảnh Trực Tiếp**
   - Duyệt cây thư mục an toàn, đọc file cấu hình/log và **xem trực tiếp ảnh** (như ảnh cảnh báo từ `Camera/alerts` hoặc `/home/tdat/storage/image`).

8. **Web Terminal Tương tác thật (Linux PTY qua WebSocket)**
   - Cửa sổ dòng lệnh Bash đầy đủ màu sắc (`xterm-256color`), hỗ trợ `htop`, `vim`, chuyển nhanh thư mục dự án và thanh phím tắt lệnh quản trị.

9. **Bảo mật & Nhật ký Quản trị (Audit Log)**
   - Xác thực bằng HMAC Token, đổi tài khoản/mật khẩu ngay trên giao diện, lưu lịch sử mọi thao tác điều khiển vào `data/audit.json`.

10. **Stream Màn Hình & Điều Khiển Trực Tiếp (Live KVM — Wayland PipeWire / X11)**
   - Truyền trực tiếp màn hình máy chủ thời gian thực qua WebSocket nhị phân độ trễ thấp (tích hợp sẵn `org.gnome.Mutter.ScreenCast` + `RemoteDesktop` + `PipeWire` / `GStreamer`, tự động bật/tắt tiến trình capture theo nhu cầu — `0% CPU` khi không có người xem).
   - Thao tác trực tiếp chuột (di chuyển, click trái/phải/giữa, kéo thả, cuộn trang), bàn phím vật lý đầy đủ keycode Linux `evdev`, thanh phím tắt hệ thống (`Super`, `Alt+Tab`, `Ctrl+Alt+T`, `Alt+F4`, `Super+L`...), ô gõ/dán văn bản nhanh, chụp ảnh màn hình `.jpg` và tùy chỉnh độ phân giải / FPS / chất lượng JPEG ngay khi đang xem.

---

## Cách Build & Chạy

### 1. Build lại (khi sửa code Frontend hoặc Backend)
```bash
cd /home/tdat/src/server-dashboard
chmod +x build.sh install-service.sh
./build.sh
```

### 2. Chạy trực tiếp
```bash
/home/tdat/src/server-dashboard/server-dashboard
```
Mặc định lắng nghe tại cổng `:9090` (`http://localhost:9090`).
- **Tài khoản mặc định lần đầu:** `admin`
- **Mật khẩu mặc định lần đầu:** `tdat1234` *(hãy đổi ngay trong mục Bảo mật & Audit Log)*

### 3. Cài đặt làm Dịch vụ Hệ thống (Khuyên dùng để tự chạy khi khởi động máy & có full quyền Docker / Systemd)
```bash
sudo bash /home/tdat/src/server-dashboard/install-service.sh
```
