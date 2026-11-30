/**
 * The Worker: the cache, its admin API, and (as static assets) its admin UI.
 *
 *   turbo   ── cache token ──▶ /v8/artifacts/*  ──▶ Artifacts (R2)
 *   browser ── session ──────▶ /api/*           ──▶ Database (D1)
 *   browser ─────────────────▶ everything else  ──▶ the admin UI
 *
 * Uploads have two modes, chosen with `TURBO_CACHE_UPLOADS`:
 *
 * - `worker` (default): turbo PUTs to this Worker. Cloudflare caps the body at
 *   100 MB on Free and Pro zones. Artifact signatures are stored and returned.
 * - `presigned`: for clients run with `--preflight`. The preflight is answered
 *   with a presigned R2 URL, so the PUT goes straight to R2 (up to about
 *   5 GiB). R2 does not keep turbo's `x-artifact-tag` header, so signature
 *   verification cannot be used in this mode.
 */
import { CloudflareD1 } from "@alchemy.run/better-auth/CloudflareD1";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Api from "./api.ts";
import * as Auth from "./auth.ts";
import * as Cache from "./cache.ts";
import * as Db from "./db.ts";
import * as Email from "./email.ts";
import { fail } from "./http.ts";
import { Artifacts, Database, SetupToken } from "./resources.ts";
import * as Scopes from "./scopes.ts";
import * as Teams from "./teams.ts";
import * as Tokens from "./tokens.ts";

/** How turbo uploads: through the Worker, or straight to R2 with a presigned URL. */
export const Uploads = Config.String("TURBO_CACHE_UPLOADS").pipe(Config.withDefault("worker"));

/** Custom hostname to serve the cache on, e.g. `turbo.example.com`. Optional. */
export const Domain = Config.option(Config.String("TURBO_CACHE_DOMAIN"));

/** Email address of the first administrator, who signs in with the setup link. */
export const AdminEmail = Config.String("TURBO_CACHE_ADMIN_EMAIL");

/** Better Auth routes a browser may call. Everything else under `/api/auth` is closed. */
const isOpenAuthPath = (path: string) =>
  path === "/magic-link/verify" ||
  path.startsWith("/passkey/") ||
  ["/get-session", "/sign-out", "/revoke-other-sessions"].includes(path);

/**
 * Sent with every page of the admin UI. Scripts, styles and requests may only
 * come from the UI's own origin, and no other site may frame it.
 */
const ASSET_HEADERS = `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)
`;

export default class TurboCache extends Cloudflare.Worker<TurboCache>()(
  "TurboCache",
  Effect.gen(function* () {
    const domain = yield* Domain;
    return {
      main: import.meta.url,
      compatibility: { date: "2026-10-01", flags: ["nodejs_compat"] },
      observability: { enabled: true },
      // The admin UI, built by `pnpm build`. Paths the Worker answers itself come first.
      assets: {
        directory: decodeURIComponent(new URL("../ui/dist", import.meta.url).pathname),
        headers: ASSET_HEADERS,
        notFoundHandling: "single-page-application" as const,
        // `/cdn-cgi/*` is where `alchemy dev` serves the local R2 endpoint that
        // presigned uploads go to. Deployed, Cloudflare owns that path anyway.
        runWorkerFirst: ["/api/*", "/v8/*", "/cdn-cgi/*"],
      },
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
    const adminEmail = Api.parseEmail(yield* AdminEmail);
    if (adminEmail === undefined) {
      return yield* Effect.die(new Error("TURBO_CACHE_ADMIN_EMAIL must be an email address"));
    }

    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
    // Only presigned mode needs S3 credentials, so only it asks for the API token behind them.
    const presignPut =
      uploads === "presigned" ? yield* Cloudflare.R2.PresignPutObject(Artifacts) : undefined;
    const db = yield* Db.make;
    const tokens = Tokens.make(db);
    const scopes = Scopes.make(db);
    const teams = Teams.make(db);
    const auth = yield* Auth.make;
    const email = yield* Email.make;
    const setupToken = yield* (yield* SetupToken).text;
    const ownUrl = yield* Cloudflare.Worker.URL;

    const cache = Cache.make({ bucket, presignPut, tokens, teams });
    const api = Api.make({ db, auth, tokens, scopes, teams, email, setupToken, adminEmail });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://turbo-cache");

        if (url.pathname.startsWith("/v8/")) return yield* cache(request, url);

        if (url.pathname.startsWith("/api/")) {
          // Sessions, passkeys and sign-in links belong to one origin: the
          // Worker's own. A request that reached it under another hostname
          // (workers.dev next to a custom domain) gets nothing.
          const origin = new URL(yield* ownUrl).origin;
          if (request.headers["host"] !== new URL(origin).host) {
            return fail(421, "wrong_host", `The admin UI is served at ${origin}.`);
          }
          if (url.pathname.startsWith(`${Auth.AUTH_PATH}/`)) {
            return isOpenAuthPath(url.pathname.slice(Auth.AUTH_PATH.length))
              ? yield* auth.fetch
              : fail(404, "not_found", "No such route.");
          }
          return yield* api(request, url, origin);
        }

        return fail(404, "not_found", "No such route.");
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
      Layer.mergeAll(
        Cloudflare.R2.ReadWriteBucketBinding,
        Cloudflare.R2.PresignPutObjectToken,
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.Email.SendBinding,
        CloudflareD1(Database),
      ),
    ),
  ),
) {}
