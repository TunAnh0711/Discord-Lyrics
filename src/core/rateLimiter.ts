export const MAX_REQUESTS_PER_MINUTE = 10
export const ROLLING_WINDOW_MS = 60_000

export class DiscordRateLimiter {
    private readonly now: () => number
    private inFlight: boolean = false
    private blockedUntil: number = 0
    private lastSentAt: number = 0
    private recentTimestamps: number[] = []
    private rateLimitStreak: number = 0
    private adaptivePenaltyMs: number = 0

    constructor(now: () => number = () => Date.now()) {
        this.now = now
    }

    public isCoolingDown(): boolean {
        return this.now() < this.blockedUntil
    }

    public remainingCooldownSec(): number {
        const remaining = this.blockedUntil - this.now()
        return remaining > 0 ? Math.ceil(remaining / 1000) : 0
    }

    public canSend(minGapMs: number, options?: { enforceMinuteCap?: boolean }): boolean {
        const nowMs = this.now()
        if (this.inFlight || nowMs < this.blockedUntil) {
            return false
        }

        const enforceMinuteCap = options?.enforceMinuteCap ?? true
        this.recentTimestamps = this.recentTimestamps.filter((ts) => nowMs - ts < ROLLING_WINDOW_MS)
        if (enforceMinuteCap && this.recentTimestamps.length >= MAX_REQUESTS_PER_MINUTE) {
            return false
        }

        const effectiveGap = Math.max(0, minGapMs) + this.adaptivePenaltyMs
        if (effectiveGap > 0 && this.lastSentAt > 0 && nowMs - this.lastSentAt < effectiveGap) {
            return false
        }

        return true
    }

    public beginRequest(): boolean {
        const nowMs = this.now()
        if (this.inFlight || nowMs < this.blockedUntil) {
            return false
        }

        this.inFlight = true
        this.lastSentAt = nowMs
        this.recentTimestamps.push(nowMs)
        return true
    }

    public endRequest(): void {
        this.inFlight = false
    }

    public observeHeaders(
        remainingHeader: string | null,
        resetAfterHeader: string | null
    ): void {
        if (remainingHeader === null) return
        const remaining = Number(remainingHeader)
        if (!Number.isFinite(remaining) || remaining > 0) return

        const resetSec = Number(resetAfterHeader)
        const safeResetSec = Number.isFinite(resetSec) && resetSec > 0 ? resetSec : 5
        const target = this.now() + Math.ceil(safeResetSec * 1000) + 500
        this.blockedUntil = Math.max(this.blockedUntil, target)
    }

    public recordRateLimit(retryAfterSec: number): number {
        const safeSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 10
        const waitMs = Math.ceil(safeSec * 1000) + 2000

        this.rateLimitStreak++
        this.adaptivePenaltyMs = Math.min(4000, this.rateLimitStreak * 1500)
        this.blockedUntil = Math.max(this.blockedUntil, this.now() + waitMs)

        return waitMs
    }

    public recordSuccess(): void {
        this.rateLimitStreak = Math.max(0, this.rateLimitStreak - 1)
        this.adaptivePenaltyMs = Math.min(4000, this.rateLimitStreak * 1500)
    }
}
