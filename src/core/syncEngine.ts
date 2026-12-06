import { ConfigStore } from "../config/store.js"
import { SpotifyClient } from "../clients/spotify.js"
import { DiscordStatusClient } from "../clients/discord.js"
import { DiscordRateLimiter } from "./rateLimiter.js"
import { SafeLyricCache } from "../lyrics/cache.js"
import { LyricResolver } from "../lyrics/resolver.js"
import { LyricDocument, LyricLine } from "../lyrics/types.js"

export interface EngineStateSnapshot {
    trackTitle: string
    trackArtist: string
    trackId: string
    progressMs: number
    durationMs: number
    isPlaying: boolean
    paused: boolean
    hasLyrics: boolean
    lyricsSource: string
    currentLine: LyricLine | null
    nextLine: LyricLine | null
    activeText: string
    notice: string
    authorized: boolean
    cooldownSec: number
    autoDelayMs: number
    globalOffsetMs: number
    trackOffsetMs: number
    effectiveOffsetMs: number
}

export function formatClockSeconds(seconds: number): string {
    const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
    const mins = Math.floor(safe / 60)
    const secs = safe % 60
    return `${mins}:${String(secs).padStart(2, "0")}`
}

export class LyricsSyncEngine {
    private readonly configStore: ConfigStore
    private readonly spotify: SpotifyClient
    private readonly discord: DiscordStatusClient
    private readonly rateLimiter: DiscordRateLimiter
    private readonly resolver: LyricResolver
    private readonly cache: SafeLyricCache
    private readonly now: () => number

    private polling: boolean = false
    private spotifyBlockedUntil: number = 0
    private doc: LyricDocument | null = null
    private sentLineTimes: Set<number> = new Set()
    private latencySamples: number[] = []
    private trackOffsetOverrides: Map<string, number> = new Map()

    public state: EngineStateSnapshot

    constructor(deps: {
        configStore: ConfigStore
        spotify: SpotifyClient
        discord: DiscordStatusClient
        rateLimiter: DiscordRateLimiter
        resolver: LyricResolver
        cache: SafeLyricCache
        now?: () => number
    }) {
        this.configStore = deps.configStore
        this.spotify = deps.spotify
        this.discord = deps.discord
        this.rateLimiter = deps.rateLimiter
        this.resolver = deps.resolver
        this.cache = deps.cache
        this.now = deps.now ?? (() => Date.now())

        const timing = this.computeTimingBreakdown(0)
        this.state = {
            trackTitle: "",
            trackArtist: "",
            trackId: "",
            progressMs: 0,
            durationMs: 0,
            isPlaying: false,
            paused: false,
            hasLyrics: false,
            lyricsSource: "Not fetched",
            currentLine: null,
            nextLine: null,
            activeText: "",
            notice: "",
            authorized: this.spotify.isAuthorized(),
            cooldownSec: 0,
            autoDelayMs: timing.autoDelayMs,
            globalOffsetMs: timing.globalOffsetMs,
            trackOffsetMs: 0,
            effectiveOffsetMs: timing.effectiveOffsetMs
        }
    }

    private computeTimingBreakdown(trackOffsetMs: number = this.state?.trackOffsetMs ?? 0): {
        autoDelayMs: number
        globalOffsetMs: number
        trackOffsetMs: number
        effectiveOffsetMs: number
    } {
        const { timing } = this.configStore.snapshot()
        let autoDelayMs = 0
        if (timing.autoOffset) {
            if (this.latencySamples.length === 0) {
                autoDelayMs = 350
            } else {
                const sum = this.latencySamples.reduce((acc, v) => acc + v, 0)
                autoDelayMs = Math.round(sum / this.latencySamples.length) + 100
            }
        }
        const globalOffsetMs = timing.offsetMs
        const roundedTrackOffset = Math.round(trackOffsetMs)
        return {
            autoDelayMs,
            globalOffsetMs,
            trackOffsetMs: roundedTrackOffset,
            effectiveOffsetMs: autoDelayMs + globalOffsetMs + roundedTrackOffset
        }
    }

    private syncTimingFields(): void {
        const timing = this.computeTimingBreakdown()
        this.state.autoDelayMs = timing.autoDelayMs
        this.state.globalOffsetMs = timing.globalOffsetMs
        this.state.trackOffsetMs = timing.trackOffsetMs
        this.state.effectiveOffsetMs = timing.effectiveOffsetMs
    }

    public getSnapshot(): EngineStateSnapshot {
        this.syncTimingFields()
        return {
            ...this.state,
            authorized: this.spotify.isAuthorized(),
            cooldownSec: this.rateLimiter.remainingCooldownSec()
        }
    }

    private recordLatencySample(rttMs: number, maxSamples: number): void {
        if (!Number.isFinite(rttMs) || rttMs < 0) return
        const limit = Math.max(1, Math.floor(maxSamples))
        this.latencySamples.unshift(rttMs)
        if (this.latencySamples.length > limit) {
            this.latencySamples.length = limit
        }
        this.syncTimingFields()
    }

    private resetTrackState(): void {
        this.sentLineTimes.clear()
        this.state.currentLine = null
        this.state.nextLine = null
        this.state.activeText = ""
    }

    public resyncCurrentPosition(): void {
        this.sentLineTimes.clear()
        this.syncTimingFields()
        this.tick(0)
    }

    public setTrackOffset(offsetMs: number): number {
        const rounded = Math.round(offsetMs)
        this.state.trackOffsetMs = rounded
        if (this.state.trackTitle && this.state.trackArtist) {
            const key = `${this.state.trackTitle}\0${this.state.trackArtist}`
            this.trackOffsetOverrides.set(key, rounded)
            this.cache.setOffset(this.state.trackTitle, this.state.trackArtist, rounded)
        }
        this.resyncCurrentPosition()
        return rounded
    }

    public adjustTrackOffset(deltaMs: number): number {
        return this.setTrackOffset(this.state.trackOffsetMs + deltaMs)
    }

    public snapNextLineNow(): { ok: boolean; trackOffsetMs: number; message?: string } {
        const upcoming = this.state.nextLine
        if (!upcoming) {
            return {
                ok: false,
                trackOffsetMs: this.state.trackOffsetMs,
                message: "No upcoming lyric line available"
            }
        }

        const { autoDelayMs, globalOffsetMs } = this.computeTimingBreakdown()
        const newOffset = Math.round(upcoming.timeMs - this.state.progressMs - autoDelayMs - globalOffsetMs + 50)
        this.setTrackOffset(newOffset)
        return {
            ok: true,
            trackOffsetMs: newOffset
        }
    }

    public handleSeek(progressMs: number): void {
        const effectiveOffset = this.computeTimingBreakdown().effectiveOffsetMs
        const threshold = progressMs + effectiveOffset - 500
        for (const timeMs of Array.from(this.sentLineTimes)) {
            if (timeMs >= threshold) {
                this.sentLineTimes.delete(timeMs)
            }
        }
        this.state.currentLine = null
        this.state.nextLine = null
        this.state.activeText = ""
    }

    public formatStatusText(lineText: string, lineTimeMs: number): string {
        const config = this.configStore.snapshot()
        const display = config.display

        if (!display.templateEnabled) {
            const ts = display.showTimestamp
                ? `[${formatClockSeconds(Math.round(lineTimeMs / 1000))}] `
                : ""
            const prefix = display.showPrefix ? "Song lyrics - " : ""
            return `${ts}${prefix}${lineText.replaceAll("♪", "🎶")}`.slice(0, 128)
        }

        const cleanTitle = this.state.trackTitle.replace(/( ?- ?.+)|(\(.+\))/gi, "").trim()
        const cleanLyrics = lineText.replace(/['",.]/gi, "")
        const nextText = this.state.nextLine ? this.state.nextLine.text : ""

        return display.template
            .replaceAll("{lyrics}", lineText)
            .replaceAll("{lyrics_upper}", lineText.toUpperCase())
            .replaceAll("{lyrics_lower}", lineText.toLowerCase())
            .replaceAll("{lyrics_clean}", cleanLyrics)
            .replaceAll("{timestamp}", formatClockSeconds(Math.round(lineTimeMs / 1000)))
            .replaceAll("{duration}", formatClockSeconds(Math.round(this.state.durationMs / 1000)))
            .replaceAll("{next_lyrics}", nextText)
            .replaceAll("{title}", this.state.trackTitle)
            .replaceAll("{title_clean}", cleanTitle)
            .replaceAll("{artist}", this.state.trackArtist)
            .replaceAll("♪", "🎶")
            .slice(0, 128)
    }

    public async pollSpotify(): Promise<void> {
        if (this.polling) return
        if (this.now() < this.spotifyBlockedUntil) return

        this.polling = true
        try {
            const result = await this.spotify.getCurrentPlayback()
            const config = this.configStore.snapshot()
            this.state.authorized = this.spotify.isAuthorized()

            if (result.kind === "unconfigured" || result.kind === "unauthorized" || result.kind === "error") {
                this.state.isPlaying = false
                this.state.notice = result.notice
                return
            }

            if (result.kind === "rate_limited") {
                this.spotifyBlockedUntil = this.now() + Math.ceil(result.retryAfterSec * 1000) + 500
                this.state.notice = result.notice
                return
            }

            if (this.state.notice.startsWith("Spotify")) {
                this.state.notice = ""
            }

            if (result.kind === "idle") {
                this.state.isPlaying = false
                if (config.display.clearOnPause) {
                    await this.discord.clearStatus(config.auth.discordToken)
                }
                return
            }

            const wasPlaying = this.state.isPlaying
            const isSameTrack = this.state.trackId === result.trackId

            if (isSameTrack && result.progressMs + 2500 < this.state.progressMs) {
                this.handleSeek(result.progressMs)
            }

            this.state.progressMs = result.progressMs
            this.state.isPlaying = result.isPlaying

            if (wasPlaying && !result.isPlaying && config.display.clearOnPause) {
                await this.discord.clearStatus(config.auth.discordToken)
            }

            if (!isSameTrack) {
                this.resetTrackState()
                this.doc = null
                this.state.hasLyrics = false
                this.state.trackId = result.trackId
                this.state.trackTitle = result.title.replace(/\s*\([^)]*\)\s*$/, "").trim() || result.title
                this.state.trackArtist = result.artist
                this.state.durationMs = result.durationMs
                this.state.trackOffsetMs = 0

                const resolved = await this.resolver.resolve(this.state.trackTitle, this.state.trackArtist)
                this.doc = resolved.doc
                this.state.hasLyrics = Boolean(resolved.doc && resolved.doc.lines.length > 0)
                this.state.lyricsSource = resolved.source

                const key = `${this.state.trackTitle}\0${this.state.trackArtist}`
                this.state.trackOffsetMs = this.trackOffsetOverrides.get(key) ?? resolved.trackOffsetMs
                this.syncTimingFields()
            }
        } finally {
            this.polling = false
        }
    }

    public async refetchLyrics(): Promise<boolean> {
        if (!this.state.trackTitle || !this.state.trackArtist) return false

        this.resetTrackState()
        const resolved = await this.resolver.resolve(this.state.trackTitle, this.state.trackArtist, {
            forceRefresh: true
        })
        this.doc = resolved.doc
        this.state.hasLyrics = Boolean(resolved.doc && resolved.doc.lines.length > 0)
        this.state.lyricsSource = resolved.source
        const key = `${this.state.trackTitle}\0${this.state.trackArtist}`
        this.state.trackOffsetMs = this.trackOffsetOverrides.get(key) ?? resolved.trackOffsetMs
        this.syncTimingFields()
        return this.state.hasLyrics
    }

    public async setPaused(paused: boolean): Promise<boolean> {
        this.state.paused = paused
        const config = this.configStore.snapshot()
        if (paused && config.display.clearOnPause) {
            await this.discord.clearStatus(config.auth.discordToken)
        }
        return this.state.paused
    }

    public tick(deltaMs: number): void {
        if (this.state.isPlaying && this.state.trackId && deltaMs > 0) {
            this.state.progressMs += deltaMs
        }

        if (!this.rateLimiter.isCoolingDown() && this.state.notice.startsWith("Discord rate limited")) {
            this.state.notice = ""
        }
        this.state.cooldownSec = this.rateLimiter.remainingCooldownSec()
        this.syncTimingFields()

        const config = this.configStore.snapshot()
        const ended = this.state.durationMs > 0 && this.state.progressMs >= this.state.durationMs
        if (ended) {
            this.resetTrackState()
            return
        }

        if (this.state.paused || !this.state.hasLyrics || !this.state.isPlaying || !this.doc) {
            return
        }

        const lines = this.doc.lines
        const effectivePos = this.state.progressMs + this.state.effectiveOffsetMs

        let matched = false
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            const nextLine = lines[i + 1] ?? null

            if (line.timeMs < effectivePos) {
                if (!line.text) continue
                if (nextLine && nextLine.timeMs < effectivePos) continue

                matched = true
                this.state.nextLine = nextLine
                this.state.currentLine = line
                this.state.activeText = line.text

                const gap = config.timing.minUpdateIntervalMs
                if (
                    config.auth.discordToken &&
                    !this.sentLineTimes.has(line.timeMs) &&
                    this.rateLimiter.canSend(gap, { enforceMinuteCap: gap >= 2000 })
                ) {
                    this.sentLineTimes.add(line.timeMs)
                    const statusText = this.formatStatusText(line.text, line.timeMs)
                    void this.sendDiscordUpdate(statusText, config.auth.discordToken, config.display.emoji, config.timing.autoOffsetSamples)
                }
                break
            }
        }

        if (!matched) {
            this.state.currentLine = null
            this.state.activeText = ""
            this.state.nextLine = lines.find((l) => Boolean(l.text) && l.timeMs >= effectivePos) ?? null
        }
    }

    private async sendDiscordUpdate(
        statusText: string,
        token: string,
        emojiInput: string,
        maxSamples: number
    ): Promise<void> {
        const result = await this.discord.updateStatus(token, statusText, emojiInput)
        if (!result.sent) return

        if (result.ok) {
            this.recordLatencySample(result.rttMs, maxSamples)
            if (this.state.notice.startsWith("Discord")) {
                this.state.notice = ""
            }
        } else if (result.notice) {
            this.state.notice = result.notice
        }
        this.state.cooldownSec = this.rateLimiter.remainingCooldownSec()
    }

    public async shutdown(): Promise<void> {
        const config = this.configStore.snapshot()
        if (config.display.clearOnPause && config.auth.discordToken) {
            await this.discord.clearStatus(config.auth.discordToken)
        }
    }
}
