import { parseLrcDocument } from "../../core/lrc.js"
import { LyricDocument, LyricProvider } from "../types.js"

interface QQSearchResponse {
    count?: number
    data?: {
        song?: {
            itemlist?: { mid: string }[]
        }
    }
}

interface QQLyricResponse {
    lyric?: string
}

const REQUEST_TIMEOUT_MS = 8000

export class QQMusicProvider implements LyricProvider {
    public readonly id = "qqmusic" as const
    public readonly displayName = "QQMusic"

    private getJson(url: string): Promise<Response> {
        return fetch(url, {
            headers: {
                "Referer": "https://y.qq.com/portal/player.html"
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
    }

    public async fetchLyrics(title: string, artist: string): Promise<LyricDocument> {
        const searchUrl = `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?inCharset=utf-8&outCharset=utf-8&key=${encodeURIComponent(`${title}-${artist}`)}`
        const searchRes = await this.getJson(searchUrl)
        if (!searchRes.ok) {
            throw new Error(`QQMusic search error: ${searchRes.status}`)
        }

        const searchJson = (await searchRes.json()) as QQSearchResponse
        const list = searchJson?.data?.song?.itemlist
        if (!searchJson?.count || searchJson.count <= 0 || !Array.isArray(list) || list.length === 0) {
            throw new Error("Track not found on QQMusic")
        }

        const songMid = list[0].mid
        const lyricUrl = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?g_tk=5381&format=json&inCharset=utf-8&outCharset=utf-8&songmid=${encodeURIComponent(songMid)}`
        const lyricRes = await this.getJson(lyricUrl)
        if (!lyricRes.ok) {
            throw new Error(`QQMusic lyrics error: ${lyricRes.status}`)
        }

        const lyricJson = (await lyricRes.json()) as QQLyricResponse
        if (!lyricJson?.lyric) {
            throw new Error("Lyrics not found on QQMusic")
        }

        const decodedLrc = Buffer.from(lyricJson.lyric, "base64").toString("utf-8")
        const doc = parseLrcDocument(decodedLrc, { decodeEntities: true })
        if (doc.lines.length === 0) {
            throw new Error("No synced lines returned by QQMusic")
        }
        return doc
    }
}
