import test from "node:test"
import assert from "node:assert/strict"

import { parseDiscordEmoji } from "../dist/core/emoji.js"
import { decodeHtmlEntities, parseLrcDocument } from "../dist/core/lrc.js"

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

test("parseLrcDocument normalizes fractional seconds, multi-timestamps, strips inline tags, and sorts", () => {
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
    assert.deepEqual(doc.lines[4], { timeMs: 25000, text: "Hello world" })
})

test("parseLrcDocument applies [offset:+500] and [offset:-300] header tags", () => {
    const earlier = parseLrcDocument("[offset:+500]\n[00:00.30]Intro\n[00:05.00]Verse")
    assert.deepEqual(earlier.lines, [
        { timeMs: 0, text: "Intro" },
        { timeMs: 4500, text: "Verse" }
    ])

    const later = parseLrcDocument("[offset:-300]\n[00:02.00]Verse")
    assert.deepEqual(later.lines, [
        { timeMs: 2300, text: "Verse" }
    ])
})
