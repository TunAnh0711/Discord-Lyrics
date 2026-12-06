import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ConfigStore } from "../dist/config/store.js"
import { DiscordRateLimiter } from "../dist/core/rateLimiter.js"
import { DiscordStatusClient } from "../dist/clients/discord.js"
import { SpotifyClient } from "../dist/clients/spotify.js"
import { SafeLyricCache } from "../dist/lyrics/cache.js"
import { LyricResolver } from "../dist/lyrics/resolver.js"
import { LyricsSyncEngine } from "../dist/core/syncEngine.js"

test("LyricsSyncEngine combines autoOffset + globalOffsetMs + trackOffsetMs, persists calibration, and enforces rate-limit rules", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "dl-rl-"))
    const originalFetch = globalThis.fetch

    try {
        const configStore = new ConfigStore(join(tempDir, "config.json"))
        configStore.patch({
            auth: { discordToken: "test-discord-token" },
            display: {
                showTimestamp: false,
                showPrefix: false,
                emoji: "<a:az_music:123456789012345678>"
            },
            timing: {
                autoOffset: true,
                offsetMs: 200,
                minUpdateIntervalMs: 3500
            }
        })

        let now = 100000
        let mockStatus = 200
        let mockHeaders = {}
        let mockBody = {}
        const requests = []

        globalThis.fetch = async (url, init) => {
            if (String(url).includes("discord.com")) {
                const parsed = JSON.parse(init.body)
                requests.push(parsed.custom_status)
                return {
                    ok: mockStatus >= 200 && mockStatus < 300,
                    status: mockStatus,
                    headers: {
                        get: (name) => mockHeaders[name.toLowerCase()] ?? null
                    },
                    json: async () => mockBody
                }
            }
            return {
                ok: true,
                status: 204,
                headers: { get: () => null },
                json: async () => ({})
            }
        }

        const rateLimiter = new DiscordRateLimiter(() => now)
        const discord = new DiscordStatusClient(rateLimiter, () => now)
        const spotify = new SpotifyClient(configStore)
        const cache = new SafeLyricCache(join(tempDir, "cache"))
        const mockDoc = {
            lines: Array.from({ length: 15 }, (_, i) => ({
                timeMs: (i + 1) * 1000,
                text: `Line ${i + 1}`
            }))
        }
        cache.set("Song", "Artist", mockDoc, "LRCLIB")

        const resolver = new LyricResolver(
            cache,
            [{ id: "lrclib", displayName: "LRCLIB", fetchLyrics: async () => mockDoc }],
            () => configStore.snapshot().providers
        )

        const engine = new LyricsSyncEngine({
            configStore,
            spotify,
            discord,
            rateLimiter,
            resolver,
            cache,
            now: () => now
        })

        // Verify additive timing: autoDelayMs (350 initial) + globalOffsetMs (200) + trackOffsetMs (0) = 550
        const initSnap = engine.getSnapshot()
        assert.equal(initSnap.autoDelayMs, 350)
        assert.equal(initSnap.globalOffsetMs, 200)
        assert.equal(initSnap.effectiveOffsetMs, 550)

        engine["doc"] = mockDoc
        engine.state.trackId = "track-1"
        engine.state.trackTitle = "Song"
        engine.state.trackArtist = "Artist"
        engine.state.durationMs = 120000
        engine.state.isPlaying = true
        engine.state.hasLyrics = true

        // 1. First line sends with Nitro animated emoji_id & emoji_name (500 + 550 = 1050 > 1000)
        engine.state.progressMs = 500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 1)
        assert.equal(requests[0].emoji_id, "123456789012345678")
        assert.equal(requests[0].emoji_name, "az_music")
        assert.equal(requests[0].text, "Line 1")

        // 2. Rapid line within 3500ms is coalesced locally without hitting Discord
        now += 1500
        engine.state.progressMs = 2000
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 1)
        assert.equal(engine.state.activeText, "Line 2")

        now += 2100
        engine.state.progressMs = 4000
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 2)
        assert.equal(requests[1].text, "Line 4")

        // 3. Per-track offset adjustment persists to SafeLyricCache and resyncs immediately
        now += 4000
        const adjusted = engine.adjustTrackOffset(1000)
        assert.equal(adjusted, 1000)
        assert.equal(cache.get("Song", "Artist")?.offsetMs, 1000)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 3)

        // 4. snapNextLineNow aligns upcoming line immediately and persists computed offset
        now += 4000
        engine.state.progressMs = 5000
        engine.tick(0) // sets nextLine
        const nextLineTime = engine.state.nextLine.timeMs
        const snapRes = engine.snapNextLineNow()
        assert.equal(snapRes.ok, true)
        assert.equal(cache.get("Song", "Artist")?.offsetMs, snapRes.trackOffsetMs)
        assert.equal(engine.state.currentLine?.timeMs, nextLineTime)

        // 5. Proactive x-ratelimit-remaining: 0 pauses for reset-after + 500ms
        now += 4000
        configStore.patch({ timing: { autoOffset: false, offsetMs: 0 } })
        engine.setTrackOffset(0)
        await new Promise((r) => setImmediate(r))
        const beforeProactive = requests.length

        now += 4000
        mockHeaders = { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "10" }
        engine.state.progressMs = 9500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 1)

        now += 8000
        mockHeaders = {}
        engine.state.progressMs = 10500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 1)

        now += 3000
        engine.state.progressMs = 11500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 2)

        // 6. HTTP 429 triggers retry_after + 2s cooldown, blocks clearStatus(), and clears notice afterward
        now += 4000
        mockStatus = 429
        mockBody = { retry_after: 5 }
        engine.state.progressMs = 12500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 3)
        assert.match(engine.state.notice, /Discord rate limited/)

        assert.equal(await discord.clearStatus("test-discord-token"), false)
        assert.equal(requests.length, beforeProactive + 3)

        now += 5000
        mockStatus = 200
        mockBody = {}
        engine.state.progressMs = 13500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 3)

        now += 2500
        engine.state.progressMs = 14500
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, beforeProactive + 4)
        assert.equal(engine.state.notice, "")

        // 7. Rolling 10 req/min cap when minUpdateIntervalMs >= 2000
        requests.length = 0
        now = 500000
        const capLimiter = new DiscordRateLimiter(() => now)
        const capDiscord = new DiscordStatusClient(capLimiter, () => now)
        for (let i = 0; i < 12; i++) {
            if (capLimiter.canSend(3500)) {
                await capDiscord.updateStatus("tok", `Msg ${i}`, "🎶")
            }
            now += 4000
        }
        assert.equal(requests.length, 10)

        now = 561000
        assert.equal(capLimiter.canSend(3500), true)

        // 8. Unrestricted 0 ms mode bypasses 10 req/min cap while honoring real 429 cooldown
        requests.length = 0
        now = 1200000
        mockStatus = 200
        mockBody = {}
        configStore.patch({ timing: { minUpdateIntervalMs: 0, autoOffset: false, offsetMs: 0 } })
        const fastLimiter = new DiscordRateLimiter(() => now)
        const fastDiscord = new DiscordStatusClient(fastLimiter, () => now)
        const fastEngine = new LyricsSyncEngine({
            configStore,
            spotify,
            discord: fastDiscord,
            rateLimiter: fastLimiter,
            resolver,
            cache,
            now: () => now
        })
        fastEngine["doc"] = mockDoc
        fastEngine.state.trackId = "fast-track"
        fastEngine.state.durationMs = 120000
        fastEngine.state.isPlaying = true
        fastEngine.state.hasLyrics = true

        for (let i = 0; i < 12; i++) {
            fastEngine.state.progressMs = (i + 1) * 1000 + 100
            fastEngine.tick(0)
            await new Promise((r) => setImmediate(r))
            now += 100
        }
        assert.equal(requests.length, 12)

        mockStatus = 429
        mockBody = { retry_after: 4 }
        fastEngine.state.progressMs = 13100
        fastEngine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 13)

        now += 1000
        mockStatus = 200
        mockBody = {}
        fastEngine.state.progressMs = 14100
        fastEngine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 13)
    } finally {
        globalThis.fetch = originalFetch
        rmSync(tempDir, { recursive: true, force: true })
    }
})
