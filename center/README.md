# NexusOps Center

Chạy các lệnh sau từ thư mục `center/` trên máy có Docker Compose. Lần đầu, sao chép `.env.example` thành `.env` và đặt `CENTER_PASSWORD` dài ít nhất 12 ký tự. Có thể đổi cổng bằng `CENTER_PORT`.

```sh
docker compose up -d --build
docker compose logs -f center
```

Nếu đã có image Linux amd64 đóng gói sẵn, dùng hai lệnh sau để chạy từ image.

```sh
docker load -i nexusops-center-linux-amd64.tar
docker compose up -d --no-build
```

Trung tâm nghe HTTP trên cổng 9091. Trỏ domain HTTPS công khai về cổng này qua reverse proxy có hỗ trợ WebSocket. Chuyển tiếp Host, X-Forwarded-Proto và Authorization. Dữ liệu ghép nối và khóa mã hóa nằm trong volume `center-data`. Khi sao lưu, lưu cả volume và bảo vệ bản sao như thông tin đăng nhập.

1. Đăng nhập trung tâm, chọn **Thêm máy** và nhập tài khoản NexusOps của máy con. Có thể để trống **Tên máy**; khi máy con kết nối, trung tâm sẽ tự điền hostname của máy đó.
2. Sao chép mã kết nối. Mã này dùng cho một máy và được lưu để tự kết nối lại.
3. Đăng nhập dashboard của máy con bằng quyền admin, chọn **Kết nối trung tâm**, nhập domain HTTPS và mã. Mỗi máy con cần bản NexusOps hỗ trợ tính năng này.
4. Chọn **Thông tin** để mở dashboard. Quay lại **Danh sách máy** để đóng các luồng quản lý. Nút gỡ máy thu hồi mã kết nối.
