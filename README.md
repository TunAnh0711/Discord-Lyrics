# Discord Lyrics Realtime

Real-time Spotify lyrics synced to your Discord custom status — written in strict TypeScript with **zero runtime dependencies**, Discord Nitro custom/animated emoji support, precision per-song lyric sync calibration, and built-in rate-limit protection.

## Features

- **Zero Runtime Dependencies:** Built purely on Node.js (`>= 20`) built-in modules (`node:http`, `node:fs`, `node:crypto`, native `fetch`) and a vanilla ES module web dashboard using Server-Sent Events (SSE).
- **Multi-Provider Lyrics:** Fetches synchronized lyrics from **LRCLIB**, **NetEase Music**, and **QQMusic** with local JSON caching and path-traversal protection.
- **Precision Lyric Sync Calibration:**
  - **Auto-Offset + Global Offset + Per-Track Offset:** Combines measured Discord API latency (`+ 100 ms`), global `offsetMs`, and per-song offsets saved directly in `cache/`.
  - **Live Sync Tuner & 1-Click Snap:** Nudge lyrics (`-1s`, `-250ms`, `-100ms`, `+100ms`, `+250ms`, `+1s`) or click **Khớp câu tiếp theo ngay** right when the singer starts the next line to align the entire song automatically.
  - **LRC `[offset:±ms]` Support & Half-RTT Compensation:** Honors embedded LRC offset tags and compensates Spotify polling with half round-trip time every 3 seconds.
- **Discord Nitro Custom Emoji Support:** Paste static (`<:name:id>`), animated (`<a:name:id>`), CDN URLs, emoji IDs, or standard Unicode emojis with live preview.
- **Flexible Rate-Limit Protection:**
  - Default `0 ms` interval updates every lyric line on beat.
  - Raise **Min status interval** (`>= 2000 ms`) for fast rap songs to enable the rolling `10 requests / minute` budget cap; real Discord `x-ratelimit-*` and `429 retry_after` cooldowns are always respected automatically.
- **Localhost-First Security:** Panel binds strictly to `127.0.0.1`, validates `Host` and `Origin` headers, enforces strict `Content-Security-Policy` (`script-src 'self'; style-src 'self'`), uses OAuth `state` CSRF protection, and stores secrets atomically in `config.json` (`0600`).

## Quick Start

### 1. Install devDependencies & Build

```bash
npm install
npm run build
```

### 2. Run

```bash
npm start
```

Open **`http://127.0.0.1:8686`** in your browser.

### 3. Configure Spotify & Discord

1. Create an application in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and add:
   ```text
   http://127.0.0.1:8686/callback
   ```
   as a **Redirect URI**.
2. Paste your **Discord Token**, **Spotify Client ID**, and **Spotify Client Secret** in the panel, then click **Authorize Spotify**.
3. *(Optional)* To use a Discord Nitro custom/animated emoji, type `\:emoji_name:` in Discord chat to get `<:name:id>` or `<a:name:id>` and paste it into **Status emoji**.

> **Note:** Never commit `config.json` or share your Discord token / Spotify client secret publicly. See [config.example.json](config.example.json) for the schema.

## Scripts

- `npm run typecheck` — Run `tsc --noEmit`
- `npm run build` — Compile TypeScript sources into `dist/`
- `npm test` — Run all unit and security tests (`node --test tests/*.test.mjs`)
- `npm start` — Run `node dist/main.js`

## License

[MIT](LICENSE) © TunAnh0711
