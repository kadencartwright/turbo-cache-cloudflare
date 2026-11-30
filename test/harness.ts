/**
 * Shared by the integration suites: the cache deployed to local emulators
 * (workerd and a local R2, no Cloudflare account), and a small client that
 * sends what turbo sends.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as TurboCache from "../src/index.ts";

export const Stack = Alchemy.Stack(
  "TurboCacheTest",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  TurboCache.outputs,
);

export const ADMIN_EMAIL = "admin@example.com";

/** A signed-in browser, as far as the API can tell: its cookies and its origin. */
export interface Session {
  readonly url: string;
  readonly cookie: string;
}

/** Follows a sign-in link the way a browser does and keeps the session cookie. */
export const signIn = (url: string, link: string) =>
  Effect.promise(async (): Promise<Session> => {
    const response = await fetch(link, { redirect: "manual" });
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    if (response.status !== 302 || cookie === "") {
      throw new Error(`sign-in link did not sign in: ${response.status} ${await response.text()}`);
    }
    return { url, cookie };
  });

/** One admin API request from a session (or from nobody). */
export const api = (
  session: Session | { url: string; cookie?: undefined },
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  Effect.promise(() =>
    fetch(new URL(path, session.url), {
      method,
      redirect: "manual",
      headers: {
        origin: new URL(session.url).origin,
        ...(session.cookie === undefined ? {} : { cookie: session.cookie }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

/** Signs in as the first administrator with the stage's setup token. */
export const setup = (url: string, setupUrl: string) =>
  Effect.gen(function* () {
    const token = setupUrl.slice(setupUrl.indexOf("#") + 1);
    const response = yield* api({ url }, "POST", "/api/setup", { token });
    const { url: link } = yield* jsonOf<{ url: string }>(response);
    return yield* signIn(url, link);
  });

export const createToken = (
  session: Session,
  input: { name: string; access: "read" | "write"; teams?: string[]; expiresInDays?: number },
) =>
  api(session, "POST", "/api/tokens", input).pipe(
    Effect.flatMap((response) => jsonOf<{ secret: string; token: { id: string } }>(response)),
  );

/**
 * Teams every suite starts with. A cache request must name an existing team,
 * and `default` is the one a request without a team falls under.
 */
export const TEAMS = [
  "default", "readonly", "roundtrip", "team-a", "team-b", "team-c", "query", "roles", "web", "docs",
  "mobile", "api", "anything", "direct", "scoped", "turbo-signed", "turbo-readonly",
  "turbo-preflight", "turbo-presigned", "turbo-fallback",
] as const;

export const createTeam = (session: Session, name: string, description = "") =>
  api(session, "POST", "/api/teams", { name, description });

/**
 * A harness for one test file: the cache deployed locally, the first
 * administrator signed in, and a write and a read token of theirs. `stage`
 * keeps each file's local deployment apart.
 */
export const make = (stage: string) => {
  process.env.TURBO_CACHE_ADMIN_EMAIL = ADMIN_EMAIL;
  const api = Test.make({ providers: Cloudflare.providers(), dev: true, stage });
  const stack = api.beforeAll(
    api.deploy(Stack).pipe(
      Effect.flatMap((outputs) =>
        Effect.gen(function* () {
          const admin = yield* setup(outputs.url, outputs.setupUrl);
          for (const name of TEAMS) yield* createTeam(admin, name);
          const write = yield* createToken(admin, { name: "test write", access: "write" });
          const read = yield* createToken(admin, { name: "test read", access: "read" });
          return {
            ...outputs,
            admin,
            readWriteToken: write.secret,
            readOnlyToken: read.secret,
          };
        }),
      ),
    ),
  );
  api.afterAll(api.destroy(Stack));
  return { test: api.test, stack };
};

export interface CallOptions {
  readonly token?: string | undefined;
  readonly team?: string;
  readonly body?: BodyInit;
  readonly headers?: Record<string, string>;
}

/** One request to the cache, the way turbo addresses it. */
export const call = (base: string, method: string, path: string, options: CallOptions = {}) =>
  Effect.promise(() => {
    const url = new URL(path, base);
    if (options.team !== undefined) url.searchParams.set("slug", options.team);
    return fetch(url, {
      method,
      redirect: "manual",
      headers: {
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: options.body }),
    });
  });

export const bytes = (response: Response) =>
  Effect.promise(async () => new Uint8Array(await response.arrayBuffer()));

export const jsonOf = <A = unknown>(response: Response) =>
  Effect.promise(() => response.json() as Promise<A>);

/** Deterministic bytes that are not all the same, so truncation or reordering shows. */
export const payload = (size: number, seed = 1) => {
  const data = new Uint8Array(size);
  let state = seed;
  for (let i = 0; i < size; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    data[i] = state >>> 16;
  }
  return data;
};
