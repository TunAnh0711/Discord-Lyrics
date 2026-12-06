import { parseLrcDocument } from "../../core/lrc.js"
import { LyricDocument, LyricProvider } from "../types.js"

interface NetEaseSearchResponse {
    result?: {
        songCount?: number
        songs?: { id: number }[]
    }
}

interface NetEaseLyricResponse {
    lrc?: {
        lyric?: string
    }
}

const REQUEST_TIMEOUT_MS = 8000

export class NetEaseProvider implements LyricProvider {
    public readonly id = "netease" as const
    public readonly displayName = "NetEase Music"

    private postJson(url: string): Promise<Response> {
        return fetch(url, {
            method: "POST",
            headers: {
                "Referer": "https://music.163.com",
                "Cookie": "appver=2.0.2",
                "X-Real-IP": "202.96.0.0"
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
    }

    public async fetchLyrics(title: string, artist: string): Promise<LyricDocument> {
        const searchUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(`${title}-${artist}`)}&type=1&offset=0&sub=false&limit=5`
        const searchRes = await this.postJson(searchUrl)
        if (!searchRes.ok) {
            throw new Error(`NetEase search error: ${searchRes.status}`)
        }

        const searchJson = (await searchRes.json()) as NetEaseSearchResponse
        const songs = searchJson?.result?.songs
        if (!searchJson?.result?.songCount || !Array.isArray(songs) || songs.length === 0) {
            throw new Error("Track not found on NetEase Music")
        }

        const lyricUrl = `https://music.163.com/api/song/lyric?tv=-1&kv=-1&lv=-1&os=pc&id=${songs[0].id}`
        const lyricRes = await this.postJson(lyricUrl)
        if (!lyricRes.ok) {
            throw new Error(`NetEase lyrics error: ${lyricRes.status}`)
        }

        const lyricJson = (await lyricRes.json()) as NetEaseLyricResponse
        const rawLrc = lyricJson?.lrc?.lyric
        if (!rawLrc) {
            throw new Error("Lyrics not found on NetEase Music")
        }

        const doc = parseLrcDocument(rawLrc)
        if (doc.lines.length === 0) {
            throw new Error("No synced lines returned by NetEase Music")
        }
        return doc
    }
}
