/**
 * With `TURBO_CACHE_EMAIL_FROM` set, the cache binds Cloudflare Email Service
 * and offers emailed sign-in links. The local emulator accepts the message
 * without delivering it, so this shows the wiring, not delivery.
 */
process.env.TURBO_CACHE_EMAIL_FROM = "cache@example.com";

import * as Effect from "effect/Effect";
import { describe, expect } from "vitest";
import * as Harness from "./harness.ts";
import { ADMIN_EMAIL, api, jsonOf, signIn } from "./harness.ts";

const { test, stack } = Harness.make("email");

describe("with email configured", () => {
  test(
    "offers emailed sign-in links",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      expect(yield* jsonOf(yield* api({ url }, "GET", "/api/config"))).toEqual({ emailEnabled: true });
      expect(yield* jsonOf(yield* api(admin, "GET", "/api/me"))).toMatchObject({ emailEnabled: true });
    }),
  );

  test(
    "emails an invitation and still hands the link to the administrator",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const response = yield* api(admin, "POST", "/api/users", { email: "mailed@example.com" });
      expect(response.status).toBe(201);
      const body = yield* jsonOf<{ link: string; emailed: boolean }>(response);
      expect(body.emailed).toBe(true);
      const session = yield* signIn(url, body.link);
      expect((yield* api(session, "GET", "/api/me")).status).toBe(200);
    }),
  );

  test(
    "answers a request for a link the same way for anyone, and limits how often it emails",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const ask = (email: string) =>
        api({ url }, "POST", "/api/sign-in/link", { email }).pipe(Effect.flatMap((r) => jsonOf(r)));
      const known = yield* ask(ADMIN_EMAIL);
      expect(known).toEqual({ ok: true, emailEnabled: true });
      expect(yield* ask(ADMIN_EMAIL)).toEqual(known);
      expect(yield* ask("nobody@example.com")).toEqual(known);

      const { events } = yield* jsonOf<{ events: { action: string; target: string | null }[] }>(
        yield* api(admin, "GET", "/api/audit"),
      );
      // Two requests in a minute for one address send one email; an unknown address sends none.
      expect(events.filter((e) => e.action === "link.emailed").map((e) => e.target)).toEqual([
        ADMIN_EMAIL,
      ]);
    }),
  );
});
