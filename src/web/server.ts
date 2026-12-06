import { createServer, IncomingMessage, Server, ServerResponse } from "node:http"
import { AddressInfo } from "node:net"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { ConfigStore } from "../config/store.js"
import { SpotifyClient } from "../clients/spotify.js"
import { DiscordStatusClient } from "../clients/discord.js"
import { SafeLyricCache, safeCacheFilePath } from "../lyrics/cache.js"
import { LyricsSyncEngine } from "../core/syncEngine.js"

export interface WebServerHandle {
    server: Server
    close: () => Promise<void>
}

export interface WebServerDeps {
    configStore: ConfigStore
    spotify: SpotifyClient
    discord: DiscordStatusClient
    cache: SafeLyricCache
    engine: LyricsSyncEngine
    onLog?: (message: string) => void
}

const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 8686
const MAX_JSON_BODY_BYTES = 64 * 1024
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000

const PUBLIC_DIR = fileURLToPath(new URL("../../public", import.meta.url))

const STATIC_FILES: Record<string, { file: string; contentType: string }> = {
    "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
    "/index.html": { file: "index.html", contentType: "text/html; charset=utf-8" },
    "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
    "/app.js": { file: "app.js", contentType: "application/javascript; charset=utf-8" },
    "/callback-close.js": { file: "callback-close.js", contentType: "application/javascript; charset=utf-8" }
}

const CSP_HEADER =
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://cdn.discordapp.com; connect-src 'self'; frame-ancestors 'none'"

function isLoopbackHost(hostHeader: string | undefined, expectedPort: number | undefined): boolean {
    if (!hostHeader) return false
    const match = hostHeader.trim().toLowerCase().match(/^([a-z0-9.-]+)(?::(\d+))?$/)
    if (!match) return false

    const hostname = match[1]
    const portPart = match[2] ? Number(match[2]) : undefined
    if (hostname !== "127.0.0.1" && hostname !== "localhost") {
        return false
    }
    if (expectedPort && portPart !== undefined && portPart !== expectedPort) {
        return false
    }
    return true
}

export function isLoopbackOrigin(origin: string | undefined, expectedPort: number | undefined): boolean {
    if (!origin) return false
    try {
        const parsed = new URL(origin)
        if (parsed.protocol !== "http:") return false
        const hostname = parsed.hostname.toLowerCase()
        if (hostname !== "127.0.0.1" && hostname !== "localhost") return false
        const port = parsed.port ? Number(parsed.port) : 80
        if (expectedPort && port !== expectedPort) return false
        return true
    } catch {
        return false
    }
}

function applySecurityHeaders(res: ServerResponse): void {
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Content-Security-Policy", CSP_HEADER)
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
    const payload = JSON.stringify(body)
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(payload)
    })
    res.end(payload)
}

function sendHtml(res: ServerResponse, statusCode: number, html: string): void {
    res.writeHead(statusCode, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(html)
    })
    res.end(html)
}

async function readJsonBody(req: IncomingMessage): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = []
        let totalBytes = 0
        let aborted = false

        req.on("data", (chunk: Buffer) => {
            if (aborted) return
            totalBytes += chunk.length
            if (totalBytes > MAX_JSON_BODY_BYTES) {
                aborted = true
                resolve({ ok: false, status: 413, error: "Payload too large" })
                req.destroy()
                return
            }
            chunks.push(chunk)
        })

        req.on("end", () => {
            if (aborted) return
            const text = Buffer.concat(chunks).toString("utf-8").trim()
            if (!text) {
                resolve({ ok: true, data: {} })
                return
            }
            try {
                resolve({ ok: true, data: JSON.parse(text) })
            } catch {
                resolve({ ok: false, status: 400, error: "Invalid JSON body" })
            }
        })

        req.on("error", () => {
            if (!aborted) {
                resolve({ ok: false, status: 400, error: "Request stream error" })
            }
        })
    })
}

export function startWebServer(
    deps: WebServerDeps,
    options?: { host?: string; port?: number }
): WebServerHandle {
    const host = options?.host ?? DEFAULT_HOST
    const configuredPort = options?.port !== undefined
        ? options.port
        : (Number(process.env.PORT) || DEFAULT_PORT)

    const sseClients = new Set<ServerResponse>()
    const pendingOAuthStates = new Map<string, number>()

    const pruneStates = (): void => {
        const now = Date.now()
        for (const [state, expiresAt] of pendingOAuthStates.entries()) {
            if (now > expiresAt) {
                pendingOAuthStates.delete(state)
            }
        }
    }

    const sendSseEvent = (res: ServerResponse, event: string, data: unknown): void => {
        if (res.writableEnded) return
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }

    const broadcastSse = (event: string, data: unknown): void => {
        for (const client of sseClients) {
            sendSseEvent(client, event, data)
        }
    }

    let server: Server

    const getBoundPort = (): number | undefined => {
        const addr = server?.address()
        if (addr && typeof addr === "object") {
            return (addr as AddressInfo).port
        }
        return configuredPort || undefined
    }

    const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        applySecurityHeaders(res)

        const boundPort = getBoundPort()
        if (!isLoopbackHost(req.headers.host, boundPort)) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
            res.end("Forbidden host")
            return
        }

        const method = (req.method || "GET").toUpperCase()
        const url = new URL(req.url || "/", `http://127.0.0.1:${boundPort || DEFAULT_PORT}`)
        const pathname = url.pathname

        if (pathname.startsWith("/api/")) {
            const origin = req.headers.origin
            if (origin !== undefined && !isLoopbackOrigin(origin, boundPort)) {
                sendJson(res, 403, { error: "Forbidden origin" })
                return
            }

            if (method !== "GET" && method !== "HEAD") {
                const hasCsrfHeader = req.headers["x-requested-with"] === "DiscordLyricsUI"
                if (!hasCsrfHeader && !isLoopbackOrigin(origin, boundPort)) {
                    sendJson(res, 403, { error: "Missing CSRF header or valid loopback origin" })
                    return
                }
            }
        }

        // Static UI routes
        if (method === "GET" && Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
            const asset = STATIC_FILES[pathname]
            try {
                const content = readFileSync(join(PUBLIC_DIR, asset.file))
                res.writeHead(200, {
                    "Content-Type": asset.contentType,
                    "Cache-Control": "no-cache",
                    "Content-Length": content.length
                })
                res.end(content)
            } catch {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
                res.end("Not found")
            }
            return
        }

        // SSE event stream
        if (method === "GET" && pathname === "/api/events") {
            res.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive"
            })
            sseClients.add(res)
            sendSseEvent(res, "config", deps.configStore.snapshot())
            sendSseEvent(res, "state", deps.engine.getSnapshot())
            req.on("close", () => {
                sseClients.delete(res)
            })
            return
        }

        if (method === "GET" && pathname === "/api/config") {
            sendJson(res, 200, deps.configStore.snapshot())
            return
        }

        if (method === "PUT" && pathname === "/api/config") {
            const body = await readJsonBody(req)
            if (!body.ok) {
                sendJson(res, body.status, { error: body.error })
                return
            }

            const changed = deps.configStore.patch(body.data)
            if (changed) {
                deps.configStore.save()
                if (body.data && typeof body.data === "object" && "timing" in body.data) {
                    deps.engine.resyncCurrentPosition()
                }
                broadcastSse("config", deps.configStore.snapshot())
                broadcastSse("state", deps.engine.getSnapshot())
            }
            sendJson(res, 200, deps.configStore.snapshot())
            return
        }

        if (method === "GET" && pathname === "/api/state") {
            sendJson(res, 200, deps.engine.getSnapshot())
            return
        }

        if (method === "GET" && pathname === "/api/spotify/auth-url") {
            pruneStates()
            const state = randomBytes(24).toString("hex")
            try {
                const authUrl = deps.spotify.buildAuthorizeUrl(state)
                pendingOAuthStates.set(state, Date.now() + OAUTH_STATE_TTL_MS)
                sendJson(res, 200, { url: authUrl })
            } catch (err) {
                sendJson(res, 400, { error: (err as Error).message })
            }
            return
        }

        if (method === "GET" && pathname === "/callback") {
            const errorParam = url.searchParams.get("error")
            if (errorParam) {
                sendHtml(
                    res,
                    400,
                    "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\"><title>Authorization failed</title></head><body><p>Spotify authorization was cancelled or failed.</p></body></html>"
                )
                return
            }

            const code = url.searchParams.get("code")
            if (!code) {
                sendHtml(
                    res,
                    401,
                    "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\"><title>Missing code</title></head><body><p>Missing authorization code.</p></body></html>"
                )
                return
            }

            pruneStates()
            const state = url.searchParams.get("state") || ""
            const expiresAt = state ? pendingOAuthStates.get(state) : undefined
            if (!state || !expiresAt || Date.now() > expiresAt) {
                sendHtml(
                    res,
                    403,
                    "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\"><title>Invalid OAuth state</title></head><body><p>Invalid or expired OAuth state. Please restart Spotify authorization from the settings panel.</p></body></html>"
                )
                return
            }
            pendingOAuthStates.delete(state)

            const ok = await deps.spotify.exchangeCode(code)
            if (ok) {
                broadcastSse("config", deps.configStore.snapshot())
                broadcastSse("state", deps.engine.getSnapshot())
            }

            sendHtml(
                res,
                200,
                `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Spotify authorization complete</title>
    <script src="/callback-close.js"></script>
  </head>
  <body>
    <p>Authorization complete. You may close this window.</p>
  </body>
</html>`
            )
            return
        }

        if (method === "POST" && pathname === "/api/discord/check-token") {
            const body = await readJsonBody(req)
            if (!body.ok) {
                sendJson(res, body.status, { error: body.error })
                return
            }

            const raw = (body.data as { token?: unknown })?.token
            const token = typeof raw === "string"
                ? raw
                : deps.configStore.snapshot().auth.discordToken

            const result = await deps.discord.verifyToken(token)
            sendJson(res, 200, result)
            return
        }

        if (method === "POST" && pathname === "/api/control/pause") {
            const body = await readJsonBody(req)
            if (!body.ok) {
                sendJson(res, body.status, { error: body.error })
                return
            }

            const requested = (body.data as { paused?: unknown })?.paused
            const nextPaused = typeof requested === "boolean"
                ? requested
                : !deps.engine.state.paused

            await deps.engine.setPaused(nextPaused)
            broadcastSse("state", deps.engine.getSnapshot())
            sendJson(res, 200, { ok: true, paused: nextPaused })
            return
        }

        if (method === "POST" && pathname === "/api/control/refetch") {
            const ok = await deps.engine.refetchLyrics()
            const snapshot = deps.engine.getSnapshot()
            broadcastSse("state", snapshot)
            sendJson(res, 200, {
                ok,
                lyricsSource: snapshot.lyricsSource,
                hasLyrics: snapshot.hasLyrics
            })
            return
        }

        if (method === "POST" && pathname === "/api/control/track-offset") {
            const body = await readJsonBody(req)
            if (!body.ok) {
                sendJson(res, body.status, { error: body.error })
                return
            }

            const payload = (body.data && typeof body.data === "object" ? body.data : {}) as {
                offsetMs?: unknown
                deltaMs?: unknown
            }

            if (typeof payload.deltaMs === "number" && Number.isFinite(payload.deltaMs)) {
                deps.engine.adjustTrackOffset(payload.deltaMs)
            } else if (typeof payload.offsetMs === "number" && Number.isFinite(payload.offsetMs)) {
                deps.engine.setTrackOffset(payload.offsetMs)
            } else {
                sendJson(res, 400, { error: "deltaMs or offsetMs must be a finite number" })
                return
            }

            const snapshot = deps.engine.getSnapshot()
            broadcastSse("state", snapshot)
            sendJson(res, 200, {
                ok: true,
                trackOffsetMs: snapshot.trackOffsetMs,
                effectiveOffsetMs: snapshot.effectiveOffsetMs
            })
            return
        }

        if (method === "POST" && pathname === "/api/control/snap-next") {
            const result = deps.engine.snapNextLineNow()
            const snapshot = deps.engine.getSnapshot()
            broadcastSse("state", snapshot)
            sendJson(res, 200, {
                ...result,
                effectiveOffsetMs: snapshot.effectiveOffsetMs
            })
            return
        }

        if (method === "GET" && pathname === "/api/cache") {
            sendJson(res, 200, { items: deps.cache.list() })
            return
        }

        if (method === "DELETE" && pathname === "/api/cache") {
            const deleted = deps.cache.clear()
            sendJson(res, 200, { deleted })
            return
        }

        if (method === "DELETE" && pathname.startsWith("/api/cache/")) {
            const encodedName = pathname.slice("/api/cache/".length)
            let fileName: string
            try {
                fileName = decodeURIComponent(encodedName)
            } catch {
                sendJson(res, 400, { error: "Malformed cache filename" })
                return
            }

            if (!safeCacheFilePath(deps.cache.cacheDir, fileName)) {
                sendJson(res, 400, { error: "Invalid cache filename" })
                return
            }

            const deleted = deps.cache.deleteFile(fileName)
            if (!deleted) {
                sendJson(res, 404, { error: "Cache entry not found" })
                return
            }

            sendJson(res, 200, { deleted: true, fileName })
            return
        }

        sendJson(res, 404, { error: "Not found" })
    }

    server = createServer((req, res) => {
        void handleRequest(req, res).catch((err) => {
            deps.onLog?.(`Web server error: ${(err as Error)?.message || err}`)
            if (!res.headersSent) {
                sendJson(res, 500, { error: "Internal server error" })
            } else if (!res.writableEnded) {
                res.end()
            }
        })
    })

    const stateTimer = setInterval(() => {
        if (sseClients.size > 0) {
            broadcastSse("state", deps.engine.getSnapshot())
        }
    }, 1000)

    const close = (): Promise<void> => {
        clearInterval(stateTimer)
        for (const client of sseClients) {
            if (!client.writableEnded) {
                client.end()
            }
        }
        sseClients.clear()

        return new Promise((resolve) => {
            server.close(() => resolve())
        })
    }

    server.listen(configuredPort, host)
    return { server, close }
}
