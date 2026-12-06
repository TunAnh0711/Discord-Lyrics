import { WordStyle } from "../config/store.js"
import { LyricDocument, LyricLine, LyricWord } from "../lyrics/types.js"

const LINE_TAG_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const WORD_TAG_REGEX = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g

const NAMED_ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " "
}

export function decodeHtmlEntities(text: string): string {
    if (!text || !text.includes("&")) return text

    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
        if (entity.startsWith("#x") || entity.startsWith("#X")) {
            const code = Number.parseInt(entity.slice(2), 16)
            return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
                ? String.fromCodePoint(code)
                : full
        }
        if (entity.startsWith("#")) {
            const code = Number.parseInt(entity.slice(1), 10)
            return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
                ? String.fromCodePoint(code)
                : full
        }
        return NAMED_ENTITIES[entity] ?? full
    })
}

function parseTagTimeMs(minStr: string, secStr: string, fracStr?: string): number | null {
    const minutes = Number(minStr)
    const seconds = Number(secStr)
    const millis = fracStr ? Number(fracStr.padEnd(3, "0").slice(0, 3)) : 0
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(millis)) {
        return null
    }
    return (minutes * 60 + seconds) * 1000 + millis
}

function extractInlineWords(
    body: string,
    fallbackTimeMs: number,
    decodeEntities: boolean
): LyricWord[] | undefined {
    WORD_TAG_REGEX.lastIndex = 0
    const markers: { start: number; end: number; timeMs: number }[] = []
    let match: RegExpExecArray | null

    while ((match = WORD_TAG_REGEX.exec(body)) !== null) {
        const timeMs = parseTagTimeMs(match[1], match[2], match[3])
        if (timeMs !== null) {
            markers.push({
                start: match.index,
                end: match.index + match[0].length,
                timeMs
            })
        }
    }

    if (markers.length === 0) return undefined

    const words: LyricWord[] = []
    const prefix = body.slice(0, markers[0].start).trim()
    if (prefix) {
        const cleanPrefix = decodeEntities ? decodeHtmlEntities(prefix).trim() : prefix
        if (cleanPrefix) {
            words.push({ timeMs: fallbackTimeMs, text: cleanPrefix })
        }
    }

    for (let i = 0; i < markers.length; i++) {
        const sliceStart = markers[i].end
        const sliceEnd = i + 1 < markers.length ? markers[i + 1].start : body.length
        const segment = body.slice(sliceStart, sliceEnd).trim()
        if (!segment) continue
        const clean = decodeEntities ? decodeHtmlEntities(segment).trim() : segment
        if (clean) {
            words.push({ timeMs: markers[i].timeMs, text: clean })
        }
    }

    if (words.length === 0) return undefined
    words.sort((a, b) => a.timeMs - b.timeMs)
    return words
}

export function parseLrcDocument(
    raw: string,
    opts?: { decodeEntities?: boolean }
): LyricDocument {
    const doc: LyricDocument = { lines: [] }
    if (!raw || typeof raw !== "string") return doc

    const decodeEntities = Boolean(opts?.decodeEntities)
    const rawLines = raw.split(/\r?\n/)

    for (const rawLine of rawLines) {
        if (!rawLine.trim()) continue

        const timestamps: number[] = []
        LINE_TAG_REGEX.lastIndex = 0
        let match: RegExpExecArray | null

        while ((match = LINE_TAG_REGEX.exec(rawLine)) !== null) {
            const ms = parseTagTimeMs(match[1], match[2], match[3])
            if (ms !== null) {
                timestamps.push(ms)
            }
        }

        if (timestamps.length === 0) continue

        const rawBody = rawLine.replace(LINE_TAG_REGEX, "").trim()
        if (!rawBody) continue

        const inlineWords = extractInlineWords(rawBody, timestamps[0], decodeEntities)

        let text = rawBody.replace(WORD_TAG_REGEX, " ").replace(/\s+/g, " ").trim()
        if (decodeEntities) {
            text = decodeHtmlEntities(text).replace(/\s+/g, " ").trim()
        }
        if (!text) continue

        for (const timeMs of timestamps) {
            const line: LyricLine = { timeMs, text }
            if (inlineWords) {
                const shift = timeMs - timestamps[0]
                line.words = shift === 0
                    ? inlineWords.map((w) => ({ ...w }))
                    : inlineWords.map((w) => ({ timeMs: Math.max(0, w.timeMs + shift), text: w.text }))
            }
            doc.lines.push(line)
        }
    }

    doc.lines.sort((a, b) => a.timeMs - b.timeMs)
    return doc
}

export function deriveWordTimings(
    line: LyricLine,
    nextLineMs: number | null,
    durationMs: number
): LyricWord[] {
    if (line.words && line.words.length > 0) {
        return line.words
    }

    const trimmed = line.text.trim()
    if (!trimmed) return []

    const tokens = trimmed.split(/\s+/)
    if (tokens.length <= 1) {
        return [{ timeMs: line.timeMs, text: trimmed }]
    }

    const rawSpan =
        nextLineMs !== null && nextLineMs > line.timeMs
            ? nextLineMs - line.timeMs
            : durationMs > line.timeMs
                ? durationMs - line.timeMs
                : 3500

    const span = Math.max(400, Math.min(rawSpan * 0.9, 8000))
    const weights = tokens.map((token) => Math.max(1, token.length))
    const totalWeight = weights.reduce((acc, w) => acc + w, 0)

    const words: LyricWord[] = []
    let elapsedWeight = 0

    for (let i = 0; i < tokens.length; i++) {
        const wordTime = Math.round(line.timeMs + (elapsedWeight / totalWeight) * span)
        words.push({ timeMs: wordTime, text: tokens[i] })
        elapsedWeight += weights[i]
    }

    return words
}

export function chunkWordSteps(
    line: LyricLine,
    nextLineMs: number | null,
    durationMs: number,
    style: WordStyle,
    minGapMs: number
): LyricWord[] {
    const words = deriveWordTimings(line, nextLineMs, durationMs)
    if (words.length <= 1) {
        const single = line.text.trim()
        return single ? [{ timeMs: line.timeMs, text: single }] : []
    }

    const safeMinGap = Math.max(800, Math.round(minGapMs))
    const chunks: { startTimeMs: number; words: string[] }[] = [
        { startTimeMs: words[0].timeMs, words: [words[0].text] }
    ]

    for (let i = 1; i < words.length; i++) {
        const current = chunks[chunks.length - 1]
        if (words[i].timeMs - current.startTimeMs >= safeMinGap) {
            chunks.push({ startTimeMs: words[i].timeMs, words: [words[i].text] })
        } else {
            current.words.push(words[i].text)
        }
    }

    const steps: LyricWord[] = []
    const accumulated: string[] = []

    for (const chunk of chunks) {
        if (style === "accumulate") {
            accumulated.push(...chunk.words)
            steps.push({ timeMs: chunk.startTimeMs, text: accumulated.join(" ") })
        } else {
            steps.push({ timeMs: chunk.startTimeMs, text: chunk.words.join(" ") })
        }
    }

    return steps
}

export function resolveKaraokeState(
    line: LyricLine,
    nextLineMs: number | null,
    durationMs: number,
    positionMs: number
): { words: LyricWord[]; activeIndex: number } {
    const words = deriveWordTimings(line, nextLineMs, durationMs)
    if (words.length === 0) {
        return { words: [], activeIndex: -1 }
    }

    let activeIndex = 0
    for (let i = 0; i < words.length; i++) {
        if (words[i].timeMs <= positionMs) {
            activeIndex = i
        } else {
            break
        }
    }

    return { words, activeIndex }
}
