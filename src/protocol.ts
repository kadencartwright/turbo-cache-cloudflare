/**
 * The Turborepo remote cache protocol, as pure functions: which route a
 * request is, which object it names, and what a token may do. Nothing here
 * touches Cloudflare, so it is tested without a Worker.
 *
 * Routes (all under `/v8/artifacts`):
 *
 *   GET     /status      is caching enabled
 *   HEAD    /:hash       does the artifact exist
 *   GET     /:hash       download
 *   PUT     /:hash       upload
 *   POST    /            which of these hashes exist
 *   POST    /events      hit/miss analytics (accepted, not stored)
 *   OPTIONS /:hash       turbo's `--preflight` request
 */

export const ARTIFACTS_PATH = "/v8/artifacts";

/** Most hashes one `POST /v8/artifacts` may ask about. */
export const MAX_QUERY_HASHES = 500;

/** Headers turbo sends on an upload, and may ask about in a preflight. */
export const ARTIFACT_REQUEST_HEADERS = [
  "Content-Type",
  "User-Agent",
  "x-artifact-duration",
  "x-artifact-tag",
  "x-artifact-sha",
  "x-artifact-dirty-hash",
  "x-artifact-client-ci",
  "x-artifact-client-interactive",
] as const;

export type Route =
  | { readonly kind: "status" }
  | { readonly kind: "events" }
  | { readonly kind: "query" }
  | { readonly kind: "artifact"; readonly hash: string }
  | { readonly kind: "unknown" };

// Turbo hashes are 16 hex characters today. Anything path-safe is accepted so
// a future hash format keeps working, but never a separator or a dot.
const HASH = /^[A-Za-z0-9_-]{1,128}$/;
const TEAM = /^[A-Za-z0-9_-]{1,64}$/;

export const isHash = (value: unknown): value is string =>
  typeof value === "string" && HASH.test(value);

export const route = (pathname: string): Route => {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === ARTIFACTS_PATH) return { kind: "query" };
  if (!path.startsWith(`${ARTIFACTS_PATH}/`)) return { kind: "unknown" };
  const rest = path.slice(ARTIFACTS_PATH.length + 1);
  if (rest === "status") return { kind: "status" };
  if (rest === "events") return { kind: "events" };
  return isHash(rest) ? { kind: "artifact", hash: rest } : { kind: "unknown" };
};

/**
 * The team an artifact belongs to. Turbo sends `teamId` when `TURBO_TEAM`
 * starts with `team_` and `slug` otherwise. `undefined` means the request
 * named a team that can't be an object key prefix, and must be refused.
 */
export const team = (query: URLSearchParams): string | undefined => {
  const value = query.get("teamId") ?? query.get("slug") ?? query.get("teamSlug");
  if (value === null || value === "") return "default";
  return TEAM.test(value) ? value : undefined;
};

/** The R2 key of a team's artifact. */
export const objectKey = (teamName: string, hash: string) => `${teamName}/${hash}`;

export type Role = "read" | "write";

/** `Authorization: Bearer <token>` → the token. */
export const bearer = (authorization: string | undefined): string | undefined => {
  if (authorization === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1];
};

/** May a token with this role send this method to an artifact route? */
export const allows = (role: Role, method: string): boolean =>
  role === "write" || method === "GET" || method === "HEAD" || method === "POST";

/** The method a request is for: its own, or the one a preflight asks about. */
export const intendedMethod = (method: string, accessControlRequestMethod: string | undefined) =>
  method === "OPTIONS" ? (accessControlRequestMethod ?? "GET").toUpperCase() : method;

/** What is stored next to an artifact: the two values turbo wants back. */
export interface ArtifactMetadata {
  /** How long the task took, in milliseconds. Turbo reports it as time saved. */
  readonly duration: number;
  /** Turbo's HMAC of the artifact, when `remoteCache.signature` is on. */
  readonly tag: string | undefined;
}

export const metadataFromHeaders = (
  headers: Readonly<Record<string, string | undefined>>,
): ArtifactMetadata => {
  const duration = Number(headers["x-artifact-duration"]);
  const tag = headers["x-artifact-tag"];
  return {
    duration: Number.isFinite(duration) && duration >= 0 ? Math.floor(duration) : 0,
    // A tag is base64 of a 32-byte MAC. Refuse to store anything unlike one.
    tag: tag !== undefined && /^[A-Za-z0-9+/=_-]{1,512}$/.test(tag) ? tag : undefined,
  };
};

export const toCustomMetadata = (metadata: ArtifactMetadata): Record<string, string> => ({
  duration: String(metadata.duration),
  ...(metadata.tag === undefined ? {} : { tag: metadata.tag }),
});

export const fromCustomMetadata = (
  custom: Readonly<Record<string, string>> | undefined,
): ArtifactMetadata => ({
  duration: Number(custom?.duration ?? 0) || 0,
  tag: custom?.tag,
});

/** Response headers that carry an artifact's metadata back to turbo. */
export const metadataHeaders = (metadata: ArtifactMetadata): Record<string, string> => ({
  "x-artifact-duration": String(metadata.duration),
  ...(metadata.tag === undefined ? {} : { "x-artifact-tag": metadata.tag }),
});

/** `Content-Length` of an upload, or `undefined` when missing or malformed. */
export const contentLength = (header: string | undefined): number | undefined => {
  if (header === undefined || !/^\d{1,15}$/.test(header)) return undefined;
  return Number(header);
};

/** The hashes of a `POST /v8/artifacts` body, or `undefined` when malformed. */
export const queryHashes = (body: unknown): ReadonlyArray<string> | undefined => {
  if (typeof body !== "object" || body === null) return undefined;
  const hashes = (body as { hashes?: unknown }).hashes;
  if (!Array.isArray(hashes) || hashes.length > MAX_QUERY_HASHES) return undefined;
  return hashes.every(isHash) ? hashes : undefined;
};
