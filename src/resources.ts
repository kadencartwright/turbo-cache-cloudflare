/**
 * What the cache is made of besides its Worker: the R2 bucket that holds the
 * artifacts and the two bearer tokens that guard it. Each is a plain Alchemy
 * resource, so a stack can `yield*` it to read its attributes or bind it into
 * something else.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/** Days an artifact is kept. `TURBO_CACHE_RETENTION_DAYS`, 30 by default. */
export const RetentionDays = Config.Int("TURBO_CACHE_RETENTION_DAYS").pipe(Config.withDefault(30));

/**
 * The artifact store. Objects are keyed `{team}/{hash}` and deleted
 * `RetentionDays` after upload. That is age-based, not least-recently-used: an
 * artifact still in use is rebuilt and re-uploaded once per period.
 *
 * `forceDestroy` is on because every object is a cache entry: destroying the
 * stack may delete them all.
 */
export const Artifacts = Cloudflare.R2.Bucket(
  "Artifacts",
  Effect.gen(function* () {
    // Only the deploy reads this; the Worker never needs it, and must not fail to start over it.
    const days = yield* RetentionDays.pipe(Effect.orElseSucceed(() => 30));
    return {
      forceDestroy: true,
      lifecycleRules: [
        {
          id: "expire-artifacts",
          deleteObjectsTransition: { condition: { type: "Age" as const, maxAge: days * 86_400 } },
        },
        {
          id: "abort-stale-uploads",
          abortMultipartUploadsTransition: { condition: { type: "Age" as const, maxAge: 86_400 } },
        },
      ],
    };
  }),
);

/**
 * Token that may read and write artifacts. Give it only to CI on branches you
 * trust: whoever holds it can put a build output in front of everyone else.
 * Minted once per stage and kept in the stage's state.
 */
export const ReadWriteToken = Alchemy.Random("ReadWriteToken");

/** Token that may only read artifacts: for laptops and untrusted pull requests. */
export const ReadOnlyToken = Alchemy.Random("ReadOnlyToken");
