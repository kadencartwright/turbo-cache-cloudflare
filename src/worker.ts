/**
 * The cache: a Worker that speaks Turborepo's remote cache protocol in front
 * of the `Artifacts` bucket.
 *
 *   turbo ── Bearer token ──▶ TurboCache ──▶ Artifacts (R2)
 *
 * Bodies are never buffered. An upload is piped from the request into R2 and
 * a download from R2 into the response, so an artifact's size costs the
 * Worker neither memory nor CPU.
 *
 * Uploads have two modes, chosen with `TURBO_CACHE_UPLOADS`:
 *
 * - `worker` (default): turbo PUTs to this Worker. Cloudflare caps the body at
 *   100 MB on Free and Pro zones. Artifact signatures are stored and returned.
 * - `presigned`: for clients run with `--preflight`. The preflight is answered
 *   with a presigned R2 URL, so the PUT goes straight to R2 (up to about
 *   5 GiB). R2 does not keep turbo's `x-artifact-tag` header, so signature
 *   verification cannot be used in this mode.
 *
 * Every request needs one of the stage's two tokens. Anything in doubt is
 * refused.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Protocol from "./protocol.ts";
import { Artifacts, ReadOnlyToken, ReadWriteToken } from "./resources.ts";

/** How turbo uploads: through the Worker, or straight to R2 with a presigned URL. */
export const Uploads = Config.String("TURBO_CACHE_UPLOADS").pipe(Config.withDefault("worker"));

/** Custom hostname to serve the cache on, e.g. `turbo.example.com`. Optional. */
export const Domain = Config.option(Config.String("TURBO_CACHE_DOMAIN"));

/** Seconds a presigned upload URL may be used to start an upload. */
const PRESIGN_SECONDS = 300;

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { ...HEADERS, ...headers } });

/** An error in the shape turbo parses: `{ error: { code, message } }`. */
const fail = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
  );

/** Compares two SHA-256 digests without stopping at the first difference. */
const sameDigest = (a: Uint8Array, b: Uint8Array) => {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ (b[i] ?? 0);
  return difference === 0;
};

export default class TurboCache extends Cloudflare.Worker<TurboCache>()(
  "TurboCache",
  Effect.gen(function* () {
    const domain = yield* Domain;
    return {
      main: import.meta.url,
      compatibility: { date: "2026-10-01" },
      observability: { enabled: true },
      ...(Option.isSome(domain) ? { domain: domain.value } : {}),
    };
  }),
  Effect.gen(function* () {
    const uploads = yield* Uploads;
    if (uploads !== "worker" && uploads !== "presigned") {
      return yield* Effect.die(
        new Error(`TURBO_CACHE_UPLOADS must be "worker" or "presigned", got "${uploads}"`),
      );
    }

    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
    // Only presigned mode needs S3 credentials, so only it asks for the API token behind them.
    const presignPut =
      uploads === "presigned" ? yield* Cloudflare.R2.PresignPutObject(Artifacts) : undefined;
    const readWriteToken = yield* (yield* ReadWriteToken).text;
    const readOnlyToken = yield* (yield* ReadOnlyToken).text;

    /** The role of the request's bearer token, if it is one of ours. */
    const authenticate = (authorization: string | undefined) =>
      Effect.gen(function* () {
        const token = Protocol.bearer(authorization);
        if (token === undefined) return undefined;
        const [given, write, read] = yield* Effect.all([
          sha256(token),
          sha256(Redacted.value(yield* readWriteToken)),
          sha256(Redacted.value(yield* readOnlyToken)),
        ]);
        // Both comparisons always run, so timing does not say which token came close.
        const isWrite = sameDigest(given, write);
        const isRead = sameDigest(given, read);
        return isWrite ? ("write" as const) : isRead ? ("read" as const) : undefined;
      });

    const head = (key: string) =>
      bucket
        .head(key)
        .pipe(
          Effect.map((object) =>
            object === null
              ? undefined
              : { size: object.size, ...Protocol.fromCustomMetadata(object.customMetadata) },
          ),
        );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://turbo-cache");
        const route = Protocol.route(url.pathname);
        if (route.kind === "unknown") return fail(404, "not_found", "No such route.");

        const role = yield* authenticate(request.headers["authorization"]);
        if (role === undefined) {
          return fail(401, "unauthorized", "Missing or invalid bearer token.");
        }

        const method = request.method;
        const intended = Protocol.intendedMethod(
          method,
          request.headers["access-control-request-method"],
        );
        // A read-only token may not upload, nor ask where to upload.
        if (route.kind === "artifact" && !Protocol.allows(role, intended)) {
          return fail(403, "forbidden", "This token may only read artifacts.");
        }

        if (route.kind === "status") {
          return method === "GET"
            ? json({ status: "enabled" })
            : fail(405, "method_not_allowed", "Use GET.");
        }

        if (route.kind === "events") {
          // Hit/miss analytics. Accepted so turbo does not warn; nothing is stored.
          return method === "POST" ? json({}) : fail(405, "method_not_allowed", "Use POST.");
        }

        const team = Protocol.team(url.searchParams);
        if (team === undefined) return fail(400, "bad_request", "Invalid team.");

        if (route.kind === "query") {
          if (method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
          const hashes = Protocol.queryHashes(
            yield* request.json.pipe(Effect.orElseSucceed(() => undefined)),
          );
          if (hashes === undefined) {
            return fail(400, "bad_request", "Expected { hashes: string[] }.");
          }
          const found = yield* Effect.forEach(
            hashes,
            (hash) =>
              head(Protocol.objectKey(team, hash)).pipe(
                Effect.map(
                  (artifact) =>
                    [
                      hash,
                      artifact === undefined
                        ? null
                        : {
                            size: artifact.size,
                            taskDurationMs: artifact.duration,
                            ...(artifact.tag === undefined ? {} : { tag: artifact.tag }),
                          },
                    ] as const,
                ),
              ),
            { concurrency: 8 },
          );
          return json(Object.fromEntries(found));
        }

        const key = Protocol.objectKey(team, route.hash);

        if (method === "OPTIONS") {
          // turbo --preflight: it sends the real request to `Location` when there is
          // one, and without its token when `authorization` is not an allowed header.
          if (intended === "PUT" && presignPut !== undefined) {
            return HttpServerResponse.empty({
              status: 200,
              headers: {
                ...HEADERS,
                location: yield* presignPut({ key, expiresIn: PRESIGN_SECONDS }),
                "access-control-allow-methods": "PUT",
                "access-control-allow-headers": Protocol.ARTIFACT_REQUEST_HEADERS.join(", "),
              },
            });
          }
          return HttpServerResponse.empty({
            status: 200,
            headers: {
              ...HEADERS,
              "access-control-allow-methods": "GET, HEAD, PUT",
              "access-control-allow-headers": [
                "Authorization",
                ...Protocol.ARTIFACT_REQUEST_HEADERS,
              ].join(", "),
            },
          });
        }

        if (method === "HEAD") {
          const artifact = yield* head(key);
          return artifact === undefined
            ? HttpServerResponse.empty({ status: 404, headers: HEADERS })
            : HttpServerResponse.empty({
                status: 200,
                headers: { ...HEADERS, ...Protocol.metadataHeaders(artifact) },
              });
        }

        if (method === "GET") {
          const object = yield* bucket.get(key);
          if (object === null) return fail(404, "not_found", "Artifact not found.");
          const headers = {
            ...HEADERS,
            "content-type": "application/octet-stream",
            "content-length": String(object.size),
            etag: object.httpEtag,
            ...Protocol.metadataHeaders(Protocol.fromCustomMetadata(object.customMetadata)),
          };
          // The platform's own stream when there is one, so no chunk passes through
          // JavaScript. The fixed length makes the runtime send Content-Length
          // instead of chunking, and fail the response if R2 delivers fewer bytes.
          const body = (object.readable ?? Stream.toReadableStream(object.body)).pipeThrough(
            new FixedLengthStream(object.size),
          );
          // `raw` hands the Response over as it is; `fromWeb` would re-wrap its body.
          return HttpServerResponse.raw(new Response(body, { headers }));
        }

        if (method === "PUT") {
          const length = Protocol.contentLength(request.headers["content-length"]);
          if (length === undefined || length === 0) {
            return fail(411, "length_required", "Uploads need a non-zero Content-Length.");
          }
          yield* bucket.put(key, request.stream, {
            contentLength: length,
            httpMetadata: { contentType: "application/octet-stream" },
            customMetadata: Protocol.toCustomMetadata(
              Protocol.metadataFromHeaders(request.headers),
            ),
          });
          return json({ urls: [key] }, 202);
        }

        return fail(405, "method_not_allowed", "Use GET, HEAD or PUT.");
      }).pipe(
        Effect.catch((error) =>
          Effect.logError("turbo-cache request failed", error).pipe(
            Effect.as(fail(500, "internal_error", "The cache could not serve this request.")),
          ),
        ),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding, Cloudflare.R2.PresignPutObjectToken),
    ),
  ),
) {}
