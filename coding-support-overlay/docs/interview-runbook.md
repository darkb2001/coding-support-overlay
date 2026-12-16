# Runbook phỏng vấn — start / stop / restart overlay

Script điều khiển: [`../scripts/interview-control.sh`](../scripts/interview-control.sh)

## Lệnh nhanh (copy nguyên khối)

```bash
cd ~/Documents/AI-Support-Coding/coding-support-overlay

./scripts/interview-control.sh status    # kiểm tra trước khi vào phỏng vấn
./scripts/interview-control.sh start     # chạy overlay (dev, mặc định)
./scripts/interview-control.sh stop      # tắt sạch overlay
./scripts/interview-control.sh restart   # tắt rồi chạy lại
```

Tuỳ chọn:

```bash
./scripts/interview-control.sh start --hidden   # mở ẩn, hiện lại bằng ⌘⇧H hoặc click Dock
./scripts/interview-control.sh start --prod     # build production rồi chạy (npm run build + npm start)
./scripts/interview-control.sh start --bg       # chạy nền, terminal dùng tiếp; log trong ~/Library/Logs/coding-support-overlay/
./scripts/interview-control.sh restart --bg     # restart rồi chạy nền
```

`--bg` tiện khi không muốn giữ terminal: start/stop/restart từ cùng một cửa sổ.
Xem log bằng `tail -f ~/Library/Logs/coding-support-overlay/overlay-*.log`.

> Chọn **một chế độ** (dev hoặc prod) và dùng cố định. Dev và bản build lưu
> localStorage khác origin, nên đổi qua lại có thể phải nhập lại draft JD/CV/lựa chọn.

Có thể thêm alias vào `~/.zshrc` để gõ ngắn:

```bash
alias interview="$HOME/Documents/AI-Support-Coding/coding-support-overlay/scripts/interview-control.sh"
# dùng: interview status | interview start | interview stop | interview restart
```

## Script làm gì

- `start`: kiểm tra dependencies, `.env`, Bridge `:3799`; chặn chạy trùng; chạy foreground
  (Ctrl+C thoát sạch) hoặc `--bg` để chạy nền có log.
- `stop`: gửi SIGTERM để app lưu transcript và thoát. Nếu sau khoảng 12 giây
  overlay vẫn chạy, lệnh báo lỗi và giữ các tiến trình để phiên tiếp tục lưu.
  Khi overlay đã thoát, script dọn dev server `:5173` và audio helper còn sót.
- `restart` = `stop` rồi `start`, tránh lỗi cổng `:5173` còn bị giữ.
- `status`: báo overlay, cổng dev, Bridge `:3799` (provider/model/verified), `.env` và bản build.

## Trình tự an toàn trong buổi phỏng vấn

1. Mở **Cursor** trước để Bridge `:3799` chạy (extension Coding Support Bridge).
2. Chạy `./scripts/interview-control.sh status` — cần `Bridge :3799 : OK ... verified=yes`.
3. `./scripts/interview-control.sh start` (hoặc `restart` nếu vừa sửa code/`.env`).
4. Trong overlay: chọn model → **Test Connection** → nhập JD/CV → **Start Meeting**.
5. Kết thúc buổi: bấm **Kết thúc** để lưu transcript, rồi **✕ Thoát** (hoặc `stop` ở terminal).
   Đừng chỉ đóng cửa sổ/ẩn app nếu muốn dừng capture.
6. Nếu app treo hoặc start lại bị vướng cổng: `./scripts/interview-control.sh stop`
   rồi `./scripts/interview-control.sh start`.

## Lưu ý

- Sửa `.env` (Speechmatics key/backend) phải **thoát hẳn rồi start lại**; refresh UI không nạp lại `.env`.
- Nút **✕ Thoát** trong app và `stop`/`restart` của script đều thoát cả app; **⌘⇧H** chỉ ẩn cửa sổ.
- Bridge nằm trong Cursor: nếu status báo chưa chạy, mở Cursor hoặc chạy command palette
  **“Coding Support: Restart Bridge Server”**; cài/sửa Bridge thì **Developer: Reload Window**.
- `start --prod` chạy `npm run build` mỗi lần nên chậm hơn dev; dùng khi cần bản build ổn định.
- Không commit `.env` hay token `~/.coding-support-bridge/token`.
