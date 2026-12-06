import { ConfigStore } from "../config/store.js"
import { SpotifyClient } from "../clients/spotify.js"
import { DiscordStatusClient } from "../clients/discord.js"
import { DiscordRateLimiter } from "./rateLimiter.js"
import { LyricResolver } from "../lyrics/resolver.js"
import { LyricDocument, LyricLine, LyricWord } from "../lyrics/types.js"
import { chunkWordSteps, resolveKaraokeState } from "./lrc.js"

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
    activeWords: LyricWord[]
    activeWordIndex: number
    notice: string
    authorized: boolean
    cooldownSec: number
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
    private readonly now: () => number

    private polling: boolean = false
    private spotifyBlockedUntil: number = 0
    private doc: LyricDocument | null = null
    private sentLineTimes: Set<number> = new Set()
    private sentStepKeys: Set<string> = new Set()
    private lastSentStepKey: string = ""
    private latencySamples: number[] = []

    public state: EngineStateSnapshot

    constructor(deps: {
        configStore: ConfigStore
        spotify: SpotifyClient
        discord: DiscordStatusClient
        rateLimiter: DiscordRateLimiter
        resolver: LyricResolver
        now?: () => number
    }) {
        this.configStore = deps.configStore
        this.spotify = deps.spotify
        this.discord = deps.discord
        this.rateLimiter = deps.rateLimiter
        this.resolver = deps.resolver
        this.now = deps.now ?? (() => Date.now())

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
            activeWords: [],
            activeWordIndex: -1,
            notice: "",
            authorized: this.spotify.isAuthorized(),
            cooldownSec: 0
        }
    }

    public getSnapshot(): EngineStateSnapshot {
        return {
            ...this.state,
            authorized: this.spotify.isAuthorized(),
            cooldownSec: this.rateLimiter.remainingCooldownSec(),
            activeWords: this.state.activeWords.map((w) => ({ ...w }))
        }
    }

    private recordLatencySample(rttMs: number, maxSamples: number): void {
        if (!Number.isFinite(rttMs) || rttMs < 0) return
        const limit = Math.max(1, Math.floor(maxSamples))
        this.latencySamples.unshift(rttMs)
        if (this.latencySamples.length > limit) {
            this.latencySamples.length = limit
        }
    }

    private computeEffectiveOffsetMs(): number {
        const { timing } = this.configStore.snapshot()
        if (!timing.autoOffset) return timing.offsetMs
        if (this.latencySamples.length === 0) return timing.offsetMs

        const sum = this.latencySamples.reduce((acc, v) => acc + v, 0)
        return Math.round(sum / this.latencySamples.length) + 100
    }

    private resetTrackState(): void {
        this.sentLineTimes.clear()
        this.sentStepKeys.clear()
        this.lastSentStepKey = ""
        this.state.currentLine = null
        this.state.nextLine = null
        this.state.activeText = ""
        this.state.activeWords = []
        this.state.activeWordIndex = -1
    }

    public handleSeek(progressMs: number): void {
        const threshold = progressMs - 500
        for (const timeMs of Array.from(this.sentLineTimes)) {
            if (timeMs >= threshold) {
                this.sentLineTimes.delete(timeMs)
            }
        }
        this.sentStepKeys.clear()
        this.lastSentStepKey = ""
        this.state.currentLine = null
        this.state.nextLine = null
        this.state.activeText = ""
        this.state.activeWords = []
        this.state.activeWordIndex = -1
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

                const resolved = await this.resolver.resolve(this.state.trackTitle, this.state.trackArtist)
                this.doc = resolved.doc
                this.state.hasLyrics = Boolean(resolved.doc && resolved.doc.lines.length > 0)
                this.state.lyricsSource = resolved.source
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
        const offsetMs = this.computeEffectiveOffsetMs()
        const effectivePos = this.state.progressMs + offsetMs

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            const nextLine = lines[i + 1] ?? null

            if (line.timeMs < effectivePos) {
                if (!line.text) continue
                if (nextLine && nextLine.timeMs < effectivePos) continue

                this.state.nextLine = nextLine
                this.state.currentLine = line

                if (!config.display.wordByWord.enabled) {
                    this.state.activeText = line.text
                    this.state.activeWords = []
                    this.state.activeWordIndex = -1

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

                const nextMs = nextLine ? nextLine.timeMs : null
                const karaoke = resolveKaraokeState(line, nextMs, this.state.durationMs, effectivePos)
                this.state.activeWords = karaoke.words
                this.state.activeWordIndex = karaoke.activeIndex

                const wordMinGap = config.display.wordByWord.intervalMs
                const steps = chunkWordSteps(
                    line,
                    nextMs,
                    this.state.durationMs,
                    config.display.wordByWord.style,
                    wordMinGap
                )
                if (steps.length === 0) break

                let activeStep = steps[0]
                for (let s = 0; s < steps.length; s++) {
                    if (steps[s].timeMs <= effectivePos) {
                        activeStep = steps[s]
                    } else {
                        break
                    }
                }

                this.state.activeText = activeStep.text
                const stepKey = `${line.timeMs}:${activeStep.timeMs}:${activeStep.text}`

                if (
                    config.auth.discordToken &&
                    stepKey !== this.lastSentStepKey &&
                    !this.sentStepKeys.has(stepKey) &&
                    this.rateLimiter.canSend(wordMinGap, { enforceMinuteCap: wordMinGap >= 2000 })
                ) {
                    this.lastSentStepKey = stepKey
                    this.sentStepKeys.add(stepKey)
                    const statusText = this.formatStatusText(activeStep.text, line.timeMs)
                    void this.sendDiscordUpdate(statusText, config.auth.discordToken, config.display.emoji, config.timing.autoOffsetSamples)
                }
                break
            }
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
