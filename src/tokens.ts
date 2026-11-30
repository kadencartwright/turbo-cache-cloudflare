/**
 * Cache tokens: what turbo sends as `TURBO_TOKEN`. Each belongs to a user,
 * allows reading or writing, may be limited to some of its owner's teams, and
 * can expire or be revoked. Only a token's SHA-256 is stored; the token itself is shown
 * once, when it is created.
 */
import * as Effect from "effect/Effect";
import type { Db } from "./db.ts";
import { type Access, type Role, roleAllows } from "./roles.ts";

export const TOKEN_PREFIX = "tcc_";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((buffer) => hex(new Uint8Array(buffer))),
  );

const randomHex = (bytes: number) =>
  Effect.sync(() => hex(crypto.getRandomValues(new Uint8Array(bytes))));

/** A team name as it may appear in a token's limits and in a request. */
export const isTeamName = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  access: Access;
  teams: string | null;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

/** A token as the admin UI shows it. The secret is never part of it. */
export interface Token {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string | null;
  readonly name: string;
  readonly prefix: string;
  readonly access: Access;
  readonly teams: ReadonlyArray<string> | null;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly revokedAt: number | null;
  readonly lastUsedAt: number | null;
}

const COLUMNS =
  "t.id, t.user_id, t.name, t.prefix, t.access, t.teams, t.created_at, t.expires_at, t.revoked_at, t.last_used_at";

const toToken = (row: TokenRow & { email?: string | null }): Token => ({
  id: row.id,
  userId: row.user_id,
  userEmail: row.email ?? null,
  name: row.name,
  prefix: row.prefix,
  access: row.access,
  teams: row.teams === null ? null : row.teams.split(","),
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  lastUsedAt: row.last_used_at,
});

export interface NewToken {
  readonly userId: string;
  readonly name: string;
  readonly access: Access;
  readonly teams: ReadonlyArray<string> | null;
  readonly expiresAt: number | null;
}

/** How often, at most, a token's last-used time is written. */
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;

export const make = (db: Db) => {
  /** Creates a token and returns it with its secret, which is not kept. */
  const create = (input: NewToken, now: number) =>
    Effect.gen(function* () {
      const secret = `${TOKEN_PREFIX}${yield* randomHex(24)}`;
      const id = `tok_${yield* randomHex(8)}`;
      const prefix = secret.slice(0, TOKEN_PREFIX.length + 6);
      yield* db.run(
        "INSERT INTO tokens (id, user_id, name, hash, prefix, access, teams, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        input.userId,
        input.name,
        yield* sha256Hex(secret),
        prefix,
        input.access,
        input.teams === null ? null : input.teams.join(","),
        now,
        input.expiresAt,
      );
      const token: Token = {
        id,
        userId: input.userId,
        userEmail: null,
        name: input.name,
        prefix,
        access: input.access,
        teams: input.teams,
        createdAt: now,
        expiresAt: input.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      };
      return { token, secret };
    });

  const listForUser = (userId: string) =>
    db
      .all<TokenRow>(
        `SELECT ${COLUMNS} FROM tokens t WHERE t.user_id = ? ORDER BY t.created_at DESC`,
        userId,
      )
      .pipe(Effect.map((rows) => rows.map(toToken)));

  const listAll = db
    .all<TokenRow & { email: string | null }>(
      `SELECT ${COLUMNS}, u.email FROM tokens t LEFT JOIN user u ON u.id = t.user_id ORDER BY t.created_at DESC LIMIT 1000`,
    )
    .pipe(Effect.map((rows) => rows.map(toToken)));

  const find = (id: string) =>
    db
      .first<TokenRow>(`SELECT ${COLUMNS} FROM tokens t WHERE t.id = ?`, id)
      .pipe(Effect.map((row) => (row === null ? undefined : toToken(row))));

  /** Revokes a token. False when there was nothing left to revoke. */
  const revoke = (id: string, now: number) =>
    db
      .run("UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now, id)
      .pipe(Effect.map((changes) => changes > 0));

  const revokeAllForUser = (userId: string, now: number) =>
    db.run(
      "UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      now,
      userId,
    );

  const countsByUser = db
    .all<{ user_id: string; active: number }>(
      "SELECT user_id, COUNT(*) AS active FROM tokens WHERE revoked_at IS NULL GROUP BY user_id",
    )
    .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.user_id, row.active]))));

  /**
   * What a presented token allows right now, if anything. A token stops
   * working the moment it is revoked or expires, its owner is disabled or
   * deleted, and it never allows more than its owner's role does.
   */
  const verify = (secret: string, now: number) =>
    Effect.gen(function* () {
      if (!secret.startsWith(TOKEN_PREFIX) || secret.length > 128) return undefined;
      const row = yield* db.first<{
        id: string;
        access: Access;
        teams: string | null;
        expires_at: number | null;
        last_used_at: number | null;
        role: string | null;
        banned: number | null;
        user_teams: string | null;
      }>(
        "SELECT t.id, t.access, t.teams, t.expires_at, t.last_used_at, u.role, u.banned, s.teams AS user_teams FROM tokens t JOIN user u ON u.id = t.user_id LEFT JOIN user_teams s ON s.user_id = t.user_id WHERE t.hash = ? AND t.revoked_at IS NULL",
        yield* sha256Hex(secret),
      );
      if (row === null) return undefined;
      if (row.expires_at !== null && row.expires_at <= now) return undefined;
      if (row.banned) return undefined;
      const role = (row.role ?? "reader") as Role;
      const access: Access = row.access === "write" && roleAllows(role, "write") ? "write" : "read";
      if (row.last_used_at === null || now - row.last_used_at > LAST_USED_RESOLUTION_MS) {
        yield* db.run("UPDATE tokens SET last_used_at = ? WHERE id = ?", now, row.id);
      }
      return {
        id: row.id,
        access,
        /** Teams the token is limited to, or `null`. */
        teams: row.teams === null ? null : row.teams.split(","),
        /** Teams its owner is limited to, or `null`. Both must allow a request. */
        ownerTeams: row.user_teams === null ? null : row.user_teams.split(","),
      };
    });

  return { create, listForUser, listAll, find, revoke, revokeAllForUser, countsByUser, verify };
};

export type Tokens = ReturnType<typeof make>;
