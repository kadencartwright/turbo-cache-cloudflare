/**
 * The teams this cache serves. A team is a name that builds share: turbo
 * sends it as `TURBO_TEAM`, and artifacts are kept apart by it.
 *
 * Teams are made by an administrator. A cache request for a name that is not
 * a team is refused, and only team names can be assigned to users or tokens,
 * so a typo cannot quietly open a cache of its own.
 *
 * Deleting a team does not rewrite anything else. Users and tokens that were
 * limited to it keep its name, which now matches nothing, and its artifacts
 * stay in the bucket until they expire. Making a team of the same name again
 * brings all of that back.
 */
import * as Effect from "effect/Effect";
import type { Db } from "./db.ts";
import { isTeamName } from "./tokens.ts";

export interface Team {
  readonly name: string;
  readonly description: string;
  readonly createdAt: number;
  readonly createdBy: string | null;
}

interface TeamRow {
  name: string;
  description: string;
  created_at: number;
  created_by: string | null;
}

const toTeam = (row: TeamRow): Team => ({
  name: row.name,
  description: row.description,
  createdAt: row.created_at,
  createdBy: row.created_by,
});

export { isTeamName };

export const make = (db: Db) => {
  const list = db
    .all<TeamRow>("SELECT name, description, created_at, created_by FROM teams ORDER BY name")
    .pipe(Effect.map((rows) => rows.map(toTeam)));

  const exists = (name: string) =>
    db
      .first<{ name: string }>("SELECT name FROM teams WHERE name = ?", name)
      .pipe(Effect.map((row) => row !== null));

  /** The names in `wanted` that are not teams. */
  const unknown = (wanted: ReadonlyArray<string>) =>
    list.pipe(
      Effect.map((teams) => {
        const names = new Set(teams.map((team) => team.name));
        return wanted.filter((name) => !names.has(name));
      }),
    );

  /** Creates a team. False when one of that name already exists. */
  const create = (input: { name: string; description: string; createdBy: string }, now: number) =>
    db
      .run(
        "INSERT INTO teams (name, description, created_at, created_by) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO NOTHING",
        input.name,
        input.description,
        now,
        input.createdBy,
      )
      .pipe(Effect.map((changes) => changes > 0));

  /** Deletes a team. False when there was none. */
  const remove = (name: string) =>
    db.run("DELETE FROM teams WHERE name = ?", name).pipe(Effect.map((changes) => changes > 0));

  return { list, exists, unknown, create, remove };
};

export type Teams = ReturnType<typeof make>;
