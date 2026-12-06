export type ProviderId = "lrclib" | "netease" | "qqmusic"

export interface LyricLine {
    timeMs: number
    text: string
}

export interface LyricDocument {
    lines: LyricLine[]
}

export interface CachedLyricDocument extends LyricDocument {
    provider: string
    offsetMs?: number
}

export interface LyricProvider {
    readonly id: ProviderId
    readonly displayName: string
    fetchLyrics(title: string, artist: string): Promise<LyricDocument>
}
