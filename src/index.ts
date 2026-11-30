/**
 * A Turborepo remote cache on Cloudflare Workers and R2, as Alchemy
 * resources. Yield them in your own stack:
 *
 * ```typescript
 * import * as TurboCache from "turbo-cache-cloudflare";
 *
 * const cache = yield* TurboCache.outputs;
 * // cache.url, cache.setupUrl, cache.bucket, cache.database
 * ```
 *
 * or deploy `turbo-cache-cloudflare/stack` as it is.
 */
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Artifacts, Database, SetupToken } from "./resources.ts";
import TurboCache from "./worker.ts";

export * as Protocol from "./protocol.ts";
export { Artifacts, Database, RetentionDays, SetupToken } from "./resources.ts";
export { EmailFrom } from "./email.ts";
export { AdminEmail, Domain, Uploads } from "./worker.ts";
export { TurboCache };

/**
 * Declares the whole cache (Worker, bucket, database and setup token) in the
 * current stack and returns what you need to start using it.
 */
export const outputs = Effect.gen(function* () {
  const worker = yield* TurboCache;
  const bucket = yield* Artifacts;
  const database = yield* Database;
  const setup = yield* SetupToken;
  const url = worker.url.as<string>();
  return {
    /** `TURBO_API`, and where the admin UI is. */
    url,
    /**
     * Open this to sign in as the first administrator. The token is after the
     * `#`, so it is never sent to a server as part of a URL.
     */
    setupUrl: Output.all(url, setup.text).pipe(
      Output.map(([base, token]) => `${base}/setup#${Redacted.value(token)}`),
    ),
    bucket: bucket.bucketName,
    database: database.databaseName,
  };
});
