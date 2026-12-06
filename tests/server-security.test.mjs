import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import http from "node:http"

import { ConfigStore } from "../dist/config/store.js"
import { DiscordRateLimiter } from "../dist/core/rateLimiter.js"
import { DiscordStatusClient } from "../dist/clients/discord.js"
import { SpotifyClient } from "../dist/clients/spotify.js"
import { SafeLyricCache } from "../dist/lyrics/cache.js"
import { LyricResolver } from "../dist/lyrics/resolver.js"
import { LyricsSyncEngine } from "../dist/core/syncEngine.js"
import { startWebServer } from "../dist/web/server.js"

async function startTestServer() {
    const tempDir = mkdtempSync(join(tmpdir(), "dl-web-"))
    const configStore = new ConfigStore(join(tempDir, "config.json"))
    const rateLimiter = new DiscordRateLimiter()
    const discord = new DiscordStatusClient(rateLimiter)
    const spotify = new SpotifyClient(configStore)
    const cache = new SafeLyricCache(join(tempDir, "cache"))
    const resolver = new LyricResolver(cache, [], () => configStore.snapshot().providers)
    const engine = new LyricsSyncEngine({ configStore, spotify, discord, rateLimiter, resolver, cache })

    const handle = startWebServer(
        { configStore, spotify, discord, cache, engine },
        { host: "127.0.0.1", port: 0 }
    )

    await new Promise((resolve) => {
        if (handle.server.listening) return resolve()
        handle.server.once("listening", resolve)
    })

    const addr = handle.server.address()
    return {
        addr,
        engine,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        cleanup: async () => {
            await handle.close()
            rmSync(tempDir, { recursive: true, force: true })
        }
    }
}

test("Web server binds strictly to 127.0.0.1 and enforces CSP + security headers", async () => {
    const ctx = await startTestServer()
    try {
        assert.equal(ctx.addr.address, "127.0.0.1")

        const res = await fetch(`${ctx.baseUrl}/`)
        assert.equal(res.status, 200)
        assert.equal(res.headers.get("x-content-type-options"), "nosniff")
        assert.equal(res.headers.get("x-frame-options"), "DENY")
        assert.equal(res.headers.get("referrer-policy"), "no-referrer")
        const csp = res.headers.get("content-security-policy") || ""
        assert.ok(csp.includes("default-src 'self'"))
        assert.ok(csp.includes("script-src 'self'"))
        assert.ok(!csp.includes("unsafe-inline"))
    } finally {
        await ctx.cleanup()
    }
})

test("Web server blocks DNS rebinding, cross-origin CSRF, missing OAuth state, and cache traversal; serves calibration APIs & SSE", async () => {
    const ctx = await startTestServer()
    try {
        // 1. DNS rebinding via spoofed Host header
        const hostStatus = await new Promise((resolve, reject) => {
            const req = http.request(
                {
                    hostname: "127.0.0.1",
                    port: ctx.addr.port,
                    path: "/",
                    method: "GET",
                    headers: { Host: `evil.com:${ctx.addr.port}` }
                },
                (res) => {
                    res.resume()
                    resolve(res.statusCode)
                }
            )
            req.on("error", reject)
            req.end()
        })
        assert.equal(hostStatus, 403)

        // 2. Cross-origin POST blocked (pause & track-offset)
        const csrfRes = await fetch(`${ctx.baseUrl}/api/control/pause`, {
            method: "POST",
            headers: {
                "Origin": "https://evil.example",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ paused: true })
        })
        assert.equal(csrfRes.status, 403)

        const offsetCsrfRes = await fetch(`${ctx.baseUrl}/api/control/track-offset`, {
            method: "POST",
            headers: {
                "Origin": "https://evil.example",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ deltaMs: 250 })
        })
        assert.equal(offsetCsrfRes.status, 403)

        // 3. OAuth callback without valid state blocked
        const cbRes = await fetch(`${ctx.baseUrl}/callback?code=abc`)
        assert.equal(cbRes.status, 403)

        // 4. Cache traversal rejected
        const travRes = await fetch(`${ctx.baseUrl}/api/cache/..%2Fconfig.json`, {
            method: "DELETE",
            headers: { "X-Requested-With": "DiscordLyricsUI" }
        })
        assert.equal(travRes.status, 400)

        // 5. Valid /api/state includes timing calibration fields
        const stateRes = await fetch(`${ctx.baseUrl}/api/state`)
        assert.equal(stateRes.status, 200)
        const stateJson = await stateRes.json()
        assert.equal(typeof stateJson.isPlaying, "boolean")
        assert.equal(typeof stateJson.autoDelayMs, "number")
        assert.equal(typeof stateJson.trackOffsetMs, "number")
        assert.equal(typeof stateJson.effectiveOffsetMs, "number")

        // 6. Track offset adjustment & snap-next endpoints work with CSRF header
        const nudgeRes = await fetch(`${ctx.baseUrl}/api/control/track-offset`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "DiscordLyricsUI"
            },
            body: JSON.stringify({ deltaMs: 250 })
        })
        assert.equal(nudgeRes.status, 200)
        const nudgeJson = await nudgeRes.json()
        assert.equal(nudgeJson.trackOffsetMs, 250)

        ctx.engine.state.nextLine = { timeMs: 12000, text: "Upcoming line" }
        ctx.engine.state.progressMs = 10000
        const snapRes = await fetch(`${ctx.baseUrl}/api/control/snap-next`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "DiscordLyricsUI"
            },
            body: JSON.stringify({})
        })
        assert.equal(snapRes.status, 200)
        const snapJson = await snapRes.json()
        assert.equal(snapJson.ok, true)
        assert.equal(typeof snapJson.trackOffsetMs, "number")

        // 7. SSE /api/events sends initial config + state events
        const controller = new AbortController()
        const sseRes = await fetch(`${ctx.baseUrl}/api/events`, { signal: controller.signal })
        assert.equal(sseRes.status, 200)
        assert.ok(sseRes.headers.get("content-type")?.includes("text/event-stream"))

        const reader = sseRes.body.getReader()
        const chunk = await reader.read()
        const text = new TextDecoder().decode(chunk.value)
        assert.ok(text.includes("event: config"))
        controller.abort()
    } finally {
        await ctx.cleanup()
    }
})
