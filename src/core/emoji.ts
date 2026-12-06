export interface DiscordEmojiSpec {
    id: string | null
    name: string | null
    animated: boolean
    custom: boolean
}

const TAG_PATTERN = /^<(a?):([a-zA-Z0-9_~]{1,64}):(\d{17,20})>$/
const COLON_SHORTHAND_PATTERN = /^(a?):([a-zA-Z0-9_~]{1,64}):(\d{17,20})$/
const PAIR_SHORTHAND_PATTERN = /^([a-zA-Z0-9_~]{1,64}):(\d{17,20})$/
const CDN_URL_PATTERN = /^https?:\/\/cdn\.discordapp\.com\/emojis\/(\d{17,20})\.(gif|png|webp|jpeg|jpg)(?:\?.*)?$/i
const SNOWFLAKE_PATTERN = /^\d{17,20}$/

export function parseDiscordEmoji(
    input: string | null | undefined,
    fallback: string = "🎶"
): DiscordEmojiSpec {
    const trimmed = typeof input === "string" ? input.trim() : ""
    if (!trimmed) {
        return { id: null, name: fallback, animated: false, custom: false }
    }

    let match = trimmed.match(TAG_PATTERN)
    if (match) {
        return {
            id: match[3],
            name: match[2],
            animated: match[1] === "a",
            custom: true
        }
    }

    match = trimmed.match(COLON_SHORTHAND_PATTERN)
    if (match) {
        return {
            id: match[3],
            name: match[2],
            animated: match[1] === "a",
            custom: true
        }
    }

    match = trimmed.match(PAIR_SHORTHAND_PATTERN)
    if (match) {
        return {
            id: match[2],
            name: match[1],
            animated: false,
            custom: true
        }
    }

    match = trimmed.match(CDN_URL_PATTERN)
    if (match) {
        return {
            id: match[1],
            name: null,
            animated: match[2].toLowerCase() === "gif",
            custom: true
        }
    }

    if (SNOWFLAKE_PATTERN.test(trimmed)) {
        return {
            id: trimmed,
            name: null,
            animated: false,
            custom: true
        }
    }

    return {
        id: null,
        name: trimmed.slice(0, 16),
        animated: false,
        custom: false
    }
}
