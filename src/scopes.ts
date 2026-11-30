/**
 * Which teams each user may use the cache for. An administrator assigns
 * them. A user with none assigned may use every team.
 *
 * A token can be limited to fewer teams than its owner, never more: the
 * owner's teams are checked on every cache request, so taking a team away
 * from someone takes it away from all their tokens at once.
 */
import * as Effect from "effect/Effect";
import type { Db } from "./db.ts";
import { isTeamName } from "./tokens.ts";

export const MAX_TEAMS = 50;

/** A list of team names from a request, `null` for "every team", or `undefined` when malformed. */
export const parseTeams = (value: unknown): ReadonlyArray<string> | null | undefined => {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length > MAX_TEAMS || !value.every(isTeamName)) return undefined;
  const teams = [...new Set(value)];
  return teams.length === 0 ? null : teams;
};

/** Is every team in `wanted` one the user may use? */
export const within = (wanted: ReadonlyArray<string>, allowed: ReadonlyArray<string> | null) =>
  allowed === null || wanted.every((team) => allowed.includes(team));

export const make = (db: Db) => {
  const get = (userId: string) =>
    db
      .first<{ teams: string }>("SELECT teams FROM user_teams WHERE user_id = ?", userId)
      .pipe(Effect.map((row) => (row === null ? null : row.teams.split(","))));

  const all = db
    .all<{ user_id: string; teams: string }>("SELECT user_id, teams FROM user_teams")
    .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.user_id, row.teams.split(",")]))));

  const set = (userId: string, teams: ReadonlyArray<string> | null) =>
    teams === null
      ? db.run("DELETE FROM user_teams WHERE user_id = ?", userId)
      : db.run(
          "INSERT INTO user_teams (user_id, teams) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET teams = excluded.teams",
          userId,
          teams.join(","),
        );

  return { get, all, set };
};

export type Scopes = ReturnType<typeof make>;
