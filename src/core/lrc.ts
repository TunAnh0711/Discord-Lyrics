import { LyricDocument } from "../lyrics/types.js"

const LINE_TAG_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const WORD_TAG_REGEX = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g
const LRC_OFFSET_REGEX = /^\s*\[offset\s*:\s*([+-]?\d+)\s*\]\s*$/i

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

export function parseLrcDocument(
    raw: string,
    opts?: { decodeEntities?: boolean }
): LyricDocument {
    const doc: LyricDocument = { lines: [] }
    if (!raw || typeof raw !== "string") return doc

    const decodeEntities = Boolean(opts?.decodeEntities)
    const rawLines = raw.split(/\r?\n/)

    let lrcOffsetMs = 0
    for (const line of rawLines) {
        const offsetMatch = line.match(LRC_OFFSET_REGEX)
        if (offsetMatch) {
            const parsed = Number(offsetMatch[1])
            if (Number.isFinite(parsed)) {
                lrcOffsetMs = parsed
            }
        }
    }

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

        let text = rawBody.replace(WORD_TAG_REGEX, " ").replace(/\s+/g, " ").trim()
        if (decodeEntities) {
            text = decodeHtmlEntities(text).replace(/\s+/g, " ").trim()
        }
        if (!text) continue

        for (const timeMs of timestamps) {
            doc.lines.push({
                timeMs: Math.max(0, timeMs - lrcOffsetMs),
                text
            })
        }
    }

    doc.lines.sort((a, b) => a.timeMs - b.timeMs)
    return doc
}
