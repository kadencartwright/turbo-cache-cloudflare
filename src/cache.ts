/**
 * Turborepo's remote cache protocol in front of the `Artifacts` bucket.
 *
 * Bodies are never buffered. An upload is piped from the request into R2 and
 * a download from R2 into the response, so an artifact's size costs the
 * Worker neither memory nor CPU.
 *
 * Every request needs a cache token (see `tokens.ts`). Anything in doubt is
 * refused.
 */
import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { fail, HEADERS, json } from "./http.ts";
import * as Protocol from "./protocol.ts";
import type { Teams } from "./teams.ts";
import type { Tokens } from "./tokens.ts";

/** Seconds a presigned upload URL may be used to start an upload. */
const PRESIGN_SECONDS = 300;

export interface CacheDependencies {
  readonly bucket: Cloudflare.R2.ReadWriteBucketClient;
  /** Present in `presigned` upload mode only. */
  readonly presignPut:
    | Effect.Success<ReturnType<typeof Cloudflare.R2.PresignPutObject>>
    | undefined;
  readonly tokens: Tokens;
  readonly teams: Teams;
}

export const make = ({ bucket, presignPut, tokens, teams }: CacheDependencies) => {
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

  return (request: HttpServerRequest, url: URL) =>
    Effect.gen(function* () {
      const route = Protocol.route(url.pathname);
      if (route.kind === "unknown") return fail(404, "not_found", "No such route.");

      const presented = Protocol.bearer(request.headers["authorization"]);
      const token =
        presented === undefined ? undefined : yield* tokens.verify(presented, Date.now());
      if (token === undefined) {
        return fail(401, "unauthorized", "Missing, invalid, expired or revoked token.");
      }
      const role = token.access;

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
      // Only teams an administrator has made are served. A token learns nothing
      // from this that it could not already ask about.
      if (!(yield* teams.exists(team))) {
        return fail(
          403,
          "forbidden",
          `This cache has no team "${team}". Set TURBO_TEAM to an existing team, or ask an administrator to create it.`,
        );
      }
      // The token's own limit and its owner's must both allow the team.
      if (token.teams !== null && !token.teams.includes(team)) {
        return fail(403, "forbidden", `This token is not valid for team "${team}".`);
      }
      if (token.ownerTeams !== null && !token.ownerTeams.includes(team)) {
        return fail(403, "forbidden", `This token's owner may not use team "${team}".`);
      }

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
    });
};
