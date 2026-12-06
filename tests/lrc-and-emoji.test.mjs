import test from "node:test"
import assert from "node:assert/strict"

import { parseDiscordEmoji } from "../dist/core/emoji.js"
import {
    decodeHtmlEntities,
    parseLrcDocument,
    deriveWordTimings,
    chunkWordSteps,
    resolveKaraokeState
} from "../dist/core/lrc.js"

test("parseDiscordEmoji parses Unicode, fallback, static/animated tags, shorthands, CDN URLs, and raw snowflakes", () => {
    assert.deepEqual(parseDiscordEmoji(""), {
        id: null,
        name: "🎶",
        animated: false,
        custom: false
    })
    assert.deepEqual(parseDiscordEmoji("🎧"), {
        id: null,
        name: "🎧",
        animated: false,
        custom: false
    })
    assert.deepEqual(parseDiscordEmoji("<:vibe:123456789012345678>"), {
        id: "123456789012345678",
        name: "vibe",
        animated: false,
        custom: true
    })
    assert.deepEqual(parseDiscordEmoji("<a:music:123456789012345678>"), {
        id: "123456789012345678",
        name: "music",
        animated: true,
        custom: true
    })
    assert.deepEqual(parseDiscordEmoji("jam:123456789012345678"), {
        id: "123456789012345678",
        name: "jam",
        animated: false,
        custom: true
    })
    assert.deepEqual(parseDiscordEmoji("https://cdn.discordapp.com/emojis/123456789012345678.gif?size=48"), {
        id: "123456789012345678",
        name: null,
        animated: true,
        custom: true
    })
    assert.deepEqual(parseDiscordEmoji("123456789012345678"), {
        id: "123456789012345678",
        name: null,
        animated: false,
        custom: true
    })
})

test("decodeHtmlEntities decodes named, decimal, and hex entities", () => {
    assert.equal(decodeHtmlEntities("Rock &amp; Roll &#39;n&#x27; &quot;Soul&quot;"), "Rock & Roll 'n' \"Soul\"")
})

test("parseLrcDocument normalizes fractional seconds, multi-timestamps, enhanced word tags, and sorting", () => {
    const raw = [
        "[ar:Artist]",
        "[ti:Title]",
        "[00:10.5]Half second",
        "[00:05.050]Fifty ms &amp; more",
        "[00:01.50][00:20.25]Chorus",
        "[00:25.00]<00:25.00>Hello <00:25.60>world",
        "[00:30.00]   "
    ].join("\n")

    const doc = parseLrcDocument(raw, { decodeEntities: true })
    assert.equal(doc.lines.length, 5)
    assert.deepEqual(doc.lines[0], { timeMs: 1500, text: "Chorus" })
    assert.deepEqual(doc.lines[1], { timeMs: 5050, text: "Fifty ms & more" })
    assert.deepEqual(doc.lines[2], { timeMs: 10500, text: "Half second" })
    assert.deepEqual(doc.lines[3], { timeMs: 20250, text: "Chorus" })
    assert.equal(doc.lines[4].text, "Hello world")
    assert.deepEqual(doc.lines[4].words, [
        { timeMs: 25000, text: "Hello" },
        { timeMs: 25600, text: "world" }
    ])
})

test("deriveWordTimings, chunkWordSteps, and resolveKaraokeState pace words cleanly", () => {
    const line = { timeMs: 10000, text: "One two three four five six" }
    const words = deriveWordTimings(line, 18000, 180000)
    assert.equal(words.length, 6)
    assert.equal(words[0].timeMs, 10000)
    assert.ok(words[5].timeMs < 18000)

    const acc = chunkWordSteps(line, 18000, 180000, "accumulate", 1500)
    assert.ok(acc.length >= 2)
    assert.equal(acc[acc.length - 1].text, line.text)
    for (let i = 1; i < acc.length; i++) {
        assert.ok(acc[i].timeMs - acc[i - 1].timeMs >= 1500)
    }

    const single = chunkWordSteps(line, 18000, 180000, "single", 1500)
    assert.equal(single.map((s) => s.text).join(" "), line.text)

    const zeroGap = chunkWordSteps(line, 18000, 180000, "single", 0)
    assert.equal(zeroGap.length, 6)
    assert.deepEqual(zeroGap.map((s) => s.text), ["One", "two", "three", "four", "five", "six"])

    const karaoke = resolveKaraokeState(line, 18000, 180000, words[2].timeMs + 5)
    assert.equal(karaoke.activeIndex, 2)
})
