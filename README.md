# turbo-cache-cloudflare

A self-hosted [Turborepo remote cache](https://turborepo.com/docs/core-concepts/remote-caching) that runs entirely in your own Cloudflare account: one Worker in front of one R2 bucket. It is an [Alchemy](https://alchemy.run) stack written in [Effect](https://effect.website), so you can deploy it as it is or yield it inside a stack of your own.

```
turbo ── Bearer token ──▶ TurboCache (Worker) ──▶ Artifacts (R2 bucket)
```

- Artifacts are streamed between turbo and R2, never buffered in the Worker.
- Two tokens per stage: one that can read and write, one that can only read.
- Turbo's artifact signatures are stored and returned, so `remoteCache.signature` works.
- Artifacts expire after 30 days (configurable) through an R2 lifecycle rule.
- Optional presigned uploads straight to R2 for artifacts over Cloudflare's 100 MB request limit.

> **Status:** the test suite runs the cache in local emulators (workerd and a local R2) and drives it with the real `turbo` binary. It has not yet been deployed to a real Cloudflare account by its author. See [What is verified](#what-is-verified).

## Deploy it

You need Node.js 24+, pnpm, and a Cloudflare account.

```sh
git clone https://github.com/kadencartwright/turbo-cache-cloudflare
cd turbo-cache-cloudflare
pnpm install
pnpm alchemy profile edit --add Cloudflare   # once: sign in to Cloudflare
pnpm alchemy deploy --stage prod
```

The deploy prints what a client needs:

```
url:            https://<your-worker>.workers.dev
readWriteToken: …
readOnlyToken:  …
bucket:         …
```

`pnpm alchemy destroy --stage prod` removes everything, including the cached artifacts.

## Point turbo at it

```sh
export TURBO_API=https://<your-worker>.workers.dev
export TURBO_TEAM=my-team        # any name; artifacts are kept apart per team
export TURBO_TOKEN=<readWriteToken or readOnlyToken>
turbo run build
```

No `turbo login` or `turbo link` is needed when these are set.

Which token goes where matters, because anyone who can write to the cache can put a build output in front of everyone who reads from it:

| Where | Token | Extra |
|---|---|---|
| CI on branches you trust | `readWriteToken` | |
| Laptops, pull requests from forks | `readOnlyToken` | `TURBO_REMOTE_CACHE_READ_ONLY=true`, so turbo does not try to upload |

A read-only client that does try to upload gets a 403; turbo warns and the build carries on.

### Sign artifacts

Signing makes turbo verify each downloaded artifact with a key the cache never sees, so a leaked token alone cannot poison the cache. In `turbo.json`:

```json
{ "remoteCache": { "signature": true } }
```

and set the same `TURBO_REMOTE_CACHE_SIGNATURE_KEY` on every client that should trust each other's artifacts.

## Use it in your own stack

Add the package (it ships TypeScript source, like Alchemy itself):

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
    // cache.url, cache.readWriteToken, cache.readOnlyToken, cache.bucket
    return { turboApi: cache.url };
  }),
);
```

`TurboCache.outputs` declares the Worker, the bucket and both tokens. The pieces are exported too, when you want to wire them yourself:

| Export | What it is |
|---|---|
| `TurboCache` | The Worker (`Cloudflare.Worker`) |
| `Artifacts` | The R2 bucket |
| `ReadWriteToken`, `ReadOnlyToken` | `Alchemy.Random` resources; `.text` is a `Redacted<string>` |
| `Protocol` | The cache protocol as pure functions |

## Configuration

Read from the environment (or your stack's secret provider) at deploy time:

| Variable | Default | Meaning |
|---|---|---|
| `TURBO_CACHE_RETENTION_DAYS` | `30` | Days after upload before an artifact is deleted |
| `TURBO_CACHE_UPLOADS` | `worker` | `worker` or `presigned`, see below |
| `TURBO_CACHE_DOMAIN` | none | Custom hostname, e.g. `turbo.example.com`, in a zone on your account |

Retention is by age, not by last use: an artifact that is still being hit is rebuilt and uploaded again once per period.

The tokens are generated on the first deploy of a stage and kept in its state. Each stage has its own.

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
- **An extra token.** The Worker needs R2 S3 credentials to sign URLs, so Alchemy creates an API token scoped to writing this bucket. Your Cloudflare login must be allowed to create API tokens.

Clients that do not send a preflight keep uploading through the Worker in either mode.

## Protocol

Everything is under `/v8/artifacts` and needs `Authorization: Bearer <token>`. `teamId` or `slug` in the query string selects the team.

| Request | Behaviour |
|---|---|
| `GET /status` | `{"status":"enabled"}` |
| `HEAD /:hash` | 200 or 404 |
| `GET /:hash` | The artifact, with `x-artifact-duration` and `x-artifact-tag` |
| `PUT /:hash` | Stores the artifact; 202 (write token only) |
| `POST /` | `{hashes:[…]}` → size and duration for each, or `null` |
| `POST /events` | Accepted and discarded |
| `OPTIONS /:hash` | Preflight, see [Large artifacts](#large-artifacts) |

## Development

```sh
pnpm test        # typecheck, unit tests, integration tests
pnpm dev         # run the cache locally in emulators; no Cloudflare account needed
```

The integration tests need no Cloudflare account. They deploy the stack to local emulators, exercise every route over HTTP, and then run `turbo run build` in a throwaway monorepo with local caching turned off, so a cache hit can only have come from the cache under test.

## What is verified

By the test suite, locally:

- Every route, both tokens, team separation, and refusal of malformed requests.
- Real turbo: miss, upload, then hit with the build output restored.
- Signed artifacts: a hit with the right key, and no hit with a different key.
- Presigned mode: real turbo with `--preflight` uploading through the presigned URL.
- Installed as a dependency of another project, the stack deploys and answers.

Not yet verified:

- A deploy to a real Cloudflare account.
- That real R2 accepts turbo's extra `x-artifact-*` headers on a presigned PUT. The local R2 endpoint does.
- The R2 lifecycle rule and the custom domain option, which the emulators do not exercise.

## License

MIT
