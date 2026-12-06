import { ConfigStore } from "../config/store.js"

interface SpotifyTokenResponse {
    access_token?: string
    refresh_token?: string
}

interface SpotifyPlayerResponse {
    is_playing?: boolean
    progress_ms?: number
    item?: {
        id?: string
        name?: string
        duration_ms?: number
        artists?: { name: string }[]
    } | null
}

export type SpotifyPlaybackResult =
    | { kind: "unconfigured"; notice: string }
    | { kind: "unauthorized"; notice: string }
    | { kind: "rate_limited"; retryAfterSec: number; notice: string }
    | { kind: "idle" }
    | {
        kind: "active"
        trackId: string
        title: string
        artist: string
        durationMs: number
        progressMs: number
        isPlaying: boolean
        roundTripMs: number
    }
    | { kind: "error"; notice: string }

const REQUEST_TIMEOUT_MS = 8000

export class SpotifyClient {
    private readonly configStore: ConfigStore
    private readonly onLog?: (message: string) => void
    public accessToken: string = ""

    constructor(configStore: ConfigStore, onLog?: (message: string) => void) {
        this.configStore = configStore
        this.onLog = onLog
    }

    public hasAuthConfig(): boolean {
        const { auth } = this.configStore.snapshot()
        return Boolean(
            this.accessToken ||
            (auth.spotifyClientId && auth.spotifyClientSecret && auth.refreshToken)
        )
    }

    public isAuthorized(): boolean {
        const { auth } = this.configStore.snapshot()
        return Boolean(this.accessToken || auth.refreshToken)
    }

    public buildAuthorizeUrl(state: string): string {
        const { auth } = this.configStore.snapshot()
        if (!auth.spotifyClientId || !auth.redirectUri) {
            throw new Error("Spotify Client ID and Redirect URI are required.")
        }

        const params = new URLSearchParams({
            client_id: auth.spotifyClientId,
            response_type: "code",
            redirect_uri: auth.redirectUri,
            scope: "user-read-playback-state user-read-currently-playing",
            state
        })

        return `https://accounts.spotify.com/authorize?${params.toString()}`
    }

    public async exchangeCode(code: string): Promise<boolean> {
        const { auth } = this.configStore.snapshot()
        if (!auth.spotifyClientId || !auth.spotifyClientSecret || !auth.redirectUri || !code) {
            return false
        }

        try {
            const basicAuth = Buffer.from(`${auth.spotifyClientId}:${auth.spotifyClientSecret}`).toString("base64")
            const response = await fetch("https://accounts.spotify.com/api/token", {
                method: "POST",
                headers: {
                    "Authorization": `Basic ${basicAuth}`,
                    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
                },
                body: new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: auth.redirectUri
                }).toString(),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            })

            if (!response.ok) {
                this.onLog?.(`Spotify token exchange failed (${response.status})`)
                return false
            }

            const json = (await response.json()) as SpotifyTokenResponse
            if (!json.access_token) return false

            this.accessToken = json.access_token
            if (json.refresh_token) {
                this.configStore.patch({ auth: { refreshToken: json.refresh_token } })
                this.configStore.save()
            }
            return true
        } catch (err) {
            this.onLog?.(`Spotify exchange error: ${(err as Error)?.message || err}`)
            return false
        }
    }

    public async refreshAccessToken(): Promise<boolean> {
        const { auth } = this.configStore.snapshot()
        if (!auth.spotifyClientId || !auth.spotifyClientSecret || !auth.refreshToken) {
            return false
        }

        try {
            const basicAuth = Buffer.from(`${auth.spotifyClientId}:${auth.spotifyClientSecret}`).toString("base64")
            const body = new URLSearchParams({
                grant_type: "refresh_token",
                refresh_token: auth.refreshToken
            })
            if (auth.redirectUri) {
                body.set("redirect_uri", auth.redirectUri)
            }

            const response = await fetch("https://accounts.spotify.com/api/token", {
                method: "POST",
                headers: {
                    "Authorization": `Basic ${basicAuth}`,
                    "Content-Type": "application/x-www-form-urlencoded"
                },
                body: body.toString(),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            })

            if (!response.ok) {
                this.onLog?.(`Spotify token refresh failed (${response.status})`)
                return false
            }

            const json = (await response.json()) as SpotifyTokenResponse
            if (!json.access_token) return false

            this.accessToken = json.access_token
            if (json.refresh_token && json.refresh_token !== auth.refreshToken) {
                this.configStore.patch({ auth: { refreshToken: json.refresh_token } })
                this.configStore.save()
            }
            return true
        } catch (err) {
            this.onLog?.(`Spotify refresh error: ${(err as Error)?.message || err}`)
            return false
        }
    }

    private async fetchPlayer(): Promise<{ response: Response; roundTripMs: number }> {
        const started = Date.now()
        const response = await fetch("https://api.spotify.com/v1/me/player", {
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${this.accessToken}`
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
        return { response, roundTripMs: Date.now() - started }
    }

    public async getCurrentPlayback(): Promise<SpotifyPlaybackResult> {
        if (!this.hasAuthConfig()) {
            return { kind: "unconfigured", notice: "Spotify credentials not configured" }
        }

        try {
            if (!this.accessToken) {
                const refreshed = await this.refreshAccessToken()
                if (!refreshed || !this.accessToken) {
                    return { kind: "unauthorized", notice: "Spotify authorization required" }
                }
            }

            let { response, roundTripMs } = await this.fetchPlayer()

            if (response.status === 401 || response.status === 400) {
                const refreshed = await this.refreshAccessToken()
                if (!refreshed || !this.accessToken) {
                    return { kind: "unauthorized", notice: "Spotify token expired — please re-authorize" }
                }
                const retry = await this.fetchPlayer()
                response = retry.response
                roundTripMs = retry.roundTripMs
            }

            if (response.status === 429) {
                const retryAfterSec = Number(response.headers.get("retry-after")) || 5
                return {
                    kind: "rate_limited",
                    retryAfterSec,
                    notice: `Spotify rate limited (${retryAfterSec}s)`
                }
            }

            if (response.status === 204) {
                return { kind: "idle" }
            }

            if (!response.ok) {
                return { kind: "error", notice: `Spotify API error (${response.status})` }
            }

            const json = (await response.json()) as SpotifyPlayerResponse
            const item = json?.item
            if (!item || !item.id || !item.name || !Array.isArray(item.artists) || item.artists.length === 0) {
                return { kind: "idle" }
            }

            return {
                kind: "active",
                trackId: item.id,
                title: item.name,
                artist: item.artists[0].name,
                durationMs: typeof item.duration_ms === "number" ? item.duration_ms : 0,
                progressMs: (typeof json.progress_ms === "number" ? json.progress_ms : 0) + Math.round(roundTripMs / 2),
                isPlaying: Boolean(json.is_playing),
                roundTripMs
            }
        } catch (err) {
            this.onLog?.(`Spotify playback poll error: ${(err as Error)?.message || err}`)
            return { kind: "error", notice: "Unable to reach Spotify API" }
        }
    }
}
