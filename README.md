# turbo-cache-cloudflare

A self-hosted [Turborepo remote cache](https://turborepo.com/docs/core-concepts/remote-caching) that runs entirely in your own Cloudflare account: one Worker, one R2 bucket and one D1 database. It comes with an admin UI for managing users and their cache tokens, with sign-in by passkey and magic link. It is an [Alchemy](https://alchemy.run) stack written in [Effect](https://effect.website), so you can deploy it as it is or yield it inside a stack of your own.

```
turbo   ── cache token ──▶ /v8/artifacts/*  ──▶ Artifacts (R2)
browser ── session ──────▶ /api/*           ──▶ Database (D1)
browser ─────────────────▶ everything else  ──▶ the admin UI
```

- Artifacts are streamed between turbo and R2, never buffered in the Worker.
- Every cache token belongs to a user, allows reading or writing, can be limited to teams, can expire, and can be revoked on its own.
- Teams are created by administrators and are the only names the cache serves; each user can be limited to some of them.
- Users have one of three roles, are invited by an administrator, and can be disabled or deleted.
- Sign-in is by passkey or magic link. There are no passwords and no self-service sign-up.
- Turbo's artifact signatures are stored and returned, so `remoteCache.signature` works.
- Artifacts expire after 30 days (configurable) through an R2 lifecycle rule.
- Optional presigned uploads straight to R2 for artifacts over Cloudflare's 100 MB request limit.

> **Status:** the test suite runs everything in local emulators (workerd, a local R2 and a local D1) and drives it with the real `turbo` binary and a real browser. It has not yet been deployed to a real Cloudflare account by its author. See [What is verified](#what-is-verified).

## Deploy it

You need Node.js 24+, pnpm, and a Cloudflare account.

```sh
git clone https://github.com/kadencartwright/turbo-cache-cloudflare
cd turbo-cache-cloudflare
pnpm install
pnpm alchemy profile edit --add Cloudflare   # once: sign in to Cloudflare
TURBO_CACHE_ADMIN_EMAIL=you@example.com pnpm run deploy --stage prod
```

The deploy prints:

```
url:      https://<your-worker>.workers.dev
setupUrl: https://<your-worker>.workers.dev/setup#…
bucket:   …
database: …
```

Open `setupUrl`. It signs you in as the first administrator (the address in `TURBO_CACHE_ADMIN_EMAIL`). Then:

1. Go to **Account** and add a passkey, so you can sign in again without the link.
2. Go to **Teams** and create a team. The cache refuses every request until one exists.
3. Go to **My tokens** and create a token for each machine or CI job.
4. Go to **Users** to invite other people.

Keep `setupUrl` private. It is the way back in if every administrator loses their passkey, and it also restores the first administrator if they were demoted or disabled. Anyone who can read the deploy output or the stage's state can use it.

`pnpm alchemy destroy --stage prod` removes everything, including cached artifacts, users and tokens.

## Point turbo at it

```sh
export TURBO_API=https://<your-worker>.workers.dev
export TURBO_TEAM=web            # a team created in the admin UI
export TURBO_TOKEN=tcc_…         # a token from the admin UI
turbo run build
```

No `turbo login` or `turbo link` is needed when these are set. A client with a read token should also set `TURBO_REMOTE_CACHE_READ_ONLY=true`, so turbo does not try to upload. If it does try, it gets a 403; turbo warns and the build carries on.

### Sign artifacts

Signing makes turbo verify each downloaded artifact with a key the cache never sees, so a leaked write token alone cannot poison the cache. In `turbo.json`:

```json
{ "remoteCache": { "signature": true } }
```

and set the same `TURBO_REMOTE_CACHE_SIGNATURE_KEY` on every client that should trust each other's artifacts.

## Users, roles and tokens

| Role | Can do |
|---|---|
| Reader | Download artifacts, with read tokens of their own |
| Writer | Also upload artifacts, with write tokens of their own |
| Administrator | Also invite, change, disable and delete users, see and revoke every token, and read the audit log |

- **Inviting:** an administrator enters an email address and a role. The cache makes a one-time sign-in link, valid for an hour. If email is configured it is sent to them; either way the administrator is shown the link and can pass it on.
- **Tokens:** a token's secret is shown once, when it is created. Only its SHA-256 is stored.
- **A token stops working immediately** when it is revoked, when it expires, or when its owner is disabled or deleted.
- **A token never allows more than its owner's role.** Changing a writer to a reader makes their write tokens read-only until the role is changed back.
- **Disabling** a user ends their sessions and suspends their tokens. Enabling them restores the tokens; they need a new sign-in link.
- **Lock-out protection:** administrators cannot change their own role, disable themselves or delete themselves, so there is always at least one.
- **Audit log:** invitations, role changes, disabling, deleting, token creation and revocation, and use of the setup link are recorded with who did them.

### Teams

A team is a name builds share as `TURBO_TEAM`: builds with the same team share a cache, and teams never see each other's artifacts. The cache only serves teams an administrator has created, under **Teams** in the admin UI.

- **Unknown teams are refused.** A request for a name that is not a team gets a 403, so a typo cannot quietly open a cache of its own. A fresh install has no teams and serves nothing until one is created.
- **No `TURBO_TEAM` means the team `default`.** Create a team with that name if you want builds without a team to work.
- **Per user.** An administrator can limit a user to some teams, when inviting them or later with the **Teams** button on their row. Every token of theirs then works only for those teams. A user with no limit may use every team.
- **Per token.** A token can be limited to some of its owner's teams, never to more.
- **Only existing teams can be assigned**, to users or to tokens. In the UI they are ticked from a list, not typed.

All of this is checked on every cache request, so changes apply to existing tokens on the next request.

Deleting a team refuses its requests from then on. It does not erase its artifacts, which stay until they expire, and users or tokens limited to it keep its name, which now matches nothing. They are not widened to other teams. Creating a team of the same name again brings all of that back.

## Sign-in

- **Passkeys** are the normal way in. Each user adds their own under **Account** and can have several.
- **Magic links** are for the first sign-in and for when a passkey is lost. They work once and expire after an hour.
- **Email is optional.** Without it, sign-in links are only ever handed to an administrator, who passes them on. With `TURBO_CACHE_EMAIL_FROM` set, invitations are emailed and the sign-in page offers "Email me a sign-in link". That page answers the same way whether or not the address has an account, and sends at most one email a minute to an address.

Email goes through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/), so the sender's domain must be set up for sending in your Cloudflare account.

The admin UI and its API answer only on the Worker's own hostname. If you set a custom domain, sign in there, not on `workers.dev`: passkeys are bound to the hostname they were created on.

## Use it in your own stack

```sh
pnpm add github:kadencartwright/turbo-cache-cloudflare
```

```typescript
// alchemy.run.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as TurboCache from "turbo-cache-cloudflare";

export default Alchemy.Stack(
  "Platform",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const cache = yield* TurboCache.outputs;
    // cache.url, cache.setupUrl, cache.bucket, cache.database
    return { turboApi: cache.url, turboSetup: cache.setupUrl };
  }),
);
```

`TurboCache.outputs` declares the Worker, the bucket, the database and the setup token. The pieces are exported too:

| Export | What it is |
|---|---|
| `TurboCache` | The Worker (`Cloudflare.Worker`) |
| `Artifacts` | The R2 bucket |
| `Database` | The D1 database |
| `SetupToken` | `Alchemy.Random`; `.text` is a `Redacted<string>` |
| `Protocol` | The cache protocol as pure functions |

The admin UI is served from `ui/dist`, which `pnpm build` produces. Build it before deploying from a checkout or a dependency that does not contain it.

## Configuration

Read from the environment (or your stack's secret provider) at deploy time:

| Variable | Default | Meaning |
|---|---|---|
| `TURBO_CACHE_ADMIN_EMAIL` | required | Email address of the first administrator |
| `TURBO_CACHE_EMAIL_FROM` | none | Address sign-in links are sent from; turns on email |
| `TURBO_CACHE_RETENTION_DAYS` | `30` | Days after upload before an artifact is deleted |
| `TURBO_CACHE_UPLOADS` | `worker` | `worker` or `presigned`, see below |
| `TURBO_CACHE_DOMAIN` | none | Custom hostname, e.g. `turbo.example.com`, in a zone on your account |

Retention is by age, not by last use: an artifact that is still being hit is rebuilt and uploaded again once per period.

## Large artifacts

Cloudflare rejects request bodies over 100 MB on Free and Pro zones (200 MB on Business) before a Worker sees them. Downloads have no such limit. An upload that is too large fails with a warning in turbo; the build still passes, and that task is simply never cached remotely.

Most artifacts are nowhere near the limit. To check yours, run a build and look at the largest local ones:

```sh
ls -lS .turbo/cache/*.tar.zst | head
```

If something is over, first see whether the task's `outputs` include things that should not be cached (`.next/cache`, for example). If you do need large artifacts, set `TURBO_CACHE_UPLOADS=presigned`, redeploy, and run turbo with `--preflight` (or `TURBO_PREFLIGHT=true`):

1. turbo sends an `OPTIONS` preflight with its token.
2. The Worker checks the token and answers with a presigned R2 URL for that one artifact, valid for five minutes.
3. turbo uploads straight to R2, up to about 5 GiB, without its token.

This has two costs:

- **No signatures.** R2 does not keep turbo's `x-artifact-tag` header on a direct upload, so `remoteCache.signature` cannot be used with presigned uploads. The time-saved figure is lost for the same reason.
- **An extra API token.** The Worker needs R2 S3 credentials to sign URLs, so Alchemy creates an API token scoped to writing this bucket. Your Cloudflare login must be allowed to create API tokens.

Clients that do not send a preflight keep uploading through the Worker in either mode.

## Cache protocol

Everything is under `/v8/artifacts` and needs `Authorization: Bearer <token>`. `teamId` or `slug` in the query string selects the team, which must exist.

| Request | Behaviour |
|---|---|
| `GET /status` | `{"status":"enabled"}` |
| `HEAD /:hash` | 200 or 404 |
| `GET /:hash` | The artifact, with `x-artifact-duration` and `x-artifact-tag` |
| `PUT /:hash` | Stores the artifact; 202 (write tokens only) |
| `POST /` | `{hashes:[…]}` → size and duration for each, or `null` |
| `POST /events` | Accepted and discarded |
| `OPTIONS /:hash` | Preflight, see [Large artifacts](#large-artifacts) |

Each cache request looks its token up in D1. Nothing is cached in the Worker, which is why revoking takes effect on the next request.

## Development

```sh
pnpm test                                        # typecheck, build the UI, run every suite
TURBO_CACHE_ADMIN_EMAIL=you@example.com pnpm dev # run it locally; no Cloudflare account needed
```

The browser tests need Chromium once: `pnpm exec playwright-core install chromium`.

| Suite | What it covers |
|---|---|
| `test/protocol.test.ts` | The cache protocol as pure functions |
| `test/cache.test.ts` | Every cache route over HTTP, and real `turbo` builds, signed and unsigned |
| `test/presigned.test.ts` | Presigned upload mode, including real `turbo --preflight` |
| `test/admin.test.ts` | Sign-in, roles, tokens, user management and the audit log over HTTP |
| `test/email.test.ts` | The same with email configured |
| `test/browser.test.ts` | The admin UI in headless Chromium, with a virtual passkey authenticator |

The source is laid out by concern:

| Path | What it holds |
|---|---|
| `src/worker.ts` | The Worker: routing between cache, API and UI |
| `src/cache.ts`, `src/protocol.ts` | The cache protocol |
| `src/auth.ts` | Passkeys, magic links and users, on Better Auth |
| `src/tokens.ts`, `src/roles.ts` | Cache tokens and what each role allows |
| `src/teams.ts`, `src/scopes.ts` | The teams the cache serves, and which of them each user may use |
| `src/api.ts` | The admin API |
| `src/resources.ts` | The bucket, database and setup token |
| `migrations/` | The tokens, audit, user-teams and teams tables |
| `ui/` | The admin UI, a Foldkit app |

## What is verified

By the test suite, locally:

- Every cache route, team separation, and refusal of malformed requests.
- Real turbo: miss, upload, then hit with the build output restored; signed artifacts accepted with the right key and rejected with another.
- Presigned mode: real turbo with `--preflight` uploading through the presigned URL.
- Tokens: created, limited to teams, revoked, and narrowed or suspended with their owner.
- Users: invited, role changed, disabled, enabled, signed out and deleted, with the lock-out protections.
- Passkeys: enrolled and used to sign in, in a real browser with a virtual authenticator.
- The admin UI under its content security policy, with no console errors.

Not yet verified:

- A deploy to a real Cloudflare account.
- Email delivery. The local emulator accepts messages without sending them.
- Passkeys with a physical authenticator and on a real hostname.
- That real R2 accepts turbo's extra `x-artifact-*` headers on a presigned PUT. The local R2 endpoint does.
- The R2 lifecycle rule and the custom domain option, which the emulators do not exercise.

## License

MIT
