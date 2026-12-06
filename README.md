# Discord Lyrics Realtime

Công cụ đồng bộ lời bài hát đang nghe trên **Spotify** lên **Custom Status của Discord** theo thời gian thực — viết bằng **TypeScript thuần (0 dependency runtime)**, hỗ trợ **Custom/Animated Emoji Discord Nitro**, bộ **căn khớp lời theo nhạc trực tiếp cho từng bài hát**, và cơ chế bảo vệ tài khoản khỏi rate limit.

## Tính năng nổi bật

- **Không phụ thuộc thư viện runtime bên ngoài:** xây dựng hoàn toàn trên các module chuẩn của Node.js (`node:http`, `node:fs`, `node:crypto`, `fetch` chuẩn) và giao diện web ES module kết nối qua Server-Sent Events (SSE).
- **Lấy lời bài hát đa nguồn & lưu cache cục bộ:** tự động tìm lời đồng bộ từ **LRCLIB**, **NetEase Music**, và **QQMusic**, lưu cache JSON kèm bảo vệ chống path traversal.
- **Căn khớp lời theo nhạc chính xác:**
  - **Cộng gộp Auto-Offset + Offset chung + Offset riêng từng bài:** tự đo độ trễ mạng Discord (`+ 100 ms`), bù nửa RTT khi lấy tiến độ Spotify mỗi 3 giây, và hỗ trợ thẻ `[offset:±ms]` có sẵn trong file LRC.
  - **Live Sync Tuner ngay trên Web Panel:** các nút đẩy nhanh `-1s`, `-250ms`, `-100ms`, `Reset (0)`, `+100ms`, `+250ms`, `+1s` và nút **Khớp câu tiếp theo ngay** — bấm đúng lúc ca sĩ bắt đầu hát dòng **Next** để tự căn chuẩn cả bài và tự lưu riêng cho bài hát đó trong `cache/`.
- **Hỗ trợ Custom & Animated Emoji Discord Nitro:** dán trực tiếp `<:ten:id>`, `<a:ten:id>`, link CDN Discord, ID emoji hoặc emoji Unicode thường kèm xem trước trực tiếp.
- **Tùy chỉnh độ trễ & chống Rate Limit linh hoạt:**
  - Mặc định `Min status interval = 0 ms` để mỗi câu hát nhảy đúng nhịp ngay lập tức.
  - Có thể đặt tự do bất kỳ khoảng cách nào; nếu đặt `< 2000 ms`, giao diện sẽ hiện cảnh báo nhắc nhở, còn đặt `≥ 2000 ms` sẽ bật giới hạn `10 request / phút` cho các bài rap đổi câu nhanh. Hệ thống luôn tự động tôn trọng header `x-ratelimit-*` và cooldown `429 retry_after` từ Discord.
- **Bảo mật ưu tiên localhost:** Web Panel chỉ lắng nghe trên `127.0.0.1`, kiểm tra header `Host` & `Origin`, chặn CSRF, bảo vệ OAuth `state`, áp dụng `Content-Security-Policy` nghiêm ngặt (`script-src 'self'; style-src 'self'`) và lưu `config.json` với quyền `0600`.

---

## Yêu cầu hệ thống

- **Node.js `>= 20.0.0`**

---

## Cài đặt & Sử dụng

### 1. Cài đặt devDependencies và biên dịch

```bash
npm install
npm run build
```

### 2. Khởi chạy

```bash
npm start
```

Mở trình duyệt và truy cập **`http://127.0.0.1:8686`**.

### 3. Cấu hình Spotify & Discord

1. Vào [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), tạo một ứng dụng mới và thêm **Redirect URI**:
   ```text
   http://127.0.0.1:8686/callback
   ```
2. Trong bảng điều khiển tại `http://127.0.0.1:8686`:
   - Dán **Discord Token** của bạn vào ô tương ứng (có nút **Check** để kiểm tra nhanh).
   - Dán **Spotify Client ID** và **Spotify Client Secret**.
   - Bấm **Authorize Spotify** để cấp quyền đọc bài hát đang phát.
3. *(Tùy chọn)* Dùng **Custom Emoji Discord Nitro**:
   - Trong khung chat Discord, gõ `\:ten_emoji:` rồi nhấn Enter để lấy mã dạng `<:ten:123456789012345678>` (tĩnh) hoặc `<a:ten:123456789012345678>` (động).
   - Dán vào ô **Status emoji** trong mục **Display & Nitro Emoji**.

---

## Cách căn lời bài hát khớp với nhạc

Trong khung **Now Playing** trên Web Panel:
- Nếu **lời chạy chậm hơn tiếng hát**: bấm **`+100ms`** / **`+250ms`** / **`+1s`**.
- Nếu **lời chạy sớm hơn tiếng hát**: bấm **`-100ms`** / **`-250ms`** / **`-1s`**.
- **Cách nhanh nhất:** nhìn dòng **Next**, chờ đúng khoảnh khắc ca sĩ bắt đầu hát câu đó rồi bấm **Khớp câu tiếp theo ngay** — hệ thống sẽ tự tính offset chuẩn cho cả bài và lưu vào cache.

---

## Các biến Template nâng cao

Khi bật **Enable custom status template**, bạn có thể dùng các biến sau (tối đa 128 ký tự theo giới hạn của Discord):

- `{lyrics}`, `{lyrics_upper}`, `{lyrics_lower}`, `{lyrics_clean}` — Lời câu hiện tại (chữ thường/hoa/bỏ dấu câu)
- `{next_lyrics}` — Lời câu tiếp theo
- `{timestamp}`, `{duration}` — Mốc thời gian hiện tại và tổng thời lượng bài hát
- `{title}`, `{title_clean}`, `{artist}` — Tên bài hát và tên nghệ sĩ

---

## Các lệnh hỗ trợ

- `npm run typecheck` — Kiểm tra kiểu TypeScript (`tsc --noEmit`)
- `npm run build` — Biên dịch mã nguồn TypeScript sang thư mục `dist/`
- `npm test` — Chạy toàn bộ test đơn vị và bảo mật (`node --test tests/*.test.mjs`)
- `npm start` — Chạy ứng dụng (`node dist/main.js`)

---

## Lưu ý bảo mật

**Tuyệt đối không** chia sẻ hay đẩy tệp `config.json`, `cache/`, hoặc `app.log` lên GitHub vì `config.json` chứa Discord Token và Spotify Secret của bạn. Dự án đã cấu hình sẵn [.gitignore](.gitignore) và cung cấp mẫu cấu hình rỗng tại [config.example.json](config.example.json).

---

## Giấy phép

[MIT](LICENSE) © TunAnh0711
