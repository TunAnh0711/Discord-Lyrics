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

test("DiscordRateLimiter + DiscordStatusClient + LyricsSyncEngine protect against 429 and support Nitro emoji + word-by-word", async () => {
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
                autoOffset: false,
                offsetMs: 0,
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
            now: () => now
        })

        // Inject loaded doc directly to test tick pacing deterministically
        engine["doc"] = mockDoc
        engine.state.trackId = "track-1"
        engine.state.trackTitle = "Song"
        engine.state.trackArtist = "Artist"
        engine.state.durationMs = 120000
        engine.state.isPlaying = true
        engine.state.hasLyrics = true

        // 1. First line sends with Nitro animated emoji_id & emoji_name
        engine.state.progressMs = 1100
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 1)
        assert.equal(requests[0].emoji_id, "123456789012345678")
        assert.equal(requests[0].emoji_name, "az_music")
        assert.equal(requests[0].text, "Line 1")

        // 2. Rapid line within 3500ms is coalesced locally without hitting Discord
        now += 1500
        engine.state.progressMs = 2600
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 1)
        assert.equal(engine.state.activeText, "Line 2")

        now += 2100
        engine.state.progressMs = 4700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 2)
        assert.equal(requests[1].text, "Line 4")

        // 3. Proactive x-ratelimit-remaining: 0 pauses for reset-after + 500ms
        now += 4000
        mockHeaders = { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "10" }
        engine.state.progressMs = 5700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 3)

        now += 8000
        mockHeaders = {}
        engine.state.progressMs = 6700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 3)

        now += 3000
        engine.state.progressMs = 7700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 4)

        // 4. HTTP 429 triggers retry_after + 2s cooldown, blocks clearStatus(), and clears notice afterward
        now += 4000
        mockStatus = 429
        mockBody = { retry_after: 5 }
        engine.state.progressMs = 8700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 5)
        assert.match(engine.state.notice, /Discord rate limited/)

        assert.equal(await discord.clearStatus("test-discord-token"), false)
        assert.equal(requests.length, 5)

        now += 5000
        mockStatus = 200
        mockBody = {}
        engine.state.progressMs = 9700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 5)

        now += 2500
        engine.state.progressMs = 10700
        engine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 6)
        assert.equal(engine.state.notice, "")

        // 5. Rolling 10 req/min cap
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

        // 6. Word-by-word accumulate mode + seek reset
        requests.length = 0
        now = 900000
        configStore.patch({
            display: { wordByWord: { enabled: true, style: "accumulate", intervalMs: 2500 } },
            timing: { minUpdateIntervalMs: 2000 }
        })
        const wbwLimiter = new DiscordRateLimiter(() => now)
        const wbwDiscord = new DiscordStatusClient(wbwLimiter, () => now)
        const wbwEngine = new LyricsSyncEngine({
            configStore,
            spotify,
            discord: wbwDiscord,
            rateLimiter: wbwLimiter,
            resolver,
            now: () => now
        })
        const wbwDoc = {
            lines: [
                {
                    timeMs: 1000,
                    text: "Hello my world",
                    words: [
                        { timeMs: 1000, text: "Hello" },
                        { timeMs: 3600, text: "my" },
                        { timeMs: 6200, text: "world" }
                    ]
                },
                { timeMs: 10000, text: "End" }
            ]
        }
        wbwEngine["doc"] = wbwDoc
        wbwEngine.state.trackId = "t2"
        wbwEngine.state.durationMs = 20000
        wbwEngine.state.isPlaying = true
        wbwEngine.state.hasLyrics = true

        wbwEngine.state.progressMs = 1100
        wbwEngine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 1)
        assert.equal(requests[0].text, "Hello")

        now += 2600
        wbwEngine.state.progressMs = 3700
        wbwEngine.tick(0)
        await new Promise((r) => setImmediate(r))
        assert.equal(requests.length, 2)
        assert.equal(requests[1].text, "Hello my")

        wbwEngine.handleSeek(1000)
        assert.equal(wbwEngine.state.activeText, "")
        assert.deepEqual(wbwEngine.state.activeWords, [])

        // 7. Unrestricted low intervals (< 2000 ms) bypass 10 req/min client cap while still honoring real 429 cooldown
        requests.length = 0
        now = 1200000
        mockStatus = 200
        mockBody = {}
        configStore.patch({
            display: { wordByWord: { enabled: false } },
            timing: { minUpdateIntervalMs: 0 }
        })
        const fastLimiter = new DiscordRateLimiter(() => now)
        const fastDiscord = new DiscordStatusClient(fastLimiter, () => now)
        const fastEngine = new LyricsSyncEngine({
            configStore,
            spotify,
            discord: fastDiscord,
            rateLimiter: fastLimiter,
            resolver,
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

        // Real 429 still blocks even when minUpdateIntervalMs = 0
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
