/** The D1 database as three small query helpers. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { Database } from "./resources.ts";

export type Bind = string | number | null;

export const make = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(Database);
  return {
    all: <T>(query: string, ...bind: Bind[]) =>
      d1
        .prepare(query)
        .bind(...bind)
        .all<T>()
        .pipe(Effect.map((result) => result.results ?? [])),
    first: <T>(query: string, ...bind: Bind[]) => d1.prepare(query).bind(...bind).first<T>(),
    /** Runs a statement and returns how many rows it changed. */
    run: (query: string, ...bind: Bind[]) =>
      d1
        .prepare(query)
        .bind(...bind)
        .run()
        .pipe(Effect.map((result) => result.meta?.changes ?? 0)),
  };
});

export type Db = Effect.Success<typeof make>;
