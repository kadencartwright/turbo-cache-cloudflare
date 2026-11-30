/**
 * `TURBO_CACHE_UPLOADS=presigned`: a preflighted upload goes straight to R2
 * with a presigned URL, and downloads still come through the Worker.
 *
 * This runs against the local R2 S3 endpoint. It shows the Worker and turbo
 * agree; that real R2 accepts turbo's extra `x-artifact-*` headers on a
 * presigned PUT is only shown by a deployed run.
 */
process.env.TURBO_CACHE_UPLOADS = "presigned";

import * as Effect from "effect/Effect";
import { describe, expect } from "vitest";
import * as Harness from "./harness.ts";
import { bytes, call, payload } from "./harness.ts";
import * as Turbo from "./turbo.ts";

const { test, stack } = Harness.make("presigned");

const HASH = "fedcba9876543210";
const artifact = `/v8/artifacts/${HASH}`;
const preflight = { "access-control-request-method": "PUT" };

describe("preflight in presigned mode", () => {
  test(
    "sends an upload straight to R2, without the token",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const team = "direct";
      const response = yield* call(url, "OPTIONS", artifact, { token, team, headers: preflight });
      expect(response.status).toBe(200);
      const location = response.headers.get("location");
      expect(location).toContain("X-Amz-Signature=");
      expect(location).toContain(`${team}/${HASH}`);
      // turbo drops its bearer token when `authorization` is not allowed.
      expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).not.toContain(
        "authorization",
      );

      // The PUT turbo then sends: no token, its usual headers.
      const body = payload(2 * 1024 * 1024 + 5);
      const put = yield* Effect.promise(() =>
        fetch(location!, {
          method: "PUT",
          body,
          headers: {
            "content-type": "application/octet-stream",
            "user-agent": "turbo 2.0.0",
            "x-artifact-duration": "1500",
            "x-artifact-tag": "c2lnbmF0dXJl",
          },
        }),
      );
      expect(put.status).toBe(200);

      const get = yield* call(url, "GET", artifact, { token, team });
      expect(get.status).toBe(200);
      expect(yield* bytes(get)).toEqual(body);
      // R2 keeps neither header from a direct upload: no signature, no time saved.
      expect(get.headers.get("x-artifact-tag")).toBeNull();
      expect(get.headers.get("x-artifact-duration")).toBe("0");
    }),
  );

  test(
    "signs a URL for one artifact only",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const response = yield* call(url, "OPTIONS", artifact, {
        token,
        team: "scoped",
        headers: preflight,
      });
      const location = new URL(response.headers.get("location")!);
      location.pathname = location.pathname.replace(HASH, "0000000000000000");
      const put = yield* Effect.promise(() =>
        fetch(location, { method: "PUT", body: payload(16) }),
      );
      expect(put.status).toBe(403);
      const get = yield* call(url, "GET", "/v8/artifacts/0000000000000000", {
        token,
        team: "scoped",
      });
      expect(get.status).toBe(404);
    }),
  );

  test(
    "gives no upload URL to the read-only token or to no token",
    Effect.gen(function* () {
      const { url, readOnlyToken } = yield* stack;
      const readOnly = yield* call(url, "OPTIONS", artifact, {
        token: readOnlyToken,
        headers: preflight,
      });
      expect(readOnly.status).toBe(403);
      expect(readOnly.headers.get("location")).toBeNull();
      const anonymous = yield* call(url, "OPTIONS", artifact, { headers: preflight });
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get("location")).toBeNull();
    }),
  );

  test(
    "keeps downloads on the Worker, with the token",
    Effect.gen(function* () {
      const { url, readOnlyToken } = yield* stack;
      const response = yield* call(url, "OPTIONS", artifact, {
        token: readOnlyToken,
        headers: { "access-control-request-method": "GET" },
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
    "uploads with --preflight and restores the build",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const fx = yield* Turbo.fixture({ signature: false, input: "presigned" });
      const options = { url, token, team: "turbo-presigned", preflight: true };

      const first = yield* Turbo.build(fx, options);
      expect(first.output).toContain("cache miss");
      expect(first.code).toBe(0);

      yield* Turbo.clean(fx);
      const second = yield* Turbo.build(fx, options);
      expect(second.output).toContain("FULL TURBO");
      expect(yield* Turbo.built(fx)).toBe("built:presigned");
    }).pipe(Effect.scoped),
  );

  test(
    "still accepts an upload through the Worker from a client without --preflight",
    Effect.gen(function* () {
      const { url, readWriteToken: token } = yield* stack;
      const fx = yield* Turbo.fixture({ signature: true, input: "fallback" });
      const options = { url, token, team: "turbo-fallback", signatureKey: "the-signing-key" };

      expect((yield* Turbo.build(fx, options)).miss).toBe(true);
      yield* Turbo.clean(fx);
      const second = yield* Turbo.build(fx, options);
      expect(second.output).toContain("FULL TURBO");
    }).pipe(Effect.scoped),
  );
});
