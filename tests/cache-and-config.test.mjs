import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ConfigStore } from "../dist/config/store.js"
import { SafeLyricCache, sanitizeTrackFileName, safeCacheFilePath } from "../dist/lyrics/cache.js"
import { LyricResolver } from "../dist/lyrics/resolver.js"

test("SafeLyricCache sanitizes filenames, rejects path traversal, persists per-track offset, and manages entries", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "dl-cache-"))
    try {
        assert.equal(
            sanitizeTrackFileName("Bầu Trời Mới", "Da LAB"),
            "Bầu Trời Mới - Da LAB.json"
        )
        assert.equal(
            sanitizeTrackFileName('Bad: "Track/Name?*"', "..Artist|Test"),
            "Bad_ _Track_Name___ - _Artist_Test.json"
        )

        assert.equal(safeCacheFilePath(tempDir, "../config.json"), null)
        assert.equal(safeCacheFilePath(tempDir, "..\\config.json"), null)
        assert.equal(safeCacheFilePath(tempDir, "notes.txt"), null)
        assert.ok(safeCacheFilePath(tempDir, "Bầu Trời Mới - Da LAB.json"))

        const cache = new SafeLyricCache(tempDir)
        let disabledCalled = false

        const resolver = new LyricResolver(
            cache,
            [
                {
                    id: "lrclib",
                    displayName: "LRCLIB",
                    fetchLyrics: async () => {
                        disabledCalled = true
                        return { lines: [{ timeMs: 1000, text: "disabled" }] }
                    }
                },
                {
                    id: "netease",
                    displayName: "NetEase Music",
                    fetchLyrics: async () => ({ lines: [] })
                },
                {
                    id: "qqmusic",
                    displayName: "QQMusic",
                    fetchLyrics: async () => ({ lines: [{ timeMs: 2000, text: "Found" }] })
                }
            ],
            () => ({ lrclib: false, netease: true, qqmusic: true })
        )

        const first = await resolver.resolve("Track:1", "Artist/2")
        assert.equal(disabledCalled, false)
        assert.equal(first.source, "QQMusic")
        assert.equal(first.trackOffsetMs, 0)
        assert.equal(first.doc?.lines.length, 1)

        assert.equal(cache.setOffset("Track:1", "Artist/2", -450), true)
        assert.equal(cache.setOffset("Missing", "Track", 100), false)

        const second = await resolver.resolve("Track:1", "Artist/2")
        assert.equal(second.source, "Cache (QQMusic)")
        assert.equal(second.trackOffsetMs, -450)

        // Refetch preserves per-track offset
        const refetched = await resolver.resolve("Track:1", "Artist/2", { forceRefresh: true })
        assert.equal(refetched.trackOffsetMs, -450)

        const entries = cache.list()
        assert.equal(entries.length, 1)
        assert.equal(entries[0].offsetMs, -450)
        assert.equal(cache.deleteFile("../config.json"), false)
        assert.equal(cache.deleteFile(entries[0].fileName), true)
        assert.equal(cache.list().length, 0)

        cache.set("A", "B", { lines: [{ timeMs: 1, text: "x" }] }, "LRCLIB")
        cache.set("C", "D", { lines: [{ timeMs: 2, text: "y" }] }, "LRCLIB")
        assert.equal(cache.clear(), 2)
    } finally {
        rmSync(tempDir, { recursive: true, force: true })
    }
})

test("ConfigStore blocks prototype pollution, uses sync-friendly defaults, allows unrestricted delays >= 0, and persists atomically", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "dl-cfg-"))
    try {
        const cfgPath = join(tempDir, "config.json")
        const store = new ConfigStore(cfgPath)

        const defaults = store.snapshot()
        assert.equal(defaults.timing.offsetMs, 0)
        assert.equal(defaults.timing.minUpdateIntervalMs, 0)
        assert.equal(defaults.timing.autoOffset, true)

        const malicious = JSON.parse(JSON.stringify({
            __proto__: { polluted: true },
            constructor: { prototype: { polluted: true } },
            auth: { discordToken: '"my-secret-token"' },
            display: { emoji: "x".repeat(200) },
            timing: { offsetMs: -30000, autoOffsetSamples: -3, minUpdateIntervalMs: 500 }
        }))

        assert.equal(store.patch(malicious), true)
        assert.equal(({}).polluted, undefined)

        const snap = store.snapshot()
        assert.equal(snap.auth.discordToken, "my-secret-token")
        assert.equal(snap.display.emoji.length, 128)
        assert.equal(snap.timing.offsetMs, -30000)
        assert.equal(snap.timing.autoOffsetSamples, 1)
        assert.equal(snap.timing.minUpdateIntervalMs, 500)

        store.patch({ timing: { offsetMs: 30000, minUpdateIntervalMs: -10 } })
        assert.equal(store.snapshot().timing.offsetMs, 30000)
        assert.equal(store.snapshot().timing.minUpdateIntervalMs, 0)

        store.patch({ timing: { minUpdateIntervalMs: 60000 } })
        assert.equal(store.snapshot().timing.minUpdateIntervalMs, 60000)

        store.save()

        const reloaded = new ConfigStore(cfgPath)
        const loadedSnap = reloaded.load()
        assert.equal(loadedSnap.auth.discordToken, "my-secret-token")
        assert.equal(loadedSnap.timing.minUpdateIntervalMs, 60000)
    } finally {
        rmSync(tempDir, { recursive: true, force: true })
    }
})
