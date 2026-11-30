/**
 * The protocol over HTTP against the locally emulated cache, in the default
 * `worker` upload mode.
 */
import * as Effect from "effect/Effect";
import { describe, expect } from "vitest";
import * as Harness from "./harness.ts";
import { bytes, call, jsonOf, payload } from "./harness.ts";
import * as Turbo from "./turbo.ts";

const { test, stack } = Harness.make("worker");

const HASH = "0123456789abcdef";
const artifact = `/v8/artifacts/${HASH}`;

describe("authentication", () => {
  test(
    "refuses a request without one of the stage's tokens",
    Effect.gen(function* () {
      const { url, readWriteToken } = yield* stack;
      for (const token of [undefined, "wrong", `${readWriteToken}x`, readWriteToken.slice(1)]) {
        const status = yield* call(url, "GET", "/v8/artifacts/status", { token });
        expect(status.status).toBe(401);
        const put = yield* call(url, "PUT", artifact, { token, body: payload(8) });
        expect(put.status).toBe(401);
      }
    }),
  );

  test(
    "reports the cache as enabled to either token",
    Effect.gen(function* () {
      const { url, readWriteToken, readOnlyToken } = yield* stack;
      expect(readWriteToken).not.toBe(readOnlyToken);
      for (const token of [readWriteToken, readOnlyToken]) {
        const response = yield* call(url, "GET", "/v8/artifacts/status", { token });
        expect(response.status).toBe(200);
        expect(yield* jsonOf(response)).toEqual({ status: "enabled" });
      }
    }),
  );

  test(
    "lets the read-only token read but not write",
    Effect.gen(function* () {
      const { url, readWriteToken, readOnlyToken } = yield* stack;
      const team = "readonly";
      const denied = yield* call(url, "PUT", artifact, {
        token: readOnlyToken,
        team,
        body: payload(64),
      });
      expect(denied.status).toBe(403);
      const missing = yield* call(url, "HEAD", artifact, { token: readWriteToken, team });
      expect(missing.status).toBe(404);

      const put = yield* call(url, "PUT", artifact, {
        token: readWriteToken,
        team,
        body: payload(64),
      });
      expect(put.status).toBe(202);
      const get = yield* call(url, "GET", artifact, { token: readOnlyToken, team });
      expect(get.status).toBe(200);
      expect(yield* bytes(get)).toEqual(payload(64));
    }),
  );
});

describe("artifacts", () => {
  test(
    "stores an upload and returns it with its duration and signature tag",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const team = "roundtrip";
      const body = payload(3 * 1024 * 1024 + 17);

      const before = yield* call(url, "GET", artifact, { token, team });
      expect(before.status).toBe(404);

      const put = yield* call(url, "PUT", artifact, {
        token,
        team,
        body,
        headers: {
          "content-type": "application/octet-stream",
          "x-artifact-duration": "4321",
          "x-artifact-tag": "c2lnbmF0dXJl",
        },
      });
      expect(put.status).toBe(202);
      expect(yield* jsonOf(put)).toEqual({ urls: [`${team}/${HASH}`] });

      const head = yield* call(url, "HEAD", artifact, { token, team });
      expect(head.status).toBe(200);
      expect(head.headers.get("x-artifact-duration")).toBe("4321");

      const get = yield* call(url, "GET", artifact, { token, team });
      expect(get.status).toBe(200);
      expect(get.headers.get("content-type")).toBe("application/octet-stream");
      expect(get.headers.get("content-length")).toBe(String(body.length));
      expect(get.headers.get("x-artifact-duration")).toBe("4321");
      expect(get.headers.get("x-artifact-tag")).toBe("c2lnbmF0dXJl");
      expect(yield* bytes(get)).toEqual(body);
    }),
  );

  test(
    "keeps teams apart",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      yield* call(url, "PUT", artifact, { token, team: "team-a", body: payload(32, 1) });
      yield* call(url, "PUT", artifact, { token, team: "team-b", body: payload(32, 2) });

      const a = yield* call(url, "GET", artifact, { token, team: "team-a" });
      const b = yield* call(url, "GET", artifact, { token, team: "team-b" });
      expect(yield* bytes(a)).toEqual(payload(32, 1));
      expect(yield* bytes(b)).toEqual(payload(32, 2));
      const other = yield* call(url, "GET", artifact, { token, team: "team-c" });
      expect(other.status).toBe(404);
      const bad = yield* call(url, "GET", `${artifact}?slug=a%2Fb`, { token });
      expect(bad.status).toBe(400);
    }),
  );

  test(
    "answers which hashes exist",
    Effect.gen(function* () {
      const { url, readWriteToken: token, readOnlyToken } = yield* stack;
      const team = "query";
      yield* call(url, "PUT", artifact, {
        token,
        team,
        body: payload(100),
        headers: { "x-artifact-duration": "77" },
      });

      const response = yield* call(url, "POST", "/v8/artifacts", {
        token: readOnlyToken,
        team,
        body: JSON.stringify({ hashes: [HASH, "ffffffffffffffff"] }),
        headers: { "content-type": "application/json" },
      });
      expect(response.status).toBe(200);
      expect(yield* jsonOf(response)).toEqual({
        [HASH]: { size: 100, taskDurationMs: 77 },
        ffffffffffffffff: null,
      });

      const malformed = yield* call(url, "POST", "/v8/artifacts", {
        token,
        team,
        body: JSON.stringify({ hashes: ["../etc"] }),
      });
      expect(malformed.status).toBe(400);
    }),
  );

  test(
    "accepts analytics events and refuses unknown routes and methods",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const events = yield* call(url, "POST", "/v8/artifacts/events", {
        token,
        body: JSON.stringify([{ event: "HIT", hash: HASH, source: "REMOTE" }]),
      });
      expect(events.status).toBe(200);

      expect((yield* call(url, "GET", "/v8/user", { token })).status).toBe(404);
      expect((yield* call(url, "GET", "/api/nope", { token })).status).toBe(401);
      // Anything else is the admin UI, which a cache token gets nothing from.
      const page = yield* call(url, "GET", "/v2/user", { token });
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect((yield* call(url, "GET", "/v8/artifacts/a.b", { token })).status).toBe(404);
      expect((yield* call(url, "DELETE", artifact, { token })).status).toBe(405);
    }),
  );
});

describe("preflight in worker mode", () => {
  test(
    "keeps the upload on the Worker, with its token",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const response = yield* call(url, "OPTIONS", artifact, {
        token,
        headers: { "access-control-request-method": "PUT" },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
        "authorization",
      );
    }),
  );
});

describe("turbo", () => {
  test(
    "restores a signed build from the cache",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const fx = yield* Turbo.fixture({ signature: true, input: "signed" });
      const options = { url, token, team: "turbo-signed", signatureKey: "the-signing-key" };

      const first = yield* Turbo.build(fx, options);
      expect(first.output).toContain("cache miss");
      expect(first.code).toBe(0);
      expect(yield* Turbo.built(fx)).toBe("built:signed");

      yield* Turbo.clean(fx);
      const second = yield* Turbo.build(fx, options);
      expect(second.output).toContain("cache hit");
      expect(second.output).toContain("FULL TURBO");
      expect(yield* Turbo.built(fx)).toBe("built:signed");

      // A client with another key does not trust the stored artifact, which
      // shows the tag was stored, returned, and is what turbo verifies.
      yield* Turbo.clean(fx);
      const other = yield* Turbo.build(fx, { ...options, signatureKey: "another-key" });
      expect(other.hit).toBe(false);
      expect(other.code).toBe(0);
    }).pipe(Effect.scoped),
  );

  test(
    "serves hits to a read-only client, whose uploads are refused without failing its build",
    Effect.gen(function* () {
      const { url, readWriteToken, readOnlyToken } = yield* stack;
      const team = "turbo-readonly";
      const fx = yield* Turbo.fixture({ signature: false, input: "one" });

      // Nothing cached yet: the read-only client builds, and its upload is refused.
      const refused = yield* Turbo.build(fx, { url, token: readOnlyToken, team });
      expect(refused.code).toBe(0);
      expect(refused.miss).toBe(true);
      yield* Turbo.clean(fx);
      const still = yield* Turbo.build(fx, { url, token: readOnlyToken, team });
      expect(still.miss).toBe(true);

      // Trusted CI fills the cache; the read-only client then gets the hit.
      yield* Turbo.clean(fx);
      const ci = yield* Turbo.build(fx, { url, token: readWriteToken, team });
      expect(ci.miss).toBe(true);
      yield* Turbo.clean(fx);
      const hit = yield* Turbo.build(fx, { url, token: readOnlyToken, team });
      expect(hit.output).toContain("FULL TURBO");
      expect(yield* Turbo.built(fx)).toBe("built:one");
    }).pipe(Effect.scoped),
  );

  test(
    "works with --preflight while uploads stay on the Worker",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const fx = yield* Turbo.fixture({ signature: true, input: "preflight" });
      const options = {
        url,
        token,
        team: "turbo-preflight",
        signatureKey: "the-signing-key",
        preflight: true,
      };
      expect((yield* Turbo.build(fx, options)).miss).toBe(true);
      yield* Turbo.clean(fx);
      const second = yield* Turbo.build(fx, options);
      expect(second.output).toContain("FULL TURBO");
      expect(yield* Turbo.built(fx)).toBe("built:preflight");
    }).pipe(Effect.scoped),
  );
});
