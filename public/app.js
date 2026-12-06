const $ = (id) => document.getElementById(id);

const els = {
  sseBadge: $("sse-badge"),
  npTitle: $("np-title"),
  npArtist: $("np-artist"),
  npSource: $("np-source"),
  npProgressTime: $("np-progress-time"),
  npDurationTime: $("np-duration-time"),
  npProgressFill: $("np-progress-fill"),
  npCurrentLine: $("np-current-line"),
  npNextLine: $("np-next-line"),
  npNotice: $("np-notice"),
  btnPause: $("btn-pause"),
  btnRefetch: $("btn-refetch"),

  discordToken: $("discord-token"),
  toggleDiscordToken: $("toggle-discord-token"),
  btnCheckToken: $("btn-check-token"),
  tokenStatusText: $("token-status-text"),
  spotifyClientId: $("spotify-client-id"),
  spotifyClientSecret: $("spotify-client-secret"),
  toggleSpotifySecret: $("toggle-spotify-secret"),
  spotifyRedirectUri: $("spotify-redirect-uri"),
  btnAuthorizeSpotify: $("btn-authorize-spotify"),
  spotifyAuthBadge: $("spotify-auth-badge"),

  displayEmoji: $("display-emoji"),
  displayTimestamp: $("display-timestamp"),
  displayPrefix: $("display-prefix"),
  displayClearPause: $("display-clear-pause"),
  displayWbwEnabled: $("display-wbw-enabled"),
  wbwPanel: $("wbw-panel"),
  displayWbwStyle: $("display-wbw-style"),
  displayWbwInterval: $("display-wbw-interval"),
  wbwIntervalWarn: $("wbw-interval-warn"),
  statusPreview: $("status-preview"),
  statusCharCount: $("status-char-count"),
  displayTemplateEnabled: $("display-template-enabled"),
  templatePanel: $("template-panel"),
  displayTemplate: $("display-template"),

  timingOffset: $("timing-offset"),
  timingAutoOffset: $("timing-auto-offset"),
  timingSamples: $("timing-samples"),
  timingMinInterval: $("timing-min-interval"),
  minIntervalWarn: $("min-interval-warn"),

  providerLrclib: $("provider-lrclib"),
  providerNetease: $("provider-netease"),
  providerQqmusic: $("provider-qqmusic"),

  cacheCount: $("cache-count"),
  cacheFilter: $("cache-filter"),
  cacheList: $("cache-list"),
  btnCacheRefresh: $("btn-cache-refresh"),
  btnCacheClear: $("btn-cache-clear"),

  btnEmojiHelp: $("btn-emoji-help"),
  btnTemplateHelp: $("btn-template-help"),
  btnRatelimitHelp: $("btn-ratelimit-help"),
  infoDialog: $("info-dialog"),
  dialogTitle: $("dialog-title"),
  dialogBody: $("dialog-body"),
  dialogClose: $("dialog-close")
};

let config = null;
let cachedItems = [];

function apiHeaders(withJson = false) {
  const headers = { "X-Requested-With": "DiscordLyricsUI" };
  if (withJson) headers["Content-Type"] = "application/json";
  return headers;
}

function formatClock(seconds) {
  const safe = Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? Math.floor(Number(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function parseEmojiClient(raw, fallback = "🎶") {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return { id: null, name: fallback, animated: false, custom: false };

  let m = trimmed.match(/^<(a?):([a-zA-Z0-9_~]{1,64}):(\d{17,20})>$/);
  if (m) return { id: m[3], name: m[2], animated: m[1] === "a", custom: true };

  m = trimmed.match(/^(a?):([a-zA-Z0-9_~]{1,64}):(\d{17,20})$/);
  if (m) return { id: m[3], name: m[2], animated: m[1] === "a", custom: true };

  m = trimmed.match(/^([a-zA-Z0-9_~]{1,64}):(\d{17,20})$/);
  if (m) return { id: m[2], name: m[1], animated: false, custom: true };

  m = trimmed.match(/^https?:\/\/cdn\.discordapp\.com\/emojis\/(\d{17,20})\.(gif|png|webp|jpeg|jpg)(?:\?.*)?$/i);
  if (m) return { id: m[1], name: null, animated: m[2].toLowerCase() === "gif", custom: true };

  if (/^\d{17,20}$/.test(trimmed)) return { id: trimmed, name: null, animated: false, custom: true };

  return { id: null, name: trimmed.slice(0, 16), animated: false, custom: false };
}

function showDialog(title, text) {
  els.dialogTitle.textContent = title;
  els.dialogBody.textContent = text;
  els.infoDialog.showModal();
}

function toggleSecretInput(inputEl, buttonEl) {
  const isPwd = inputEl.type === "password";
  inputEl.type = isPwd ? "text" : "password";
  buttonEl.textContent = isPwd ? "Hide" : "Show";
}

async function persistPatch(patch) {
  try {
    const res = await fetch("/api/config", {
      method: "PUT",
      headers: apiHeaders(true),
      body: JSON.stringify(patch)
    });
    if (res.ok) {
      config = await res.json();
      renderPreview();
    }
  } catch {
    // Ignore transient save errors
  }
}

function applyConfigToForm(next) {
  config = next;

  els.discordToken.value = next.auth.discordToken || "";
  els.spotifyClientId.value = next.auth.spotifyClientId || "";
  els.spotifyClientSecret.value = next.auth.spotifyClientSecret || "";
  els.spotifyRedirectUri.value = next.auth.redirectUri || "";
  els.spotifyAuthBadge.classList.toggle("hidden", !next.auth.refreshToken);

  els.displayEmoji.value = next.display.emoji || "";
  els.displayTimestamp.checked = Boolean(next.display.showTimestamp);
  els.displayPrefix.checked = Boolean(next.display.showPrefix);
  els.displayClearPause.checked = Boolean(next.display.clearOnPause);

  const wbw = next.display.wordByWord;
  els.displayWbwEnabled.checked = Boolean(wbw.enabled);
  els.wbwPanel.classList.toggle("hidden", !wbw.enabled);
  els.displayWbwStyle.value = wbw.style === "single" ? "single" : "accumulate";
  els.displayWbwInterval.value = String(wbw.intervalMs ?? 3500);

  const tplEnabled = Boolean(next.display.templateEnabled);
  els.displayTemplateEnabled.checked = tplEnabled;
  els.templatePanel.classList.toggle("hidden", !tplEnabled);
  els.displayTimestamp.disabled = tplEnabled;
  els.displayPrefix.disabled = tplEnabled;
  els.displayTemplate.value = next.display.template || "";

  els.timingOffset.value = String(next.timing.offsetMs ?? 500);
  els.timingAutoOffset.checked = Boolean(next.timing.autoOffset);
  els.timingSamples.value = String(next.timing.autoOffsetSamples ?? 3);
  els.timingMinInterval.value = String(next.timing.minUpdateIntervalMs ?? 3500);

  els.providerLrclib.checked = Boolean(next.providers.lrclib);
  els.providerNetease.checked = Boolean(next.providers.netease);
  els.providerQqmusic.checked = Boolean(next.providers.qqmusic);

  updateDelayWarnings();
  renderPreview();
}

function updateDelayWarnings() {
  const wbwVal = Number(els.displayWbwInterval.value);
  if (els.displayWbwInterval.value !== "" && Number.isFinite(wbwVal) && wbwVal >= 0 && wbwVal < 2500) {
    els.wbwIntervalWarn.textContent =
      `⚠️ Cảnh báo: Độ trễ dưới 2500 ms (hiện tại: ${Math.round(wbwVal)} ms) dễ gặp Discord rate limit (429). Bạn vẫn có thể lưu và sử dụng; hệ thống vẫn tự tôn trọng cooldown nếu Discord trả 429.`;
    els.wbwIntervalWarn.classList.remove("hidden");
  } else {
    els.wbwIntervalWarn.textContent = "";
    els.wbwIntervalWarn.classList.add("hidden");
  }

  const minVal = Number(els.timingMinInterval.value);
  if (els.timingMinInterval.value !== "" && Number.isFinite(minVal) && minVal >= 0 && minVal < 2000) {
    els.minIntervalWarn.textContent =
      `⚠️ Cảnh báo: Khoảng cách dưới 2000 ms (hiện tại: ${Math.round(minVal)} ms) sẽ tắt giới hạn 10 req/phút và dễ bị Discord rate limit (429). Bạn vẫn có thể lưu và sử dụng bình thường.`;
    els.minIntervalWarn.classList.remove("hidden");
  } else {
    els.minIntervalWarn.textContent = "";
    els.minIntervalWarn.classList.add("hidden");
  }
}

function buildPreviewText() {
  if (!config) return "La-la-la";
  const d = config.display;
  const sampleLyrics = d.wordByWord.enabled
    ? (d.wordByWord.style === "single" ? "La-la" : "La-la la...")
    : "La-la-la";
  const sampleNext = "Oh-oh-oh";
  const sampleTitle = "Midnight City (Remastered)";
  const sampleArtist = "M83";
  const ts = formatClock(137);
  const dur = formatClock(243);

  if (!d.templateEnabled) {
    const t = d.showTimestamp ? `[${ts}] ` : "";
    const p = d.showPrefix ? "Song lyrics - " : "";
    return `${t}${p}${sampleLyrics}`.slice(0, 128);
  }

  return (d.template || "[{timestamp}] {lyrics}")
    .replaceAll("{lyrics}", sampleLyrics)
    .replaceAll("{lyrics_upper}", sampleLyrics.toUpperCase())
    .replaceAll("{lyrics_lower}", sampleLyrics.toLowerCase())
    .replaceAll("{lyrics_clean}", sampleLyrics.replace(/['",.]/gi, ""))
    .replaceAll("{timestamp}", ts)
    .replaceAll("{duration}", dur)
    .replaceAll("{next_lyrics}", sampleNext)
    .replaceAll("{title}", sampleTitle)
    .replaceAll("{title_clean}", sampleTitle.replace(/( ?- ?.+)|(\(.+\))/gi, "").trim())
    .replaceAll("{artist}", sampleArtist)
    .replaceAll("♪", "🎶")
    .slice(0, 128);
}

function renderPreview() {
  if (!config) return;
  const emojiSpec = parseEmojiClient(config.display.emoji);
  const text = buildPreviewText();

  els.statusPreview.textContent = "";

  if (emojiSpec.custom && emojiSpec.id) {
    const img = document.createElement("img");
    img.className = "preview-emoji-img";
    img.alt = "";
    const ext = emojiSpec.animated ? "gif" : "webp";
    img.src = `https://cdn.discordapp.com/emojis/${emojiSpec.id}.${ext}?size=48`;
    img.addEventListener("error", () => {
      if (!img.src.includes(".png")) {
        img.src = `https://cdn.discordapp.com/emojis/${emojiSpec.id}.png?size=48`;
      } else {
        img.replaceWith(document.createTextNode("🎶"));
      }
    });
    els.statusPreview.appendChild(img);
  } else if (emojiSpec.name) {
    els.statusPreview.appendChild(document.createTextNode(emojiSpec.name));
  }

  els.statusPreview.appendChild(document.createTextNode(text));
  els.statusCharCount.textContent = `${text.length} / 128`;
}

function renderLiveState(state) {
  els.npTitle.textContent = state.trackTitle || "Not listening";
  els.npArtist.textContent = state.trackArtist || "";
  els.npSource.textContent = state.lyricsSource || "Not fetched";
  els.btnPause.textContent = state.paused ? "Resume Sync" : "Pause Sync";

  els.npProgressTime.textContent = formatClock(Math.round((state.progressMs || 0) / 1000));
  els.npDurationTime.textContent = formatClock(Math.round((state.durationMs || 0) / 1000));
  const pct = state.durationMs > 0
    ? Math.min(100, Math.max(0, (state.progressMs / state.durationMs) * 100))
    : 0;
  els.npProgressFill.style.width = `${pct}%`;

  if (Array.isArray(state.activeWords) && state.activeWords.length > 0 && state.activeWordIndex >= 0) {
    els.npCurrentLine.textContent = "";
    state.activeWords.forEach((word, idx) => {
      if (idx > 0) els.npCurrentLine.appendChild(document.createTextNode(" "));
      const span = document.createElement("span");
      span.textContent = word.text;
      if (idx < state.activeWordIndex) {
        span.className = "word-sung";
      } else if (idx === state.activeWordIndex) {
        span.className = "word-active";
      } else {
        span.className = "word-upcoming";
      }
      els.npCurrentLine.appendChild(span);
    });
  } else {
    els.npCurrentLine.textContent = state.activeText || state.currentLine?.text || "Not available";
  }

  els.npNextLine.textContent = state.nextLine?.text || "—";

  if (state.notice) {
    els.npNotice.textContent = state.notice;
    els.npNotice.classList.remove("hidden");
  } else {
    els.npNotice.textContent = "";
    els.npNotice.classList.add("hidden");
  }

  els.spotifyAuthBadge.classList.toggle("hidden", !state.authorized);
}

async function loadCache() {
  try {
    const res = await fetch("/api/cache", { headers: apiHeaders() });
    if (!res.ok) return;
    const json = await res.json();
    cachedItems = Array.isArray(json.items) ? json.items : [];
    renderCache();
  } catch {
    // Ignore transient cache load errors
  }
}

function renderCache() {
  const query = els.cacheFilter.value.trim().toLowerCase();
  const filtered = query
    ? cachedItems.filter((item) => item.fileName.toLowerCase().includes(query) || item.provider.toLowerCase().includes(query))
    : cachedItems;

  els.cacheCount.textContent = String(cachedItems.length);
  els.cacheList.textContent = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "cache-empty";
    empty.textContent = cachedItems.length === 0 ? "Cache is empty." : "No matching cached songs.";
    els.cacheList.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "cache-row";

    const left = document.createElement("div");
    const nameSpan = document.createElement("span");
    nameSpan.textContent = item.fileName.replace(/\.json$/i, "");
    const metaSpan = document.createElement("span");
    metaSpan.className = "cache-meta";
    metaSpan.textContent = `${item.provider} • ${item.lineCount} lines`;
    left.append(nameSpan, metaSpan);

    const delBtn = document.createElement("button");
    delBtn.className = "btn btn-subtle";
    delBtn.type = "button";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      const res = await fetch(`/api/cache/${encodeURIComponent(item.fileName)}`, {
        method: "DELETE",
        headers: apiHeaders()
      });
      if (res.ok) await loadCache();
    });

    row.append(left, delBtn);
    els.cacheList.appendChild(row);
  }
}

function bindEvents() {
  els.toggleDiscordToken.addEventListener("click", () => toggleSecretInput(els.discordToken, els.toggleDiscordToken));
  els.toggleSpotifySecret.addEventListener("click", () => toggleSecretInput(els.spotifyClientSecret, els.toggleSpotifySecret));

  els.discordToken.addEventListener("change", () => {
    void persistPatch({ auth: { discordToken: els.discordToken.value } });
  });
  els.spotifyClientId.addEventListener("change", () => {
    void persistPatch({ auth: { spotifyClientId: els.spotifyClientId.value } });
  });
  els.spotifyClientSecret.addEventListener("change", () => {
    void persistPatch({ auth: { spotifyClientSecret: els.spotifyClientSecret.value } });
  });
  els.spotifyRedirectUri.addEventListener("change", () => {
    void persistPatch({ auth: { redirectUri: els.spotifyRedirectUri.value } });
  });

  els.btnCheckToken.addEventListener("click", async () => {
    els.tokenStatusText.textContent = "Checking...";
    try {
      const res = await fetch("/api/discord/check-token", {
        method: "POST",
        headers: apiHeaders(true),
        body: JSON.stringify({ token: els.discordToken.value })
      });
      const result = await res.json();
      if (result.valid) {
        els.tokenStatusText.textContent = result.username
          ? `Valid token (@${result.username})`
          : "Valid token";
      } else {
        els.tokenStatusText.textContent = `Token invalid (HTTP ${result.status || 0})`;
      }
    } catch {
      els.tokenStatusText.textContent = "Unable to check token";
    }
  });

  els.btnAuthorizeSpotify.addEventListener("click", async () => {
    try {
      const res = await fetch("/api/spotify/auth-url", { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok || !data.url) {
        showDialog("Spotify Authorization", data.error || "Unable to build authorization URL.");
        return;
      }
      window.open(data.url, "_blank", "noopener");
    } catch {
      showDialog("Spotify Authorization", "Failed to contact local server.");
    }
  });

  els.displayEmoji.addEventListener("input", () => {
    if (config) config.display.emoji = els.displayEmoji.value;
    renderPreview();
    void persistPatch({ display: { emoji: els.displayEmoji.value } });
  });

  els.displayTimestamp.addEventListener("change", () => {
    void persistPatch({ display: { showTimestamp: els.displayTimestamp.checked } });
  });
  els.displayPrefix.addEventListener("change", () => {
    void persistPatch({ display: { showPrefix: els.displayPrefix.checked } });
  });
  els.displayClearPause.addEventListener("change", () => {
    void persistPatch({ display: { clearOnPause: els.displayClearPause.checked } });
  });

  els.displayWbwEnabled.addEventListener("change", () => {
    const enabled = els.displayWbwEnabled.checked;
    els.wbwPanel.classList.toggle("hidden", !enabled);
    void persistPatch({ display: { wordByWord: { enabled } } });
  });
  els.displayWbwStyle.addEventListener("change", () => {
    void persistPatch({ display: { wordByWord: { style: els.displayWbwStyle.value } } });
  });
  els.displayWbwInterval.addEventListener("input", updateDelayWarnings);
  els.displayWbwInterval.addEventListener("change", () => {
    updateDelayWarnings();
    const val = Number(els.displayWbwInterval.value);
    if (Number.isFinite(val)) {
      void persistPatch({ display: { wordByWord: { intervalMs: Math.max(0, Math.round(val)) } } });
    }
  });

  els.displayTemplateEnabled.addEventListener("change", () => {
    const enabled = els.displayTemplateEnabled.checked;
    els.templatePanel.classList.toggle("hidden", !enabled);
    els.displayTimestamp.disabled = enabled;
    els.displayPrefix.disabled = enabled;
    void persistPatch({ display: { templateEnabled: enabled } });
  });
  els.displayTemplate.addEventListener("input", () => {
    if (config) config.display.template = els.displayTemplate.value;
    renderPreview();
    void persistPatch({ display: { template: els.displayTemplate.value } });
  });

  els.timingOffset.addEventListener("change", () => {
    const val = Number(els.timingOffset.value);
    if (Number.isFinite(val)) {
      void persistPatch({ timing: { offsetMs: Math.round(val) } });
    }
  });
  els.timingAutoOffset.addEventListener("change", () => {
    void persistPatch({ timing: { autoOffset: els.timingAutoOffset.checked } });
  });
  els.timingSamples.addEventListener("change", () => {
    void persistPatch({ timing: { autoOffsetSamples: Number(els.timingSamples.value) } });
  });
  els.timingMinInterval.addEventListener("input", updateDelayWarnings);
  els.timingMinInterval.addEventListener("change", () => {
    updateDelayWarnings();
    const val = Number(els.timingMinInterval.value);
    if (Number.isFinite(val)) {
      void persistPatch({ timing: { minUpdateIntervalMs: Math.max(0, Math.round(val)) } });
    }
  });

  els.providerLrclib.addEventListener("change", () => {
    void persistPatch({ providers: { lrclib: els.providerLrclib.checked } });
  });
  els.providerNetease.addEventListener("change", () => {
    void persistPatch({ providers: { netease: els.providerNetease.checked } });
  });
  els.providerQqmusic.addEventListener("change", () => {
    void persistPatch({ providers: { qqmusic: els.providerQqmusic.checked } });
  });

  els.btnPause.addEventListener("click", async () => {
    await fetch("/api/control/pause", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({})
    });
  });

  els.btnRefetch.addEventListener("click", async () => {
    els.btnRefetch.disabled = true;
    els.btnRefetch.textContent = "Refetching...";
    try {
      await fetch("/api/control/refetch", {
        method: "POST",
        headers: apiHeaders(true),
        body: JSON.stringify({})
      });
    } finally {
      els.btnRefetch.disabled = false;
      els.btnRefetch.textContent = "Refetch Lyrics";
    }
  });

  els.cacheFilter.addEventListener("input", renderCache);
  els.btnCacheRefresh.addEventListener("click", loadCache);
  els.btnCacheClear.addEventListener("click", async () => {
    const res = await fetch("/api/cache", { method: "DELETE", headers: apiHeaders() });
    if (res.ok) await loadCache();
  });

  els.btnEmojiHelp.addEventListener("click", () => {
    showDialog(
      "Discord Nitro Custom Emoji",
      "Unicode: paste any emoji such as 🎶 or 🎧.\n\n" +
      "Discord Nitro Custom / Animated Emoji:\n" +
      "1. In Discord chat, type \\:emoji_name: and press Enter to reveal the tag.\n" +
      "2. Paste <:name:123456789012345678> (static) or <a:name:123456789012345678> (animated).\n" +
      "3. You can also paste a Discord CDN emoji URL or raw 17–20 digit emoji ID.\n\n" +
      "Note: Custom/animated server emojis require an active Discord Nitro subscription."
    );
  });

  els.btnTemplateHelp.addEventListener("click", () => {
    showDialog(
      "Template Placeholders",
      "Supported variables:\n" +
      "{lyrics}, {lyrics_upper}, {lyrics_lower}, {lyrics_clean}\n" +
      "{next_lyrics}, {timestamp}, {duration}\n" +
      "{title}, {title_clean}, {artist}\n\n" +
      "Discord truncates custom statuses longer than 128 characters."
    );
  });

  els.btnRatelimitHelp.addEventListener("click", () => {
    showDialog(
      "Discord Rate-Limit Protection",
      "Discord strictly limits PATCH /users/@me/settings requests.\n\n" +
      "• Min status interval (default 3500 ms) coalesces rapid consecutive lines automatically.\n" +
      "• A rolling 60-second window caps updates at 10 requests/minute.\n" +
      "• Discord x-ratelimit-* headers and 429 retry_after cooldowns are honored automatically with adaptive backoff."
    );
  });

  els.dialogClose.addEventListener("click", () => els.infoDialog.close());
}

function connectEvents() {
  const source = new EventSource("/api/events");

  source.addEventListener("open", () => {
    els.sseBadge.textContent = "Live";
    els.sseBadge.className = "badge badge-ok";
  });

  source.addEventListener("config", (ev) => {
    try {
      applyConfigToForm(JSON.parse(ev.data));
    } catch {
      // ignore malformed event
    }
  });

  source.addEventListener("state", (ev) => {
    try {
      renderLiveState(JSON.parse(ev.data));
    } catch {
      // ignore malformed event
    }
  });

  source.addEventListener("error", () => {
    els.sseBadge.textContent = "Reconnecting...";
    els.sseBadge.className = "badge badge-warn";
  });
}

bindEvents();
connectEvents();
void loadCache();
