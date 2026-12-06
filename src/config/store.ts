import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export type WordStyle = "accumulate" | "single"

export interface AuthConfig {
    discordToken: string
    spotifyClientId: string
    spotifyClientSecret: string
    redirectUri: string
    refreshToken: string
}

export interface WordByWordConfig {
    enabled: boolean
    style: WordStyle
    intervalMs: number
}

export interface DisplayConfig {
    showTimestamp: boolean
    showPrefix: boolean
    clearOnPause: boolean
    emoji: string
    templateEnabled: boolean
    template: string
    wordByWord: WordByWordConfig
}

export interface TimingConfig {
    offsetMs: number
    autoOffset: boolean
    autoOffsetSamples: number
    minUpdateIntervalMs: number
}

export interface ProvidersConfig {
    lrclib: boolean
    netease: boolean
    qqmusic: boolean
}

export interface AppConfig {
    auth: AuthConfig
    display: DisplayConfig
    timing: TimingConfig
    providers: ProvidersConfig
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false
    }
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined
    const v = obj[key]
    return typeof v === "string" ? v : undefined
}

function readBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined
    const v = obj[key]
    return typeof v === "boolean" ? v : undefined
}

function readFiniteNumber(obj: Record<string, unknown>, key: string): number | undefined {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined
    const v = obj[key]
    if (typeof v === "number" && Number.isFinite(v)) return v
    if (typeof v === "string" && v.trim() !== "") {
        const parsed = Number(v)
        if (Number.isFinite(parsed)) return parsed
    }
    return undefined
}

function clampInt(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, Math.round(value)))
}

export class ConfigStore {
    public readonly filePath: string
    private current: AppConfig

    constructor(filePath: string = "./config.json") {
        this.filePath = filePath
        this.current = ConfigStore.defaults()
    }

    public static defaults(): AppConfig {
        return {
            auth: {
                discordToken: "",
                spotifyClientId: "",
                spotifyClientSecret: "",
                redirectUri: "http://127.0.0.1:8686/callback",
                refreshToken: ""
            },
            display: {
                showTimestamp: true,
                showPrefix: true,
                clearOnPause: true,
                emoji: "🎶",
                templateEnabled: false,
                template: "[{timestamp}] {lyrics}",
                wordByWord: {
                    enabled: false,
                    style: "accumulate",
                    intervalMs: 3500
                }
            },
            timing: {
                offsetMs: 500,
                autoOffset: true,
                autoOffsetSamples: 3,
                minUpdateIntervalMs: 3500
            },
            providers: {
                lrclib: true,
                netease: true,
                qqmusic: true
            }
        }
    }

    public reset(): void {
        this.current = ConfigStore.defaults()
    }

    public snapshot(): AppConfig {
        return {
            auth: { ...this.current.auth },
            display: {
                ...this.current.display,
                wordByWord: { ...this.current.display.wordByWord }
            },
            timing: { ...this.current.timing },
            providers: { ...this.current.providers }
        }
    }

    public load(): AppConfig {
        this.reset()
        if (!existsSync(this.filePath)) {
            return this.snapshot()
        }

        try {
            const raw = JSON.parse(readFileSync(this.filePath, "utf-8")) as unknown
            this.patch(raw)
        } catch {
            // Fall back to safe defaults if config file is malformed
        }

        return this.snapshot()
    }

    public patch(input: unknown): boolean {
        if (!isPlainRecord(input)) return false

        let changed = false

        if (isPlainRecord(input.auth)) {
            const auth = input.auth
            const keys: (keyof AuthConfig)[] = [
                "discordToken",
                "spotifyClientId",
                "spotifyClientSecret",
                "redirectUri",
                "refreshToken"
            ]

            for (const key of keys) {
                const rawVal = readString(auth, key)
                if (rawVal === undefined) continue
                const cleaned = key === "discordToken"
                    ? rawVal.replace(/["']/g, "").trim()
                    : rawVal.trim()
                if (this.current.auth[key] !== cleaned) {
                    this.current.auth[key] = cleaned
                    changed = true
                }
            }
        }

        if (isPlainRecord(input.display)) {
            const display = input.display

            const showTimestamp = readBoolean(display, "showTimestamp")
            if (showTimestamp !== undefined && this.current.display.showTimestamp !== showTimestamp) {
                this.current.display.showTimestamp = showTimestamp
                changed = true
            }

            const showPrefix = readBoolean(display, "showPrefix")
            if (showPrefix !== undefined && this.current.display.showPrefix !== showPrefix) {
                this.current.display.showPrefix = showPrefix
                changed = true
            }

            const clearOnPause = readBoolean(display, "clearOnPause")
            if (clearOnPause !== undefined && this.current.display.clearOnPause !== clearOnPause) {
                this.current.display.clearOnPause = clearOnPause
                changed = true
            }

            const emoji = readString(display, "emoji")
            if (emoji !== undefined) {
                const clipped = emoji.trim().slice(0, 128)
                if (this.current.display.emoji !== clipped) {
                    this.current.display.emoji = clipped
                    changed = true
                }
            }

            const templateEnabled = readBoolean(display, "templateEnabled")
            if (templateEnabled !== undefined && this.current.display.templateEnabled !== templateEnabled) {
                this.current.display.templateEnabled = templateEnabled
                changed = true
            }

            const template = readString(display, "template")
            if (template !== undefined) {
                const clipped = template.slice(0, 512)
                if (this.current.display.template !== clipped) {
                    this.current.display.template = clipped
                    changed = true
                }
            }

            if (isPlainRecord(display.wordByWord)) {
                const wbw = display.wordByWord
                const enabled = readBoolean(wbw, "enabled")
                if (enabled !== undefined && this.current.display.wordByWord.enabled !== enabled) {
                    this.current.display.wordByWord.enabled = enabled
                    changed = true
                }

                const style = readString(wbw, "style")
                if (style === "accumulate" || style === "single") {
                    if (this.current.display.wordByWord.style !== style) {
                        this.current.display.wordByWord.style = style
                        changed = true
                    }
                }

                const intervalMs = readFiniteNumber(wbw, "intervalMs")
                if (intervalMs !== undefined) {
                    const normalized = Math.max(0, Math.round(intervalMs))
                    if (this.current.display.wordByWord.intervalMs !== normalized) {
                        this.current.display.wordByWord.intervalMs = normalized
                        changed = true
                    }
                }
            }
        }

        if (isPlainRecord(input.timing)) {
            const timing = input.timing

            const offsetMs = readFiniteNumber(timing, "offsetMs")
            if (offsetMs !== undefined) {
                const normalized = Math.round(offsetMs)
                if (this.current.timing.offsetMs !== normalized) {
                    this.current.timing.offsetMs = normalized
                    changed = true
                }
            }

            const autoOffset = readBoolean(timing, "autoOffset")
            if (autoOffset !== undefined && this.current.timing.autoOffset !== autoOffset) {
                this.current.timing.autoOffset = autoOffset
                changed = true
            }

            const autoOffsetSamples = readFiniteNumber(timing, "autoOffsetSamples")
            if (autoOffsetSamples !== undefined) {
                const clamped = clampInt(autoOffsetSamples, 1, 50)
                if (this.current.timing.autoOffsetSamples !== clamped) {
                    this.current.timing.autoOffsetSamples = clamped
                    changed = true
                }
            }

            const minUpdateIntervalMs = readFiniteNumber(timing, "minUpdateIntervalMs")
            if (minUpdateIntervalMs !== undefined) {
                const normalized = Math.max(0, Math.round(minUpdateIntervalMs))
                if (this.current.timing.minUpdateIntervalMs !== normalized) {
                    this.current.timing.minUpdateIntervalMs = normalized
                    changed = true
                }
            }
        }

        if (isPlainRecord(input.providers)) {
            const providers = input.providers
            const keys: (keyof ProvidersConfig)[] = ["lrclib", "netease", "qqmusic"]
            for (const key of keys) {
                const val = readBoolean(providers, key)
                if (val !== undefined && this.current.providers[key] !== val) {
                    this.current.providers[key] = val
                    changed = true
                }
            }
        }

        return changed
    }

    public save(): void {
        const dir = dirname(this.filePath)
        const tmpPath = join(dir, `.config.tmp-${process.pid}-${Date.now()}`)
        const payload = JSON.stringify(this.snapshot(), null, 2)

        try {
            writeFileSync(tmpPath, payload, { encoding: "utf-8", mode: 0o600 })
            renameSync(tmpPath, this.filePath)
        } catch (err) {
            try {
                unlinkSync(tmpPath)
            } catch {
                // ignore cleanup error
            }
            throw err
        }
    }
}
