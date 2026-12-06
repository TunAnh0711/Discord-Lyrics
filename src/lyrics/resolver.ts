import { ProvidersConfig } from "../config/store.js"
import { SafeLyricCache } from "./cache.js"
import { LyricDocument, LyricProvider } from "./types.js"

export interface ResolvedLyrics {
    doc: LyricDocument | null
    source: string
    trackOffsetMs: number
}

export class LyricResolver {
    private readonly cache: SafeLyricCache
    private readonly providers: LyricProvider[]
    private readonly getEnabledProviders: () => ProvidersConfig
    private readonly onLog?: (message: string) => void

    constructor(
        cache: SafeLyricCache,
        providers: LyricProvider[],
        getEnabledProviders: () => ProvidersConfig,
        onLog?: (message: string) => void
    ) {
        this.cache = cache
        this.providers = providers
        this.getEnabledProviders = getEnabledProviders
        this.onLog = onLog
    }

    public async resolve(
        title: string,
        artist: string,
        options?: { forceRefresh?: boolean }
    ): Promise<ResolvedLyrics> {
        if (!title || !artist) {
            return { doc: null, source: "Not fetched", trackOffsetMs: 0 }
        }

        const existing = this.cache.get(title, artist)

        if (!options?.forceRefresh && existing && existing.lines.length > 0) {
            return {
                doc: { lines: existing.lines },
                source: `Cache (${existing.provider})`,
                trackOffsetMs: existing.offsetMs ?? 0
            }
        }

        const preservedOffset = existing?.offsetMs ?? 0
        const enabled = this.getEnabledProviders()

        for (const provider of this.providers) {
            if (!enabled[provider.id]) continue

            try {
                const doc = await provider.fetchLyrics(title, artist)
                if (doc && Array.isArray(doc.lines) && doc.lines.length > 0) {
                    this.cache.set(title, artist, doc, provider.displayName, preservedOffset)
                    return {
                        doc,
                        source: provider.displayName,
                        trackOffsetMs: preservedOffset
                    }
                }
            } catch (err) {
                this.onLog?.(`Provider ${provider.displayName} failed for "${title} - ${artist}": ${(err as Error)?.message || err}`)
            }
        }

        return { doc: null, source: "Not found", trackOffsetMs: preservedOffset }
    }
}
