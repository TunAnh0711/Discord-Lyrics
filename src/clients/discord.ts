import { parseDiscordEmoji } from "../core/emoji.js"
import { DiscordRateLimiter } from "../core/rateLimiter.js"

const DISCORD_API_BASE = "https://discord.com/api/v9"
const REQUEST_TIMEOUT_MS = 10000

export interface DiscordUpdateResult {
    sent: boolean
    ok: boolean
    status: number
    rttMs: number
    notice?: string
}

export class DiscordStatusClient {
    private readonly rateLimiter: DiscordRateLimiter
    private readonly now: () => number
    private readonly onLog?: (message: string) => void
    public hasActiveStatus: boolean = false

    constructor(
        rateLimiter: DiscordRateLimiter,
        now: () => number = () => Date.now(),
        onLog?: (message: string) => void
    ) {
        this.rateLimiter = rateLimiter
        this.now = now
        this.onLog = onLog
    }

    public async updateStatus(
        token: string,
        text: string,
        emojiInput: string
    ): Promise<DiscordUpdateResult> {
        if (!token) {
            return { sent: false, ok: false, status: 0, rttMs: 0 }
        }

        if (!this.rateLimiter.beginRequest()) {
            return { sent: false, ok: false, status: 0, rttMs: 0 }
        }

        const startedAt = this.now()
        const emoji = parseDiscordEmoji(emojiInput)
        const payload = {
            custom_status: {
                text: text.slice(0, 128),
                emoji_id: emoji.id,
                emoji_name: emoji.name,
                expires_at: new Date(Date.now() + 60_000).toISOString()
            }
        }

        try {
            const response = await fetch(`${DISCORD_API_BASE}/users/@me/settings`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": token
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            })

            const rttMs = Math.max(0, this.now() - startedAt)
            const remaining = response.headers.get("x-ratelimit-remaining")
            const resetAfter = response.headers.get("x-ratelimit-reset-after")
            this.rateLimiter.observeHeaders(remaining, resetAfter)

            if (response.status === 429) {
                let retryAfterSec =
                    Number(response.headers.get("retry-after")) ||
                    Number(resetAfter) ||
                    10
                try {
                    const body = (await response.json()) as { retry_after?: number }
                    if (typeof body?.retry_after === "number" && body.retry_after > 0) {
                        retryAfterSec = body.retry_after
                    }
                } catch {
                    // ignore body parse failure
                }
                const waitMs = this.rateLimiter.recordRateLimit(retryAfterSec)
                const notice = `Discord rate limited — waiting ${Math.ceil(waitMs / 1000)}s`
                this.onLog?.(notice)
                return { sent: true, ok: false, status: 429, rttMs, notice }
            }

            if (response.status === 401 || response.status === 403) {
                const notice = `Discord token rejected (${response.status})`
                this.onLog?.(notice)
                return { sent: true, ok: false, status: response.status, rttMs, notice }
            }

            if (response.ok) {
                this.hasActiveStatus = true
                this.rateLimiter.recordSuccess()
                return { sent: true, ok: true, status: response.status, rttMs }
            }

            this.onLog?.(`Discord status update failed (${response.status})`)
            return { sent: true, ok: false, status: response.status, rttMs }
        } catch (err) {
            this.onLog?.(`Discord status error: ${(err as Error)?.message || err}`)
            return { sent: true, ok: false, status: 0, rttMs: 0 }
        } finally {
            this.rateLimiter.endRequest()
        }
    }

    public async clearStatus(token: string): Promise<boolean> {
        if (!this.hasActiveStatus || !token) return false
        if (!this.rateLimiter.beginRequest()) return false

        try {
            const response = await fetch(`${DISCORD_API_BASE}/users/@me/settings`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": token
                },
                body: JSON.stringify({ custom_status: null }),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            })

            if (response.ok) {
                this.hasActiveStatus = false
                return true
            }
            return false
        } catch (err) {
            this.onLog?.(`Discord clear status error: ${(err as Error)?.message || err}`)
            return false
        } finally {
            this.rateLimiter.endRequest()
        }
    }

    public async verifyToken(token: string): Promise<{ valid: boolean; status: number; username?: string }> {
        const clean = token.replace(/["']/g, "").trim()
        if (!clean) {
            return { valid: false, status: 400 }
        }

        try {
            const response = await fetch(`${DISCORD_API_BASE}/users/@me`, {
                headers: { "Authorization": clean },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            })

            let username: string | undefined
            if (response.ok) {
                try {
                    const user = (await response.json()) as { username?: string }
                    if (typeof user?.username === "string") {
                        username = user.username
                    }
                } catch {
                    // ignore json parse failure
                }
            }

            return { valid: response.ok, status: response.status, username }
        } catch {
            return { valid: false, status: 502 }
        }
    }
}
