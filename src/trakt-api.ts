import { requestUrl } from "obsidian";
import type {
  TraktDeviceCodeResponse,
  TraktTokenResponse,
  TraktWatchlistItem,
  TraktWatchedMovieItem,
  TraktWatchedShowItem,
  TraktFavoriteItem,
  TraktRatingItem,
  TraktHistoryItem,
} from "./types";

const TRAKT_BASE = "https://api.trakt.tv";
const TRAKT_AUTH_BASE = "https://auth.trakt.tv";

export class TraktApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public isRetryable: boolean
  ) {
    super(message);
    this.name = "TraktApiError";
  }
}

type TraktOAuthErrorReason =
  | "invalidDeviceCode"
  | "deviceCodeUsed"
  | "deviceCodeExpired"
  | "authorizationDenied"
  | "invalidTokenResponse";

export class TraktOAuthError extends TraktApiError {
  constructor(public readonly reason: TraktOAuthErrorReason, statusCode: number) {
    super(reason, statusCode, false);
  }
}

function traktHeaders(clientId: string, accessToken?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "trakt-api-version": "2",
    "trakt-api-key": clientId,
  };
  if (accessToken) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }
  return headers;
}

/**
 * Request a device code for the device auth flow.
 */
export async function requestDeviceCode(
  clientId: string
): Promise<TraktDeviceCodeResponse> {
  const resp = await requestUrl({
    url: `${TRAKT_AUTH_BASE}/oauth/device/code`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId }),
    throw: false,
  });

  if (resp.status !== 200) {
    throw new TraktApiError(
      `Device code request failed: ${resp.status}`,
      resp.status,
      false
    );
  }

  return resp.json as TraktDeviceCodeResponse;
}

/**
 * Poll for an access token during device auth.
 * Returns null if the user hasn't authorized yet (400),
 * throws on other errors.
 */
export async function pollDeviceToken(
  deviceCode: string,
  clientId: string,
): Promise<TraktTokenResponse | null> {
  const resp = await requestUrl({
    url: `${TRAKT_AUTH_BASE}/oauth/device/token`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: deviceCode,
      client_id: clientId,
    }),
    throw: false,
  }).catch(() => {
    throw new TraktApiError("Could not reach Trakt.", 0, true);
  });

  if (resp.status === 200) {
    return readTokenResponse(resp.json);
  }
  if (resp.status === 400) {
    // User hasn't authorized yet — keep polling
    return null;
  }
  if (resp.status === 404) {
    throw new TraktOAuthError("invalidDeviceCode", 404);
  }
  if (resp.status === 409) {
    throw new TraktOAuthError("deviceCodeUsed", 409);
  }
  if (resp.status === 410) {
    throw new TraktOAuthError("deviceCodeExpired", 410);
  }
  if (resp.status === 418) {
    throw new TraktOAuthError("authorizationDenied", 418);
  }
  if (resp.status === 429) {
    throw new TraktApiError("Polling too fast.", 429, true);
  }
  throw new TraktApiError(
    `Token poll failed: ${resp.status}`,
    resp.status,
    resp.status === 408 || (resp.status >= 500 && resp.status < 600),
  );
}

/**
 * Refresh an expired access token.
 */
export async function refreshAccessToken(
  refreshToken: string,
  clientId: string,
): Promise<TraktTokenResponse> {
  const resp = await requestUrl({
    url: `${TRAKT_AUTH_BASE}/oauth/token`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refresh_token: refreshToken,
      client_id: clientId,
      // Device flow has no browser callback. Keep the legacy redirect value
      // in the refresh payload for compatibility with existing connections.
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
      grant_type: "refresh_token",
    }),
    throw: false,
  });

  if (resp.status !== 200) {
    if (resp.status === 400 && readOAuthError(resp) === "invalid_grant") {
      throw new TraktRefreshRejectedError();
    }
    throw new TraktApiError(
      `Token refresh failed: ${resp.status}`,
      resp.status,
      false
    );
  }

  return readTokenResponse(resp.json);
}

function readTokenResponse(json: unknown): TraktTokenResponse {
  const token = json as Partial<TraktTokenResponse> | null;
  if (
    typeof token?.access_token !== "string" || !token.access_token ||
    typeof token.refresh_token !== "string" || !token.refresh_token ||
    typeof token.created_at !== "number" || !Number.isFinite(token.created_at) ||
    typeof token.expires_in !== "number" || !Number.isFinite(token.expires_in) ||
    token.expires_in <= 0
  ) {
    throw new TraktOAuthError("invalidTokenResponse", 200);
  }
  return token as TraktTokenResponse;
}

export class TraktRefreshRejectedError extends TraktApiError {
  constructor() {
    super("Trakt rejected the refresh token.", 400, false);
  }
}

function readOAuthError(response: { json: unknown }): unknown {
  try {
    return (response.json as { error?: unknown } | null)?.error;
  } catch {
    // Obsidian's JSON accessor can throw for an empty or non-JSON response.
    return undefined;
  }
}

/**
 * Generic paginated GET for Trakt sync endpoints.
 */
async function fetchPaginated<T>(
  path: string,
  clientId: string,
  accessToken: string,
  label: string
): Promise<T[]> {
  const items: T[] = [];
  let page = 1;

  while (true) {
    const url = `${TRAKT_BASE}${path}${path.includes("?") ? "&" : "?"}page=${page}&limit=100`;
    const resp = await requestUrl({
      url,
      method: "GET",
      headers: traktHeaders(clientId, accessToken),
      throw: false,
    });

    if (resp.status === 429) {
      throw new TraktApiError(
        "Trakt rate limit reached. Try again in a few minutes.",
        429,
        true
      );
    }
    if (resp.status === 401) {
      throw new TraktApiError(
        "Trakt session expired. Please reconnect.",
        401,
        false
      );
    }
    if (resp.status >= 500) {
      throw new TraktApiError(
        "Trakt is experiencing issues. Try again later.",
        resp.status,
        true
      );
    }
    if (resp.status !== 200) {
      throw new TraktApiError(
        `${label} fetch failed: ${resp.status}`,
        resp.status,
        false
      );
    }

    const pageItems = resp.json as T[];
    items.push(...pageItems);

    const pageCount = parseInt(
      resp.headers["x-pagination-page-count"] || "1",
      10
    );
    if (page >= pageCount) break;
    page++;
  }

  return items;
}

/**
 * Fetch all watchlist items of a given type.
 */
export async function fetchWatchlist(
  type: "movies" | "shows",
  clientId: string,
  accessToken: string
): Promise<TraktWatchlistItem[]> {
  return fetchPaginated<TraktWatchlistItem>(
    `/sync/watchlist/${type}?extended=full`,
    clientId,
    accessToken,
    "Watchlist"
  );
}

/**
 * Fetch all watched movies.
 */
export async function fetchWatchedMovies(
  clientId: string,
  accessToken: string
): Promise<TraktWatchedMovieItem[]> {
  return fetchPaginated<TraktWatchedMovieItem>(
    `/sync/watched/movies?extended=full`,
    clientId,
    accessToken,
    "Watched movies"
  );
}

/**
 * Fetch all watched shows.
 */
export async function fetchWatchedShows(
  clientId: string,
  accessToken: string
): Promise<TraktWatchedShowItem[]> {
  return fetchPaginated<TraktWatchedShowItem>(
    `/sync/watched/shows?extended=full`,
    clientId,
    accessToken,
    "Watched shows"
  );
}

/**
 * Fetch all favorite items of a given type.
 */
export async function fetchFavorites(
  type: "movies" | "shows",
  clientId: string,
  accessToken: string
): Promise<TraktFavoriteItem[]> {
  return fetchPaginated<TraktFavoriteItem>(
    `/sync/favorites/${type}?extended=full`,
    clientId,
    accessToken,
    "Favorites"
  );
}

/**
 * Fetch all rated items of a given type.
 */
export async function fetchRatings(
  type: "movies" | "shows",
  clientId: string,
  accessToken: string
): Promise<TraktRatingItem[]> {
  return fetchPaginated<TraktRatingItem>(
    `/sync/ratings/${type}?extended=full`,
    clientId,
    accessToken,
    "Ratings"
  );
}

/**
 * Fetch the user's watch history for a given type. Each entry represents
 * ONE individual watch event (re-watches → multiple entries with the same
 * movie / episode ids).
 *
 * When `startAt` is provided (ISO-8601), only events at or after that
 * timestamp are returned — the basis of incremental sync (spec 0001).
 * When omitted, returns the user's full history (slow, paginated; used
 * for periodic full refresh + the very first sync).
 *
 * Without a `start_at` filter, an active user with thousands of events
 * generates ~150 paginated calls. With it, a typical week's gap is
 * ~1 page. Always called via this function so the spec-mandated
 * `start_at` semantics are encapsulated in one place.
 */
export async function fetchHistory(
  type: "movies" | "episodes",
  clientId: string,
  accessToken: string,
  startAt?: string,
): Promise<TraktHistoryItem[]> {
  const path =
    startAt && startAt.length > 0
      ? `/sync/history/${type}?start_at=${encodeURIComponent(startAt)}`
      : `/sync/history/${type}`;
  return fetchPaginated<TraktHistoryItem>(
    path,
    clientId,
    accessToken,
    `History ${type}`,
  );
}

// ── Translations (i18n fallback when no TMDB key is configured) ──

export interface TraktTranslation {
  title?: string;
  overview?: string;
  tagline?: string;
  language: string;
  country?: string;
}

/**
 * Fetch translations for a Trakt movie or show. Trakt's endpoint expects a
 * 2-letter ISO 639-1 language code (e.g. "zh", not "zh-CN"); the caller passes
 * the full BCP-47 code and this function trims it.
 *
 * Returns [] on any error so callers can fall back gracefully — translation
 * is best-effort and should never break sync.
 */
export async function fetchTraktTranslations(
  type: "movies" | "shows",
  traktId: number | string,
  language: string,
  clientId: string,
): Promise<TraktTranslation[]> {
  const langCode = language.split("-")[0]?.toLowerCase() || "";
  if (!langCode) return [];

  try {
    const resp = await requestUrl({
      url: `${TRAKT_BASE}/${type}/${traktId}/translations/${langCode}`,
      method: "GET",
      headers: traktHeaders(clientId),
      throw: false,
    });
    if (resp.status !== 200) {
      console.warn(
        `Trakt translation fetch failed for ${type}/${traktId}: ${resp.status}`,
      );
      return [];
    }
    const data: unknown = resp.json;
    return Array.isArray(data) ? (data as TraktTranslation[]) : [];
  } catch (e) {
    console.warn(`Trakt translation fetch error for ${type}/${traktId}:`, e);
    return [];
  }
}

/**
 * Pick the most relevant translation entry for the requested BCP-47 language.
 *
 * Two algorithms, selected by whether `fallbackLanguage` is provided:
 *
 * - **No fallback (legacy, default)** — loose match:
 *   1. exact language + country match (e.g. zh-CN → language=zh, country=cn)
 *   2. first language-only match (zh-CN finds zh-TW, zh-HK, etc.)
 *   3. null
 *
 *   This is the pre-0.9.0 behaviour. Preserved for users who haven't opted
 *   into strict matching.
 *
 * - **With fallback (0.9.0+, spec 0008)** — strict primary + strict fallback:
 *   1. strict match on `primary` (exact lang+country, or lang-only when the
 *      primary code has no country component)
 *   2. strict match on `fallbackLanguage`
 *   3. null
 *
 *   "Strict" means we never substitute a different country for an explicitly
 *   requested one. Set primary=zh-CN, fallback=en, and a zh-TW-only entry on
 *   Trakt → we return null (caller keeps the English original) instead of
 *   silently producing a traditional-Chinese title.
 */
export function pickTraktTranslation(
  translations: TraktTranslation[],
  primary: string,
  fallbackLanguage?: string,
): TraktTranslation | null {
  if (translations.length === 0) return null;

  if (fallbackLanguage) {
    return (
      strictMatch(translations, primary) ||
      strictMatch(translations, fallbackLanguage) ||
      null
    );
  }

  // Legacy loose-match path — unchanged from 0.8.x.
  return looseMatch(translations, primary);
}

/**
 * Strict lookup: respects the country code if present in the request.
 * `zh-CN` requires lang=zh AND country=cn. `en` (no country) matches any
 * lang=en entry regardless of country.
 */
function strictMatch(
  translations: TraktTranslation[],
  language: string,
): TraktTranslation | null {
  const parts = language.split("-");
  const langCode = (parts[0] || "").toLowerCase();
  const countryCode = (parts[1] || "").toLowerCase();
  if (!langCode) return null;

  if (countryCode) {
    return (
      translations.find(
        (t) =>
          t.language?.toLowerCase() === langCode &&
          (t.country || "").toLowerCase() === countryCode,
      ) || null
    );
  }

  return (
    translations.find((t) => t.language?.toLowerCase() === langCode) || null
  );
}

/**
 * Legacy loose lookup — preserved verbatim from pre-0.9.0 to keep
 * fallback-disabled users on byte-identical behaviour.
 */
function looseMatch(
  translations: TraktTranslation[],
  language: string,
): TraktTranslation | null {
  const parts = language.split("-");
  const langCode = (parts[0] || "").toLowerCase();
  const countryCode = (parts[1] || "").toLowerCase();
  if (!langCode) return null;

  if (countryCode) {
    const exact = translations.find(
      (t) =>
        t.language?.toLowerCase() === langCode &&
        (t.country || "").toLowerCase() === countryCode,
    );
    if (exact) return exact;
  }

  const langOnly = translations.find(
    (t) => t.language?.toLowerCase() === langCode,
  );
  return langOnly || null;
}
