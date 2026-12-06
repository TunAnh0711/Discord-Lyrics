import { ProvidersConfig } from "../config/store.js"
import { SafeLyricCache } from "./cache.js"
import { LyricDocument, LyricProvider } from "./types.js"

export interface ResolvedLyrics {
    doc: LyricDocument | null
    source: string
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
            return { doc: null, source: "Not fetched" }
        }

        if (!options?.forceRefresh) {
            const cached = this.cache.get(title, artist)
            if (cached && cached.lines.length > 0) {
                return {
                    doc: { lines: cached.lines },
                    source: `Cache (${cached.provider})`
                }
            }
        }

        const enabled = this.getEnabledProviders()
        for (const provider of this.providers) {
            if (!enabled[provider.id]) continue

            try {
                const doc = await provider.fetchLyrics(title, artist)
                if (doc && Array.isArray(doc.lines) && doc.lines.length > 0) {
                    this.cache.set(title, artist, doc, provider.displayName)
                    return {
                        doc,
                        source: provider.displayName
                    }
                }
            } catch (err) {
                this.onLog?.(`Provider ${provider.displayName} failed for "${title} - ${artist}": ${(err as Error)?.message || err}`)
            }
        }

        return { doc: null, source: "Not found" }
    }
}
