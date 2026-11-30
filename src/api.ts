/**
 * The admin UI's API, under `/api`. JSON in, JSON out, authenticated by the
 * session cookie that signing in sets.
 *
 *   GET    /api/config             what the sign-in page needs to know
 *   POST   /api/setup              first administrator signs in with the setup token
 *   POST   /api/sign-in/link       email me a sign-in link
 *   GET    /api/me                 who am I
 *   PATCH  /api/me                 change my name
 *   GET    /api/tokens             my tokens (`?scope=all`: everyone's, administrators only)
 *   POST   /api/tokens             create a token for myself
 *   DELETE /api/tokens/:id         revoke a token (mine, or anyone's for an administrator)
 *   GET    /api/teams              the teams I may use (all of them, for an administrator)
 *
 * Administrators only:
 *
 *   GET    /api/users              everyone, with passkey and token counts
 *   POST   /api/users              invite someone
 *   PATCH  /api/users/:id          change role, name or teams, disable or enable
 *   DELETE /api/users/:id          delete, revoking their tokens
 *   POST   /api/users/:id/link     a new sign-in link
 *   POST   /api/users/:id/sign-out end all their sessions
 *   POST   /api/teams              create a team
 *   DELETE /api/teams/:name        delete a team
 *   GET    /api/audit              what was done, newest first
 *
 * Passkeys and one's own sessions are managed through Better Auth's routes
 * under `/api/auth`.
 */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import type { Auth, User } from "./auth.ts";
import type { Db } from "./db.ts";
import type { Email } from "./email.ts";
import { fail, json } from "./http.ts";
import { isAccess, isAdmin, isRole, roleAllows } from "./roles.ts";
import { parseTeams, type Scopes, within } from "./scopes.ts";
import { isTeamName, type Teams } from "./teams.ts";
import { sha256Hex, type Tokens } from "./tokens.ts";

export interface ApiDependencies {
  readonly db: Db;
  readonly auth: Auth;
  readonly tokens: Tokens;
  readonly scopes: Scopes;
  readonly teams: Teams;
  readonly email: Email;
  readonly setupToken: Effect.Effect<Redacted.Redacted<string>>;
  /** Who the setup token signs in. */
  readonly adminEmail: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_TOKEN_DAYS = 3650;
/** Seconds between emailed sign-in links to one address. */
const LINK_EMAIL_INTERVAL_MS = 60 * 1000;

const EMAIL = /^[^\s@<>"',;]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

/** A normalized email address, or `undefined` when it is not one. */
export const parseEmail = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return EMAIL.test(email) && email.includes(".", email.indexOf("@")) ? email : undefined;
};

const parseName = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length >= 1 && name.length <= 100 ? name : undefined;
};

export const make = ({
  db,
  auth,
  tokens,
  scopes,
  teams: teamStore,
  email,
  setupToken,
  adminEmail,
}: ApiDependencies) => {
  const audit = (
    actor: User | undefined,
    action: string,
    target?: string,
    detail?: Record<string, unknown>,
  ) =>
    db
      .run(
        "INSERT INTO audit (at, actor_id, actor_email, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)",
        Date.now(),
        actor?.id ?? null,
        actor?.email ?? null,
        action,
        target ?? null,
        detail === undefined ? null : JSON.stringify(detail),
      )
      .pipe(Effect.asVoid);

  const readBody = (request: HttpServerRequest) =>
    Effect.gen(function* () {
      const length = Number(request.headers["content-length"] ?? "0");
      if (!(length <= MAX_BODY_BYTES)) return undefined;
      const text = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      if (text.length > MAX_BODY_BYTES) return undefined;
      try {
        const value: unknown = JSON.parse(text === "" ? "{}" : text);
        return typeof value === "object" && value !== null && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : undefined;
      } catch {
        return undefined;
      }
    });

  const webHeaders = (request: HttpServerRequest) => new Headers(request.headers);

  /** Makes a sign-in link for a user and emails it when email is set up. */
  const deliverLink = (user: User, request: HttpServerRequest, reason: string) =>
    Effect.gen(function* () {
      const link = yield* auth.signInLink(user.email, webHeaders(request));
      if (link === undefined || email === undefined) return { link, emailed: false };
      const emailed = yield* email.sendSignInLink(user.email, link, reason).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logError("turbo-cache could not send email", error).pipe(Effect.as(false)),
        ),
      );
      return { link, emailed };
    });

  const setup = (request: HttpServerRequest) =>
    Effect.gen(function* () {
      const body = yield* readBody(request);
      const presented = typeof body?.token === "string" ? body.token : "";
      const [given, expected] = yield* Effect.all([
        sha256Hex(presented),
        sha256Hex(Redacted.value(yield* setupToken)),
      ]);
      // Compared as digests, so a wrong guess learns nothing from timing.
      if (given !== expected) {
        yield* audit(undefined, "setup.refused");
        return fail(403, "forbidden", "That setup link is not valid.");
      }
      const existing = yield* auth.findByEmail(adminEmail);
      // The setup token is the way back in, so it also restores a demoted or disabled administrator.
      const user =
        existing === undefined
          ? yield* auth.create({ email: adminEmail, name: "Administrator", role: "admin" })
          : existing.role === "admin" && !existing.disabled
            ? existing
            : yield* auth.update(existing.id, { role: "admin", disabled: false });
      const link = yield* auth.signInLink(user.email, webHeaders(request));
      if (link === undefined) return fail(500, "internal_error", "Could not make a sign-in link.");
      yield* audit(user, "setup.used", user.email);
      return json({ url: link });
    });

  const requestLink = (request: HttpServerRequest) =>
    Effect.gen(function* () {
      const body = yield* readBody(request);
      const address = parseEmail(body?.email);
      // The answer never says whether the address belongs to someone.
      const done = json({ ok: true, emailEnabled: email !== undefined });
      if (address === undefined || email === undefined) return done;
      const user = yield* auth.findByEmail(address);
      if (user === undefined || user.disabled) return done;
      const recent = yield* db.first<{ at: number }>(
        "SELECT at FROM audit WHERE action = 'link.emailed' AND target = ? AND at > ? LIMIT 1",
        user.email,
        Date.now() - LINK_EMAIL_INTERVAL_MS,
      );
      if (recent !== null) return done;
      yield* audit(undefined, "link.emailed", user.email);
      yield* deliverLink(user, request, "Someone asked for a link to sign in to Turbo Cache.");
      return done;
    });

  const listTokens = (user: User, url: URL) =>
    Effect.gen(function* () {
      if (url.searchParams.get("scope") === "all") {
        if (!isAdmin(user.role)) return fail(403, "forbidden", "Administrators only.");
        return json({ tokens: yield* tokens.listAll });
      }
      return json({ tokens: yield* tokens.listForUser(user.id) });
    });

  const createToken = (user: User, request: HttpServerRequest) =>
    Effect.gen(function* () {
      const body = yield* readBody(request);
      const name = parseName(body?.name);
      if (name === undefined) return fail(400, "bad_request", "A token needs a name.");
      if (!isAccess(body?.access)) {
        return fail(400, "bad_request", 'Access must be "read" or "write".');
      }
      if (!roleAllows(user.role, body.access)) {
        return fail(403, "forbidden", "Your role only allows read tokens.");
      }
      const teams = parseTeams(body.teams);
      if (teams === undefined) return fail(400, "bad_request", "Teams must be a list of team names.");
      // A token may be limited to fewer teams than its owner, never more.
      const allowed = yield* scopes.get(user.id);
      if (teams !== null && !within(teams, allowed)) {
        return fail(403, "forbidden", `You may only use these teams: ${allowed?.join(", ")}.`);
      }
      const missing = yield* unknownTeams(teams);
      if (missing !== undefined) return missing;
      const days = body.expiresInDays ?? null;
      if (
        days !== null &&
        !(typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= MAX_TOKEN_DAYS)
      ) {
        return fail(400, "bad_request", `Expiry must be 1 to ${MAX_TOKEN_DAYS} days.`);
      }
      const now = Date.now();
      const created = yield* tokens.create(
        {
          userId: user.id,
          name,
          access: body.access,
          teams,
          expiresAt: days === null ? null : now + days * 86_400_000,
        },
        now,
      );
      yield* audit(user, "token.created", created.token.id, { name, access: body.access });
      return json({ token: { ...created.token, userEmail: user.email }, secret: created.secret }, 201);
    });

  const revokeToken = (user: User, id: string) =>
    Effect.gen(function* () {
      const token = yield* tokens.find(id);
      // Someone else's token looks the same as no token to anyone but an administrator.
      if (token === undefined || (token.userId !== user.id && !isAdmin(user.role))) {
        return fail(404, "not_found", "No such token.");
      }
      if (yield* tokens.revoke(id, Date.now())) {
        yield* audit(user, "token.revoked", id, { name: token.name, owner: token.userId });
      }
      return json({ ok: true });
    });

  /** A 400 naming the teams in `wanted` that do not exist, if any. */
  const unknownTeams = (wanted: ReadonlyArray<string> | null) =>
    wanted === null
      ? Effect.succeed(undefined)
      : teamStore
          .unknown(wanted)
          .pipe(
            Effect.map((missing) =>
              missing.length === 0
                ? undefined
                : fail(
                    400,
                    "unknown_team",
                    `No such team: ${missing.join(", ")}. An administrator can create it under Teams.`,
                  ),
            ),
          );

  /** The teams a user may use. Administrators see all, with who is limited to each. */
  const listTeams = (user: User) =>
    Effect.gen(function* () {
      const all = yield* teamStore.list;
      if (!isAdmin(user.role)) {
        const allowed = yield* scopes.get(user.id);
        return json({ teams: all.filter((team) => allowed === null || allowed.includes(team.name)) });
      }
      const assigned = yield* scopes.all;
      return json({
        teams: all.map((team) => ({
          ...team,
          users: [...assigned.values()].filter((names) => names.includes(team.name)).length,
        })),
      });
    });

  const createTeam = (actor: User, request: HttpServerRequest) =>
    Effect.gen(function* () {
      const body = yield* readBody(request);
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!isTeamName(name)) {
        return fail(
          400,
          "bad_request",
          "A team name is 1 to 64 letters, digits, hyphens or underscores.",
        );
      }
      const description = typeof body?.description === "string" ? body.description.trim() : "";
      if (description.length > 200) {
        return fail(400, "bad_request", "A description is at most 200 characters.");
      }
      const created = yield* teamStore.create({ name, description, createdBy: actor.id }, Date.now());
      if (!created) return fail(409, "conflict", `There is already a team called "${name}".`);
      yield* audit(actor, "team.created", name);
      return json({ ok: true }, 201);
    });

  const deleteTeam = (actor: User, name: string) =>
    Effect.gen(function* () {
      if (!(yield* teamStore.remove(name))) return fail(404, "not_found", "No such team.");
      yield* audit(actor, "team.deleted", name);
      return json({ ok: true });
    });

  const listUsers = Effect.gen(function* () {
    const [users, passkeys, tokenCounts, teams] = yield* Effect.all([
      auth.list,
      auth.passkeyCounts,
      tokens.countsByUser,
      scopes.all,
    ]);
    return json({
      users: users.map((user) => ({
        ...user,
        passkeys: passkeys.get(user.id) ?? 0,
        tokens: tokenCounts.get(user.id) ?? 0,
        teams: teams.get(user.id) ?? null,
      })),
    });
  });

  const invite = (actor: User, request: HttpServerRequest) =>
    Effect.gen(function* () {
      const body = yield* readBody(request);
      const address = parseEmail(body?.email);
      if (address === undefined) return fail(400, "bad_request", "That is not an email address.");
      const role = body?.role ?? "reader";
      if (!isRole(role)) return fail(400, "bad_request", "Unknown role.");
      const name = parseName(body?.name) ?? address.slice(0, address.indexOf("@"));
      if ((yield* auth.findByEmail(address)) !== undefined) {
        return fail(409, "conflict", "Someone with that email address already exists.");
      }
      const teams = parseTeams(body?.teams);
      if (teams === undefined) return fail(400, "bad_request", "Teams must be a list of team names.");
      const missing = yield* unknownTeams(teams);
      if (missing !== undefined) return missing;
      const user = yield* auth.create({ email: address, name, role });
      yield* scopes.set(user.id, teams);
      yield* audit(actor, "user.invited", user.id, {
        email: address,
        role,
        ...(teams === null ? {} : { teams: teams.join(", ") }),
      });
      const delivery = yield* deliverLink(
        user,
        request,
        `${actor.name || actor.email} invited you to Turbo Cache.`,
      );
      return json({ user: { ...user, passkeys: 0, tokens: 0, teams }, ...delivery }, 201);
    });

  const updateUser = (actor: User, id: string, request: HttpServerRequest) =>
    Effect.gen(function* () {
      const target = yield* auth.findById(id);
      if (target === undefined) return fail(404, "not_found", "No such user.");
      const body = yield* readBody(request);
      if (body === undefined) return fail(400, "bad_request", "Expected a JSON object.");
      const change: { role?: User["role"]; name?: string; disabled?: boolean } = {};
      if (body.role !== undefined) {
        if (!isRole(body.role)) return fail(400, "bad_request", "Unknown role.");
        change.role = body.role;
      }
      if (body.disabled !== undefined) {
        if (typeof body.disabled !== "boolean") {
          return fail(400, "bad_request", "disabled must be true or false.");
        }
        change.disabled = body.disabled;
      }
      if (body.name !== undefined) {
        const name = parseName(body.name);
        if (name === undefined) return fail(400, "bad_request", "A name is 1 to 100 characters.");
        change.name = name;
      }
      // No administrator can lock themselves out, so there is always one left.
      if (target.id === actor.id && (change.role !== undefined || change.disabled !== undefined)) {
        return fail(409, "conflict", "You cannot change your own role or disable yourself.");
      }
      // Teams are about cache access only, so an administrator may change their own.
      const teams = "teams" in body ? parseTeams(body.teams) : undefined;
      if ("teams" in body && teams === undefined) {
        return fail(400, "bad_request", "Teams must be a list of team names.");
      }
      const missing = yield* unknownTeams(teams ?? null);
      if (missing !== undefined) return missing;
      const updated = yield* auth.update(id, change);
      if (change.disabled === true) yield* auth.revokeSessions(id);
      if (teams !== undefined) yield* scopes.set(id, teams);
      yield* audit(actor, "user.updated", id, {
        email: target.email,
        ...change,
        ...(teams === undefined ? {} : { teams: teams === null ? "all teams" : teams.join(", ") }),
      });
      return json({ user: { ...updated, teams: yield* scopes.get(id) } });
    });

  const deleteUser = (actor: User, id: string) =>
    Effect.gen(function* () {
      const target = yield* auth.findById(id);
      if (target === undefined) return fail(404, "not_found", "No such user.");
      if (target.id === actor.id) return fail(409, "conflict", "You cannot delete yourself.");
      yield* tokens.revokeAllForUser(id, Date.now());
      yield* scopes.set(id, null);
      yield* auth.remove(id);
      yield* audit(actor, "user.deleted", id, { email: target.email });
      return json({ ok: true });
    });

  const newLink = (actor: User, id: string, request: HttpServerRequest) =>
    Effect.gen(function* () {
      const target = yield* auth.findById(id);
      if (target === undefined) return fail(404, "not_found", "No such user.");
      if (target.disabled) return fail(409, "conflict", "That user is disabled.");
      yield* audit(actor, "user.link", id, { email: target.email });
      return json(
        yield* deliverLink(
          target,
          request,
          `${actor.name || actor.email} sent you a link to sign in to Turbo Cache.`,
        ),
      );
    });

  const signOutUser = (actor: User, id: string) =>
    Effect.gen(function* () {
      const target = yield* auth.findById(id);
      if (target === undefined) return fail(404, "not_found", "No such user.");
      yield* auth.revokeSessions(id);
      yield* audit(actor, "user.signed-out", id, { email: target.email });
      return json({ ok: true });
    });

  const listAudit = db
    .all<{
      id: number;
      at: number;
      actor_email: string | null;
      action: string;
      target: string | null;
      detail: string | null;
    }>("SELECT id, at, actor_email, action, target, detail FROM audit ORDER BY id DESC LIMIT 200")
    .pipe(
      Effect.map((rows) =>
        json({
          events: rows.map((row) => ({
            id: row.id,
            at: row.at,
            actor: row.actor_email,
            action: row.action,
            target: row.target,
            detail: row.detail === null ? null : (JSON.parse(row.detail) as unknown),
          })),
        }),
      ),
    );

  /** Handles one `/api` request. `origin` is the Worker's own origin. */
  return (request: HttpServerRequest, url: URL, origin: string) =>
    Effect.gen(function* () {
      const method = request.method;
      const path = url.pathname.replace(/\/+$/, "");
      const [, , first, second, third] = path.split("/");

      // A page on another site can make a browser send the session cookie,
      // but not with this site's Origin header.
      if (method !== "GET" && request.headers["origin"] !== origin) {
        return fail(403, "forbidden", "Requests must come from the admin UI.");
      }

      if (path === "/api/config" && method === "GET") {
        return json({ emailEnabled: email !== undefined });
      }
      if (path === "/api/setup" && method === "POST") return yield* setup(request);
      if (path === "/api/sign-in/link" && method === "POST") return yield* requestLink(request);

      const user = yield* auth.currentUser;
      if (user === undefined) return fail(401, "unauthorized", "Sign in first.");

      if (path === "/api/me") {
        if (method === "GET") {
          return json({
            user: { ...user, teams: yield* scopes.get(user.id) },
            emailEnabled: email !== undefined,
          });
        }
        if (method === "PATCH") {
          const name = parseName((yield* readBody(request))?.name);
          if (name === undefined) return fail(400, "bad_request", "A name is 1 to 100 characters.");
          return json({ user: yield* auth.update(user.id, { name }) });
        }
      }

      if (first === "tokens") {
        if (second === undefined && method === "GET") return yield* listTokens(user, url);
        if (second === undefined && method === "POST") return yield* createToken(user, request);
        if (second !== undefined && third === undefined && method === "DELETE") {
          return yield* revokeToken(user, second);
        }
      }

      if (first === "teams") {
        if (second === undefined && method === "GET") return yield* listTeams(user);
        if (!isAdmin(user.role)) return fail(403, "forbidden", "Administrators only.");
        if (second === undefined && method === "POST") return yield* createTeam(user, request);
        if (second !== undefined && third === undefined && method === "DELETE") {
          return yield* deleteTeam(user, decodeURIComponent(second));
        }
      }

      if (first === "users" || first === "audit") {
        if (!isAdmin(user.role)) return fail(403, "forbidden", "Administrators only.");
        if (first === "audit" && second === undefined && method === "GET") return yield* listAudit;
        if (first === "users") {
          if (second === undefined && method === "GET") return yield* listUsers;
          if (second === undefined && method === "POST") return yield* invite(user, request);
          if (second !== undefined && third === undefined) {
            if (method === "PATCH") return yield* updateUser(user, second, request);
            if (method === "DELETE") return yield* deleteUser(user, second);
          }
          if (second !== undefined && method === "POST") {
            if (third === "link") return yield* newLink(user, second, request);
            if (third === "sign-out") return yield* signOutUser(user, second);
          }
        }
      }

      return fail(404, "not_found", "No such route.");
    });
};
