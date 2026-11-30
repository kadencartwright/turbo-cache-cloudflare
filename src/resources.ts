/**
 * What the cache is made of besides its Worker: the R2 bucket that holds the
 * artifacts, the D1 database that holds its users and their tokens, and the
 * setup token. Each is a plain Alchemy resource, so a stack can `yield*` it to
 * read its attributes or bind it into something else.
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
 * Users, sessions and passkeys (managed by Better Auth), plus the cache
 * tokens and the audit log (`migrations/`).
 */
export const Database = Cloudflare.D1.Database(
  "Database",
  Effect.sync(() => ({
    migrations: decodeURIComponent(new URL("../migrations", import.meta.url).pathname),
  })),
);

/**
 * Lets whoever can read the deploy output sign in as the first administrator.
 * It is the way in before anyone has a passkey, and the way back in if every
 * administrator loses theirs. Minted once per stage and kept in its state.
 */
export const SetupToken = Alchemy.Random("SetupToken");
