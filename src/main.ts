import { appendFileSync, unlinkSync } from "node:fs"
import { ConfigStore } from "./config/store.js"
import { DiscordRateLimiter } from "./core/rateLimiter.js"
import { LyricsSyncEngine, formatClockSeconds } from "./core/syncEngine.js"
import { SpotifyClient } from "./clients/spotify.js"
import { DiscordStatusClient } from "./clients/discord.js"
import { SafeLyricCache } from "./lyrics/cache.js"
import { LyricResolver } from "./lyrics/resolver.js"
import { LrcLibProvider } from "./lyrics/providers/lrclib.js"
import { NetEaseProvider } from "./lyrics/providers/netease.js"
import { QQMusicProvider } from "./lyrics/providers/qqmusic.js"
import { startWebServer } from "./web/server.js"

const LOG_FILE = "./app.log"

function resetLog(): void {
    try {
        unlinkSync(LOG_FILE)
    } catch {
        // Ignore if missing
    }
}

function writeLog(message: string): void {
    const time = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    })
    try {
        appendFileSync(LOG_FILE, `[${time}] ${message}\n`)
    } catch {
        // Logging must never terminate the process
    }
}

resetLog()

const configStore = new ConfigStore("./config.json")
configStore.load()

const rateLimiter = new DiscordRateLimiter()
const spotify = new SpotifyClient(configStore, writeLog)
const discord = new DiscordStatusClient(rateLimiter, () => Date.now(), writeLog)
const cache = new SafeLyricCache("./cache")

const resolver = new LyricResolver(
    cache,
    [new LrcLibProvider(), new NetEaseProvider(), new QQMusicProvider()],
    () => configStore.snapshot().providers,
    writeLog
)

const engine = new LyricsSyncEngine({
    configStore,
    spotify,
    discord,
    rateLimiter,
    resolver,
    cache
})

void spotify.refreshAccessToken().finally(() => {
    void engine.pollSpotify()
})

const pollTimer = setInterval(() => {
    void engine.pollSpotify()
}, 3000)

let lastTickAt = Date.now()
let lastConsoleOutput = ""

const tickTimer = setInterval(() => {
    const now = Date.now()
    const delta = now - lastTickAt
    lastTickAt = now

    engine.tick(delta)

    const snap = engine.getSnapshot()
    const fmtMs = (v: number): string => (v >= 0 ? `+${v}` : `${v}`)
    const rendered = [
        "",
        `  Track   : ${snap.trackTitle || "Not listening"}`,
        `  Artist  : ${snap.trackArtist || "-"}`,
        `  Time    : ${formatClockSeconds(Math.round(snap.progressMs / 1000))} / ${formatClockSeconds(Math.round(snap.durationMs / 1000))}`,
        `  Lyric   : ${snap.activeText || snap.currentLine?.text || "Not available"}`,
        `  Source  : ${snap.lyricsSource}`,
        `  Offset  : ${fmtMs(snap.effectiveOffsetMs)} ms (track ${fmtMs(snap.trackOffsetMs)} ms)`,
        snap.paused ? "  Sync    : Paused" : null,
        snap.notice ? `  Notice  : ${snap.notice}` : null,
        `  Panel   : http://127.0.0.1:${Number(process.env.PORT) || 8686}`,
        ""
    ].filter((line) => line !== null).join("\n")

    if (rendered !== lastConsoleOutput) {
        lastConsoleOutput = rendered
        console.clear()
        console.log(rendered)
    }
}, 100)

const web = startWebServer({
    configStore,
    spotify,
    discord,
    cache,
    engine,
    onLog: writeLog
})

let shuttingDown = false
async function shutdown(): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    clearInterval(pollTimer)
    clearInterval(tickTimer)
    await engine.shutdown()
    await web.close()
    process.exit(0)
}

process.on("SIGINT", () => { void shutdown() })
process.on("SIGTERM", () => { void shutdown() })

process.on("uncaughtException", (err) => {
    writeLog(`Uncaught exception: ${err?.stack || String(err)}`)
    if (!err?.message?.includes("fetch failed")) {
        process.exit(1)
    }
})

process.on("unhandledRejection", (reason) => {
    writeLog(`Unhandled rejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`)
})
