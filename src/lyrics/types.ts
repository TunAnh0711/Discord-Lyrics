export type ProviderId = "lrclib" | "netease" | "qqmusic"

export interface LyricWord {
    timeMs: number
    text: string
}

export interface LyricLine {
    timeMs: number
    text: string
    words?: LyricWord[]
}

export interface LyricDocument {
    lines: LyricLine[]
}

export interface CachedLyricDocument extends LyricDocument {
    provider: string
}

export interface LyricProvider {
    readonly id: ProviderId
    readonly displayName: string
    fetchLyrics(title: string, artist: string): Promise<LyricDocument>
}
