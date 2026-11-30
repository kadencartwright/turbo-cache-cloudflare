/**
 * A Turborepo remote cache on Cloudflare Workers and R2, as Alchemy
 * resources. Yield them in your own stack:
 *
 * ```typescript
 * import * as TurboCache from "turbo-cache-cloudflare";
 *
 * const cache = yield* TurboCache.outputs;
 * // cache.url, cache.readWriteToken, cache.readOnlyToken, cache.bucket
 * ```
 *
 * or deploy `turbo-cache-cloudflare/stack` as it is.
 */
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Artifacts, ReadOnlyToken, ReadWriteToken } from "./resources.ts";
import TurboCache from "./worker.ts";

export * as Protocol from "./protocol.ts";
export { Artifacts, ReadOnlyToken, ReadWriteToken, RetentionDays } from "./resources.ts";
export { Domain, Uploads } from "./worker.ts";
export { TurboCache };

/**
 * Declares the whole cache (Worker, bucket and tokens) in the current stack
 * and returns what a client needs to use it. The tokens are returned in the
 * clear so a stack can print them or hand them to a CI secret resource.
 */
export const outputs = Effect.gen(function* () {
  const worker = yield* TurboCache;
  const bucket = yield* Artifacts;
  const readWrite = yield* ReadWriteToken;
  const readOnly = yield* ReadOnlyToken;
  return {
    /** `TURBO_API` */
    url: worker.url.as<string>(),
    /** `TURBO_TOKEN` for trusted CI. */
    readWriteToken: readWrite.text.pipe(Output.map(Redacted.value)),
    /** `TURBO_TOKEN` for everyone else. */
    readOnlyToken: readOnly.text.pipe(Output.map(Redacted.value)),
    bucket: bucket.bucketName,
  };
});
