/**
 * User management and the admin API, against the locally emulated cache.
 * Email is not configured here, so sign-in links come back to the
 * administrator who asked for them.
 */
import { request as httpRequest } from "node:http";
import * as Effect from "effect/Effect";
import { describe, expect } from "vitest";
import * as Harness from "./harness.ts";
import { ADMIN_EMAIL, api, call, createTeam, createToken, jsonOf, payload, signIn, TEAMS } from "./harness.ts";

const { test, stack } = Harness.make("admin");

const artifact = "/v8/artifacts/aaaaaaaaaaaaaaaa";

interface UserBody {
  user: { id: string; email: string; role: string; disabled: boolean };
  link?: string;
  emailed: boolean;
}

/** Invites a user and signs in as them. */
const invite = (admin: Harness.Session, email: string, role: string) =>
  Effect.gen(function* () {
    const response = yield* api(admin, "POST", "/api/users", { email, role, name: "Test User" });
    expect(response.status).toBe(201);
    const body = yield* jsonOf<UserBody>(response);
    expect(body.emailed).toBe(false);
    const session = yield* signIn(admin.url, body.link!);
    return { ...body.user, link: body.link!, session };
  });

const status = (response: Response) => response.status;

describe("signing in", () => {
  test(
    "lets the setup token sign in the first administrator, and nothing else",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const me = yield* api(admin, "GET", "/api/me");
      expect(me.status).toBe(200);
      expect(yield* jsonOf(me)).toMatchObject({
        user: { email: ADMIN_EMAIL, role: "admin", disabled: false },
        emailEnabled: false,
      });

      const wrong = yield* api({ url }, "POST", "/api/setup", { token: "not-the-token" });
      expect(wrong.status).toBe(403);
      const empty = yield* api({ url }, "POST", "/api/setup", {});
      expect(empty.status).toBe(403);
    }),
  );

  test(
    "refuses the API to anyone not signed in",
    Effect.gen(function* () {
      const { url } = yield* stack;
      for (const path of ["/api/me", "/api/tokens", "/api/users", "/api/audit"]) {
        expect(status(yield* api({ url }, "GET", path)), path).toBe(401);
      }
      expect(status(yield* api({ url, cookie: "x=y" } as Harness.Session, "GET", "/api/me"))).toBe(
        401,
      );
    }),
  );

  test(
    "refuses a state-changing request from another origin",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      const forged = yield* api(admin, "POST", "/api/tokens", { name: "x", access: "read" }, {
        origin: "https://evil.example",
      });
      expect(forged.status).toBe(403);
    }),
  );

  test(
    "makes a sign-in link that works once",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      const user = yield* invite(admin, "once@example.com", "reader");
      const me = yield* api(user.session, "GET", "/api/me");
      expect(yield* jsonOf(me)).toMatchObject({ user: { email: "once@example.com", role: "reader" } });

      const again = yield* Effect.promise(() => fetch(user.link, { redirect: "manual" }));
      expect(again.headers.getSetCookie().some((c) => c.includes("session_token="))).toBe(false);
    }),
  );

  test(
    "does not say whether an address belongs to someone",
    Effect.gen(function* () {
      const { url } = yield* stack;
      const known = yield* api({ url }, "POST", "/api/sign-in/link", { email: ADMIN_EMAIL });
      const unknown = yield* api({ url }, "POST", "/api/sign-in/link", { email: "nobody@example.com" });
      expect(known.status).toBe(200);
      expect(yield* jsonOf(known)).toEqual(yield* jsonOf(unknown));
    }),
  );

  test(
    "keeps Better Auth's other doors closed",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      for (const [method, path, body] of [
        ["POST", "/api/auth/sign-in/magic-link", { email: ADMIN_EMAIL }],
        ["POST", "/api/auth/sign-up/email", { email: "a@example.com", password: "password123", name: "a" }],
        ["POST", "/api/auth/sign-in/email", { email: ADMIN_EMAIL, password: "password123" }],
        ["GET", "/api/auth/admin/list-users", undefined],
        ["POST", "/api/auth/admin/set-role", { userId: "x", role: "admin" }],
      ] as const) {
        expect(status(yield* api(admin, method, path, body)), path).toBe(404);
        expect(status(yield* api({ url }, method, path, body)), path).toBe(404);
      }
    }),
  );

  test(
    "offers passkey registration to a signed-in user only",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const anonymous = yield* api({ url }, "GET", "/api/auth/passkey/generate-register-options");
      expect(anonymous.status).toBe(401);
      const options = yield* api(admin, "GET", "/api/auth/passkey/generate-register-options");
      expect(options.status).toBe(200);
      const body = yield* jsonOf<{ challenge: string; rp: { id: string; name: string } }>(options);
      expect(body.challenge.length).toBeGreaterThan(20);
      expect(body.rp).toEqual({ id: new URL(url).hostname, name: "Turbo Cache" });
    }),
  );

  test(
    "serves the admin API on its own hostname only",
    Effect.gen(function* () {
      const { url } = yield* stack;
      const target = new URL("/api/me", url);
      const code = yield* Effect.promise(
        () =>
          new Promise<number>((resolve, reject) => {
            httpRequest(
              { host: target.hostname, port: target.port, path: target.pathname, headers: { host: "evil.example" } },
              (response) => {
                response.resume();
                resolve(response.statusCode ?? 0);
              },
            )
              .on("error", reject)
              .end();
          }),
      );
      expect(code).toBe(421);
    }),
  );
});

describe("tokens", () => {
  test(
    "shows a token's secret once and never stores it",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      const created = yield* api(admin, "POST", "/api/tokens", {
        name: "ci",
        access: "write",
        expiresInDays: 30,
      });
      expect(created.status).toBe(201);
      const { secret, token } = yield* jsonOf<{
        secret: string;
        token: { id: string; prefix: string; expiresAt: number };
      }>(created);
      expect(secret).toMatch(/^tcc_[0-9a-f]{48}$/);
      expect(secret.startsWith(token.prefix)).toBe(true);
      expect(token.expiresAt).toBeGreaterThan(Date.now() + 29 * 86_400_000);

      const listed = yield* api(admin, "GET", "/api/tokens");
      const text = yield* Effect.promise(() => listed.text());
      expect(text).toContain(token.id);
      expect(text).not.toContain(secret);
    }),
  );

  test(
    "refuses malformed tokens",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      for (const body of [
        { access: "write" },
        { name: "x", access: "admin" },
        { name: "x", access: "read", teams: ["a/b"] },
        { name: "x", access: "read", expiresInDays: 0 },
        { name: "x", access: "read", expiresInDays: 1.5 },
      ]) {
        expect(status(yield* api(admin, "POST", "/api/tokens", body)), JSON.stringify(body)).toBe(400);
      }
    }),
  );

  test(
    "stops working the moment it is revoked",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const { secret, token } = yield* createToken(admin, { name: "short-lived", access: "write" });
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(200);

      expect(status(yield* api(admin, "DELETE", `/api/tokens/${token.id}`))).toBe(200);
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(401);
      expect(status(yield* call(url, "PUT", artifact, { token: secret, body: payload(8) }))).toBe(401);
    }),
  );

  test(
    "can be limited to some teams",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const { secret } = yield* createToken(admin, {
        name: "one team",
        access: "write",
        teams: ["web", "docs"],
      });
      const put = (team: string) => call(url, "PUT", artifact, { token: secret, team, body: payload(8) });
      expect(status(yield* put("web"))).toBe(202);
      expect(status(yield* put("docs"))).toBe(202);
      expect(status(yield* put("mobile"))).toBe(403);
      expect(status(yield* call(url, "GET", artifact, { token: secret, team: "mobile" }))).toBe(403);
      expect(status(yield* call(url, "GET", artifact, { token: secret }))).toBe(403);
    }),
  );

  test(
    "records when it was last used",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const { secret, token } = yield* createToken(admin, { name: "used", access: "read" });
      yield* call(url, "GET", "/v8/artifacts/status", { token: secret });
      const { tokens } = yield* jsonOf<{ tokens: { id: string; lastUsedAt: number | null }[] }>(
        yield* api(admin, "GET", "/api/tokens"),
      );
      expect(tokens.find((t) => t.id === token.id)?.lastUsedAt).toBeGreaterThan(Date.now() - 60_000);
    }),
  );
});

describe("roles", () => {
  test(
    "lets a reader have read tokens only, and see only their own",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const reader = yield* invite(admin, "reader@example.com", "reader");

      const write = yield* api(reader.session, "POST", "/api/tokens", { name: "w", access: "write" });
      expect(write.status).toBe(403);
      const { secret } = yield* createToken(reader.session, { name: "r", access: "read" });
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(200);
      expect(status(yield* call(url, "PUT", artifact, { token: secret, body: payload(8) }))).toBe(403);

      for (const [method, path] of [
        ["GET", "/api/users"],
        ["POST", "/api/users"],
        ["GET", "/api/audit"],
        ["GET", "/api/tokens?scope=all"],
        ["PATCH", `/api/users/${reader.id}`],
        ["DELETE", `/api/users/${reader.id}`],
      ] as const) {
        expect(status(yield* api(reader.session, method, path, method === "GET" ? undefined : { role: "admin" })), path).toBe(403);
      }

      const adminToken = yield* createToken(admin, { name: "admin's", access: "write" });
      const theirs = yield* api(reader.session, "DELETE", `/api/tokens/${adminToken.token.id}`);
      expect(theirs.status).toBe(404);
      expect(
        status(yield* call(url, "GET", "/v8/artifacts/status", { token: adminToken.secret })),
      ).toBe(200);
    }),
  );

  test(
    "narrows a write token when its owner becomes a reader",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const writer = yield* invite(admin, "writer@example.com", "writer");
      const { secret } = yield* createToken(writer.session, { name: "w", access: "write" });
      const put = call(url, "PUT", artifact, { token: secret, team: "roles", body: payload(8) });
      expect(status(yield* put)).toBe(202);

      const demoted = yield* api(admin, "PATCH", `/api/users/${writer.id}`, { role: "reader" });
      expect(demoted.status).toBe(200);
      expect(status(yield* put)).toBe(403);
      expect(status(yield* call(url, "GET", artifact, { token: secret, team: "roles" }))).toBe(200);

      yield* api(admin, "PATCH", `/api/users/${writer.id}`, { role: "writer" });
      expect(status(yield* put)).toBe(202);
    }),
  );

  test(
    "lets an administrator see and revoke anyone's token",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const user = yield* invite(admin, "owned@example.com", "reader");
      const { secret, token } = yield* createToken(user.session, { name: "mine", access: "read" });

      const all = yield* jsonOf<{ tokens: { id: string; userEmail: string }[] }>(
        yield* api(admin, "GET", "/api/tokens?scope=all"),
      );
      expect(all.tokens.find((t) => t.id === token.id)?.userEmail).toBe("owned@example.com");

      expect(status(yield* api(admin, "DELETE", `/api/tokens/${token.id}`))).toBe(200);
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(401);
    }),
  );
});

describe("users", () => {
  test(
    "invites someone once, and refuses bad input",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      yield* invite(admin, "Dup@Example.com", "writer");
      const duplicate = yield* api(admin, "POST", "/api/users", { email: "dup@example.com" });
      expect(duplicate.status).toBe(409);
      expect(status(yield* api(admin, "POST", "/api/users", { email: "not an email" }))).toBe(400);
      expect(
        status(yield* api(admin, "POST", "/api/users", { email: "x@example.com", role: "owner" })),
      ).toBe(400);

      const { users } = yield* jsonOf<{ users: { email: string; role: string; passkeys: number }[] }>(
        yield* api(admin, "GET", "/api/users"),
      );
      expect(users.find((u) => u.email === "dup@example.com")).toMatchObject({
        role: "writer",
        passkeys: 0,
      });
    }),
  );

  test(
    "cuts off a disabled user at once, and restores their tokens when enabled",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const user = yield* invite(admin, "disabled@example.com", "writer");
      const { secret } = yield* createToken(user.session, { name: "t", access: "write" });
      const cache = call(url, "GET", "/v8/artifacts/status", { token: secret });
      expect(status(yield* cache)).toBe(200);

      const disabled = yield* api(admin, "PATCH", `/api/users/${user.id}`, { disabled: true });
      expect(disabled.status).toBe(200);
      expect(status(yield* cache)).toBe(401);
      expect(status(yield* api(user.session, "GET", "/api/me"))).toBe(401);
      expect(status(yield* api(admin, "POST", `/api/users/${user.id}/link`))).toBe(409);

      yield* api(admin, "PATCH", `/api/users/${user.id}`, { disabled: false });
      expect(status(yield* cache)).toBe(200);
      // Their old session is gone for good; they need a new link.
      expect(status(yield* api(user.session, "GET", "/api/me"))).toBe(401);
      const relink = yield* jsonOf<UserBody>(yield* api(admin, "POST", `/api/users/${user.id}/link`));
      const session = yield* signIn(url, relink.link!);
      expect(status(yield* api(session, "GET", "/api/me"))).toBe(200);
    }),
  );

  test(
    "deletes a user with their sessions and tokens",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const user = yield* invite(admin, "deleted@example.com", "writer");
      const { secret } = yield* createToken(user.session, { name: "t", access: "write" });

      expect(status(yield* api(admin, "DELETE", `/api/users/${user.id}`))).toBe(200);
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(401);
      expect(status(yield* api(user.session, "GET", "/api/me"))).toBe(401);
      expect(status(yield* api(admin, "DELETE", `/api/users/${user.id}`))).toBe(404);
      const { users } = yield* jsonOf<{ users: { email: string }[] }>(
        yield* api(admin, "GET", "/api/users"),
      );
      expect(users.some((u) => u.email === "deleted@example.com")).toBe(false);
    }),
  );

  test(
    "signs a user out everywhere without touching their tokens",
    Effect.gen(function* () {
      const { url, admin } = yield* stack;
      const user = yield* invite(admin, "signedout@example.com", "reader");
      const { secret } = yield* createToken(user.session, { name: "t", access: "read" });
      expect(status(yield* api(admin, "POST", `/api/users/${user.id}/sign-out`))).toBe(200);
      expect(status(yield* api(user.session, "GET", "/api/me"))).toBe(401);
      expect(status(yield* call(url, "GET", "/v8/artifacts/status", { token: secret }))).toBe(200);
    }),
  );

  test(
    "does not let an administrator lock themselves out",
    Effect.gen(function* () {
      const { admin } = yield* stack;
      const me = yield* jsonOf<{ user: { id: string } }>(yield* api(admin, "GET", "/api/me"));
      const self = `/api/users/${me.user.id}`;
      expect(status(yield* api(admin, "PATCH", self, { role: "reader" }))).toBe(409);
      expect(status(yield* api(admin, "PATCH", self, { disabled: true }))).toBe(409);
      expect(status(yield* api(admin, "DELETE", self))).toBe(409);
      expect(status(yield* api(admin, "PATCH", self, { name: "Root" }))).toBe(200);
      expect(status(yield* api(admin, "GET", "/api/me"))).toBe(200);
    }),
  );

  test(
    "lets a second administrator manage users, and the setup token restore the first",
    Effect.gen(function* () {
      const { url, setupUrl, admin } = yield* stack;
      const second = yield* invite(admin, "second@example.com", "admin");
      const first = yield* jsonOf<{ user: { id: string } }>(yield* api(admin, "GET", "/api/me"));

      const demoted = yield* api(second.session, "PATCH", `/api/users/${first.user.id}`, {
        role: "reader",
        disabled: true,
      });
      expect(demoted.status).toBe(200);
      expect(status(yield* api(admin, "GET", "/api/me"))).toBe(401);

      const restored = yield* Harness.setup(url, setupUrl);
      expect(yield* jsonOf(yield* api(restored, "GET", "/api/me"))).toMatchObject({
        user: { email: ADMIN_EMAIL, role: "admin", disabled: false },
      });
    }),
  );
});

describe("audit log", () => {
  test(
    "records who did what",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      const user = yield* invite(admin, "audited@example.com", "reader");
      yield* api(admin, "PATCH", `/api/users/${user.id}`, { role: "writer" });
      yield* api(admin, "DELETE", `/api/users/${user.id}`);

      const { events } = yield* jsonOf<{
        events: { actor: string | null; action: string; target: string | null; detail: unknown }[];
      }>(yield* api(admin, "GET", "/api/audit"));
      const about = events.filter((e) => e.target === user.id).map((e) => e.action);
      expect(about).toEqual(["user.deleted", "user.updated", "user.invited"]);
      expect(events.find((e) => e.action === "user.updated" && e.target === user.id)).toMatchObject({
        actor: ADMIN_EMAIL,
        detail: { role: "writer", email: "audited@example.com" },
      });
      expect(events.some((e) => e.action === "setup.used")).toBe(true);
      expect(events.some((e) => e.action === "setup.refused")).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/tcc_[0-9a-f]{48}/);
    }),
  );
});

describe("teams assigned to users", () => {
  const put = (url: string, token: string, team: string) =>
    call(url, "PUT", artifact, { token, team, body: payload(8) });

  test(
    "limits every token of a user to the teams they were assigned",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      // An earlier test ended the first administrator's session, so sign in afresh.
      const admin = yield* Harness.setup(url, setupUrl);
      const response = yield* api(admin, "POST", "/api/users", {
        email: "scoped@example.com",
        role: "writer",
        teams: ["web", "docs"],
      });
      const body = yield* jsonOf<UserBody & { user: { teams: string[] | null } }>(response);
      expect(body.user.teams).toEqual(["web", "docs"]);
      const session = yield* signIn(url, body.link!);
      expect(yield* jsonOf(yield* api(session, "GET", "/api/me"))).toMatchObject({
        user: { teams: ["web", "docs"] },
      });

      // A token with no limit of its own still only works for the owner's teams.
      const open = yield* createToken(session, { name: "open", access: "write" });
      expect(status(yield* put(url, open.secret, "web"))).toBe(202);
      expect(status(yield* put(url, open.secret, "docs"))).toBe(202);
      expect(status(yield* put(url, open.secret, "mobile"))).toBe(403);
      expect(status(yield* call(url, "GET", artifact, { token: open.secret }))).toBe(403);

      // A token can be narrower than its owner, never wider.
      const narrow = yield* createToken(session, { name: "narrow", access: "write", teams: ["web"] });
      expect(status(yield* put(url, narrow.secret, "web"))).toBe(202);
      expect(status(yield* put(url, narrow.secret, "docs"))).toBe(403);
      const wide = yield* api(session, "POST", "/api/tokens", {
        name: "wide",
        access: "write",
        teams: ["web", "mobile"],
      });
      expect(wide.status).toBe(403);
    }),
  );

  test(
    "applies a change of teams to existing tokens at once",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      // An earlier test ended the first administrator's session, so sign in afresh.
      const admin = yield* Harness.setup(url, setupUrl);
      const user = yield* invite(admin, "rescoped@example.com", "writer");
      const { secret } = yield* createToken(user.session, { name: "t", access: "write" });
      expect(status(yield* put(url, secret, "anything"))).toBe(202);

      const limited = yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: ["api"] });
      expect(limited.status).toBe(200);
      expect(status(yield* put(url, secret, "anything"))).toBe(403);
      expect(status(yield* put(url, secret, "api"))).toBe(202);
      // A token made for a team since taken away stops working for it.
      const old = yield* createToken(user.session, { name: "api only", access: "write", teams: ["api"] });
      yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: ["web"] });
      expect(status(yield* put(url, old.secret, "api"))).toBe(403);
      expect(status(yield* put(url, old.secret, "web"))).toBe(403);

      const listed = yield* jsonOf<{ users: { id: string; teams: string[] | null }[] }>(
        yield* api(admin, "GET", "/api/users"),
      );
      expect(listed.users.find((u) => u.id === user.id)?.teams).toEqual(["web"]);

      // Clearing the list gives every team back.
      yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: null });
      expect(status(yield* put(url, secret, "anything"))).toBe(202);
      expect(status(yield* put(url, old.secret, "api"))).toBe(202);
    }),
  );

  test(
    "is for administrators to assign, and refuses malformed lists",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      const user = yield* invite(admin, "selfscope@example.com", "writer");
      const self = yield* api(user.session, "PATCH", `/api/users/${user.id}`, { teams: null });
      expect(self.status).toBe(403);
      for (const teams of [["a/b"], "web", [1], [""]]) {
        expect(
          status(yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams })),
          JSON.stringify(teams),
        ).toBe(400);
      }
      // Changing something else leaves the teams alone.
      yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: ["web"] });
      const renamed = yield* jsonOf<{ user: { teams: string[] | null } }>(
        yield* api(admin, "PATCH", `/api/users/${user.id}`, { name: "Renamed" }),
      );
      expect(renamed.user.teams).toEqual(["web"]);
    }),
  );
});

describe("teams", () => {
  test(
    "serves only teams an administrator has made",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      const { secret } = yield* createToken(admin, { name: "unknown team", access: "write" });
      const put = (team: string) => call(url, "PUT", artifact, { token: secret, team, body: payload(8) });

      const refused = yield* put("brand-new");
      expect(refused.status).toBe(403);
      expect(yield* jsonOf(refused)).toMatchObject({
        error: { message: expect.stringContaining('no team "brand-new"') },
      });
      expect(status(yield* call(url, "GET", artifact, { token: secret, team: "brand-new" }))).toBe(403);

      expect(status(yield* createTeam(admin, "brand-new", "Made in a test"))).toBe(201);
      expect(status(yield* put("brand-new"))).toBe(202);

      // Deleting it closes it again, and its name can be made again later.
      expect(status(yield* api(admin, "DELETE", "/api/teams/brand-new"))).toBe(200);
      expect(status(yield* put("brand-new"))).toBe(403);
      expect(status(yield* api(admin, "DELETE", "/api/teams/brand-new"))).toBe(404);
    }),
  );

  test(
    "refuses bad names and duplicates",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      for (const name of ["", "a/b", "has space", "x".repeat(65), ".."]) {
        expect(status(yield* createTeam(admin, name)), name).toBe(400);
      }
      expect(status(yield* createTeam(admin, "web"))).toBe(409);
      expect(status(yield* createTeam(admin, "ok-team", "d".repeat(201)))).toBe(400);
    }),
  );

  test(
    "only lets existing teams be assigned to users or tokens",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      const invited = yield* api(admin, "POST", "/api/users", {
        email: "typo@example.com",
        teams: ["web", "wbe"],
      });
      expect(invited.status).toBe(400);
      expect(yield* jsonOf(invited)).toMatchObject({
        error: { code: "unknown_team", message: expect.stringContaining("wbe") },
      });
      // Nobody was created by the refused invitation.
      const { users } = yield* jsonOf<{ users: { email: string }[] }>(yield* api(admin, "GET", "/api/users"));
      expect(users.some((u) => u.email === "typo@example.com")).toBe(false);

      const user = yield* invite(admin, "validated@example.com", "writer");
      expect(status(yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: ["nope"] }))).toBe(400);
      expect(status(yield* api(admin, "PATCH", `/api/users/${user.id}`, { teams: ["web"] }))).toBe(200);
      const token = yield* api(user.session, "POST", "/api/tokens", { name: "t", access: "read", teams: ["nope"] });
      expect([400, 403]).toContain(token.status);
      const unscoped = yield* api(admin, "POST", "/api/tokens", { name: "t", access: "read", teams: ["nope"] });
      expect(unscoped.status).toBe(400);
    }),
  );

  test(
    "shows everyone the teams they may use, and administrators who is limited to each",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      const all = yield* jsonOf<{ teams: { name: string; users: number }[] }>(yield* api(admin, "GET", "/api/teams"));
      for (const name of TEAMS) expect(all.teams.map((t) => t.name)).toContain(name);

      const response = yield* api(admin, "POST", "/api/users", { email: "sees@example.com", teams: ["docs", "api"] });
      const body = yield* jsonOf<UserBody>(response);
      const session = yield* signIn(url, body.link!);
      const mine = yield* jsonOf<{ teams: { name: string }[] }>(yield* api(session, "GET", "/api/teams"));
      expect(mine.teams.map((t) => t.name)).toEqual(["api", "docs"]);
      expect(status(yield* api(session, "POST", "/api/teams", { name: "mine" }))).toBe(403);
      expect(status(yield* api(session, "DELETE", "/api/teams/docs"))).toBe(403);

      const after = yield* jsonOf<{ teams: { name: string; users: number }[] }>(yield* api(admin, "GET", "/api/teams"));
      const before = all.teams.find((t) => t.name === "docs")!.users;
      expect(after.teams.find((t) => t.name === "docs")!.users).toBe(before + 1);
    }),
  );

  test(
    "keeps a deleted team's name on those limited to it, matching nothing",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const admin = yield* Harness.setup(url, setupUrl);
      yield* createTeam(admin, "short-lived");
      const response = yield* api(admin, "POST", "/api/users", {
        email: "leftover@example.com",
        role: "writer",
        teams: ["short-lived"],
      });
      const body = yield* jsonOf<UserBody>(response);
      const session = yield* signIn(url, body.link!);
      const { secret } = yield* createToken(session, { name: "t", access: "write" });
      const put = (team: string) => call(url, "PUT", artifact, { token: secret, team, body: payload(8) });
      expect(status(yield* put("short-lived"))).toBe(202);

      yield* api(admin, "DELETE", "/api/teams/short-lived");
      // They are not widened to every team: they are left with access to none.
      expect(status(yield* put("short-lived"))).toBe(403);
      expect(status(yield* put("web"))).toBe(403);
      expect(yield* jsonOf(yield* api(session, "GET", "/api/me"))).toMatchObject({
        user: { teams: ["short-lived"] },
      });
    }),
  );
});
