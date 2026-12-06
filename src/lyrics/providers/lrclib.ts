import { parseLrcDocument } from "../../core/lrc.js"
import { LyricDocument, LyricProvider } from "../types.js"

interface LrcLibEntry {
    syncedLyrics?: string | null
}

const REQUEST_TIMEOUT_MS = 8000

export class LrcLibProvider implements LyricProvider {
    public readonly id = "lrclib" as const
    public readonly displayName = "LRCLIB"
    private readonly baseUrl = "https://lrclib.net/api"

    public async fetchLyrics(title: string, artist: string): Promise<LyricDocument> {
        const query = `track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`

        const direct = await fetch(`${this.baseUrl}/get?${query}`, {
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })

        if (direct.ok) {
            const payload = (await direct.json()) as LrcLibEntry
            if (payload?.syncedLyrics && payload.syncedLyrics.trim()) {
                const doc = parseLrcDocument(payload.syncedLyrics)
                if (doc.lines.length > 0) return doc
            }
        } else if (direct.status !== 404) {
            throw new Error(`LRCLIB error: ${direct.status}`)
        }

        const search = await fetch(`${this.baseUrl}/search?${query}`, {
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
        if (!search.ok) {
            throw new Error(`LRCLIB search error: ${search.status}`)
        }

        const candidates = (await search.json()) as LrcLibEntry[]
        if (Array.isArray(candidates)) {
            for (const candidate of candidates) {
                if (candidate?.syncedLyrics && candidate.syncedLyrics.trim()) {
                    const doc = parseLrcDocument(candidate.syncedLyrics)
                    if (doc.lines.length > 0) return doc
                }
            }
        }

        throw new Error("No synced lyrics found on LRCLIB")
    }
}
