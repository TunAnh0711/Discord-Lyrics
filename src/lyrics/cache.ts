import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { resolve, sep } from "node:path"
import { CachedLyricDocument, LyricDocument } from "./types.js"

export interface CacheEntryMeta {
    fileName: string
    provider: string
    lineCount: number
    offsetMs: number
    sizeBytes: number
    updatedAtMs: number
}

function normalizeOffset(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0
}

export function sanitizeTrackFileName(title: string, artist: string): string {
    const base = `${title} - ${artist}`
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .replace(/\.\.+/g, "_")
        .replace(/[. ]+$/g, "")
        .slice(0, 180)
        .trim()

    return `${base || "unknown-track"}.json`
}

export function safeCacheFilePath(cacheDir: string, fileName: string): string | null {
    if (!fileName || typeof fileName !== "string") return null
    if (fileName.includes("/") || fileName.includes("\\") || fileName.includes("\0") || fileName.includes("..")) {
        return null
    }
    if (!fileName.endsWith(".json")) return null

    const resolvedDir = resolve(cacheDir)
    const resolvedTarget = resolve(resolvedDir, fileName)
    const prefix = resolvedDir.endsWith(sep) ? resolvedDir : resolvedDir + sep
    if (!resolvedTarget.startsWith(prefix)) {
        return null
    }

    return resolvedTarget
}

export class SafeLyricCache {
    public readonly cacheDir: string

    constructor(cacheDir: string = "./cache") {
        this.cacheDir = cacheDir
    }

    public get(title: string, artist: string): CachedLyricDocument | null {
        const fileName = sanitizeTrackFileName(title, artist)
        const target = safeCacheFilePath(this.cacheDir, fileName)
        if (!target || !existsSync(target)) return null

        try {
            const parsed = JSON.parse(readFileSync(target, "utf-8")) as CachedLyricDocument
            if (parsed && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
                return {
                    lines: parsed.lines,
                    provider: typeof parsed.provider === "string" ? parsed.provider : "Unknown",
                    offsetMs: normalizeOffset(parsed.offsetMs)
                }
            }
        } catch {
            // Ignore corrupted cache entry
        }

        return null
    }

    public set(
        title: string,
        artist: string,
        doc: LyricDocument,
        provider: string,
        offsetMs?: number
    ): void {
        if (!doc || !Array.isArray(doc.lines) || doc.lines.length === 0) return

        const fileName = sanitizeTrackFileName(title, artist)
        const target = safeCacheFilePath(this.cacheDir, fileName)
        if (!target) return

        if (!existsSync(this.cacheDir)) {
            mkdirSync(this.cacheDir, { recursive: true })
        }

        const existingOffset = offsetMs !== undefined
            ? normalizeOffset(offsetMs)
            : (this.get(title, artist)?.offsetMs ?? 0)

        const payload: CachedLyricDocument = {
            lines: doc.lines,
            provider,
            offsetMs: existingOffset
        }
        writeFileSync(target, JSON.stringify(payload), "utf-8")
    }

    public setOffset(title: string, artist: string, offsetMs: number): boolean {
        if (!title || !artist || !Number.isFinite(offsetMs)) return false

        const existing = this.get(title, artist)
        if (!existing) return false

        const fileName = sanitizeTrackFileName(title, artist)
        const target = safeCacheFilePath(this.cacheDir, fileName)
        if (!target) return false

        const payload: CachedLyricDocument = {
            lines: existing.lines,
            provider: existing.provider,
            offsetMs: Math.round(offsetMs)
        }
        writeFileSync(target, JSON.stringify(payload), "utf-8")
        return true
    }

    public list(): CacheEntryMeta[] {
        if (!existsSync(this.cacheDir)) return []

        const entries: CacheEntryMeta[] = []
        for (const item of readdirSync(this.cacheDir, { withFileTypes: true })) {
            if (!item.isFile() || !item.name.endsWith(".json")) continue
            const target = safeCacheFilePath(this.cacheDir, item.name)
            if (!target) continue

            try {
                const stats = statSync(target)
                const parsed = JSON.parse(readFileSync(target, "utf-8")) as Partial<CachedLyricDocument>
                entries.push({
                    fileName: item.name,
                    provider: typeof parsed.provider === "string" ? parsed.provider : "Unknown",
                    lineCount: Array.isArray(parsed.lines) ? parsed.lines.length : 0,
                    offsetMs: normalizeOffset(parsed.offsetMs),
                    sizeBytes: stats.size,
                    updatedAtMs: stats.mtimeMs
                })
            } catch {
                // Skip unreadable file
            }
        }

        entries.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.fileName.localeCompare(b.fileName))
        return entries
    }

    public deleteFile(fileName: string): boolean {
        const target = safeCacheFilePath(this.cacheDir, fileName)
        if (!target || !existsSync(target)) return false

        try {
            unlinkSync(target)
            return true
        } catch {
            return false
        }
    }

    public clear(): number {
        if (!existsSync(this.cacheDir)) return 0

        let count = 0
        for (const item of readdirSync(this.cacheDir, { withFileTypes: true })) {
            if (!item.isFile() || !item.name.endsWith(".json")) continue
            if (this.deleteFile(item.name)) {
                count++
            }
        }
        return count
    }
}
