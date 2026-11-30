/**
 * The admin UI's client for the Worker's API, on the same origin. The session
 * is a cookie the browser sends by itself.
 */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { Effect, Schema } from "effect";

/** A failed request. `status` 0 means the request never got an answer. */
export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  status: Schema.Number,
  message: Schema.String,
}) {}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const call = (method: Method, path: string, body?: unknown) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(path, {
        method,
        signal,
        credentials: "same-origin",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = (await response.json().catch(() => null)) as unknown;
      return { status: response.status, json };
    },
    catch: () => new ApiError({ status: 0, message: "The cache could not be reached." }),
  }).pipe(
    Effect.flatMap(({ status, json }) => {
      if (status >= 200 && status < 300) return Effect.succeed(json);
      const body = json as { error?: { message?: string }; message?: string } | null;
      const message = body?.error?.message ?? body?.message ?? `Request failed (${status}).`;
      return Effect.fail(new ApiError({ status, message }));
    }),
  );

const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema as never)(value).pipe(
      Effect.mapError(
        () => new ApiError({ status: 200, message: "The cache sent an unexpected answer." }),
      ),
    ) as Effect.Effect<S["Type"], ApiError>;

export const Role = Schema.Literals(["admin", "writer", "reader"]);
export type Role = typeof Role.Type;
export const Access = Schema.Literals(["read", "write"]);
export type Access = typeof Access.Type;

export const User = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  role: Role,
  disabled: Schema.Boolean,
  createdAt: Schema.Number,
  /** Teams they may use the cache for. `null` means every team. */
  teams: Schema.NullOr(Schema.Array(Schema.String)),
});
export type User = typeof User.Type;

export const ListedUser = Schema.Struct({
  ...User.fields,
  passkeys: Schema.Number,
  tokens: Schema.Number,
});
export type ListedUser = typeof ListedUser.Type;

export const Token = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  userEmail: Schema.NullOr(Schema.String),
  name: Schema.String,
  prefix: Schema.String,
  access: Access,
  teams: Schema.NullOr(Schema.Array(Schema.String)),
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  revokedAt: Schema.NullOr(Schema.Number),
  lastUsedAt: Schema.NullOr(Schema.Number),
});
export type Token = typeof Token.Type;

export const AuditEvent = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  actor: Schema.NullOr(Schema.String),
  action: Schema.String,
  target: Schema.NullOr(Schema.String),
  detail: Schema.Unknown,
});
export type AuditEvent = typeof AuditEvent.Type;

export const Passkey = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.NullOr(Schema.Unknown)),
});
export type Passkey = typeof Passkey.Type;

/** A sign-in link an administrator asked for, and whether it was also emailed. */
export const Delivery = Schema.Struct({
  link: Schema.optional(Schema.String),
  emailed: Schema.Boolean,
});

// ---------------------------------------------------------------- session

export const config = call("GET", "/api/config").pipe(
  Effect.flatMap(decode(Schema.Struct({ emailEnabled: Schema.Boolean }))),
);

/** The signed-in user, or `null` when nobody is signed in. */
export const me = call("GET", "/api/me").pipe(
  Effect.flatMap(decode(Schema.Struct({ user: User }))),
  Effect.map((body) => body.user as User | null),
  Effect.catch((error) => (error.status === 401 ? Effect.succeed(null) : Effect.fail(error))),
);

export const setup = (token: string) =>
  call("POST", "/api/setup", { token }).pipe(
    Effect.flatMap(decode(Schema.Struct({ url: Schema.String }))),
    Effect.map((body) => body.url),
  );

export const requestLink = (email: string) => call("POST", "/api/sign-in/link", { email });

export const signOut = call("POST", "/api/auth/sign-out", {});
export const signOutElsewhere = call("POST", "/api/auth/revoke-other-sessions", {});
export const rename = (name: string) => call("PATCH", "/api/me", { name });

// ---------------------------------------------------------------- passkeys

const ceremony = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: () =>
      new ApiError({ status: 0, message: "The passkey prompt was cancelled or failed." }),
  });

export const signInWithPasskey = Effect.gen(function* () {
  const options = yield* call("GET", "/api/auth/passkey/generate-authenticate-options");
  const result = yield* ceremony(() => startAuthentication({ optionsJSON: options as never }));
  const { clientExtensionResults: _, ...response } = result;
  yield* call("POST", "/api/auth/passkey/verify-authentication", { response });
});

export const addPasskey = (name: string) =>
  Effect.gen(function* () {
    const query = name === "" ? "" : `?name=${encodeURIComponent(name)}`;
    const options = yield* call("GET", `/api/auth/passkey/generate-register-options${query}`);
    const result = yield* ceremony(() => startRegistration({ optionsJSON: options as never }));
    const { clientExtensionResults: _, ...response } = result;
    yield* call("POST", "/api/auth/passkey/verify-registration", {
      response,
      ...(name === "" ? {} : { name }),
    });
  });

export const passkeys = call("GET", "/api/auth/passkey/list-user-passkeys").pipe(
  Effect.flatMap(decode(Schema.Array(Passkey))),
);

export const removePasskey = (id: string) =>
  call("POST", "/api/auth/passkey/delete-passkey", { id });

// ---------------------------------------------------------------- tokens

const Tokens = Schema.Struct({ tokens: Schema.Array(Token) });

export const tokens = call("GET", "/api/tokens").pipe(
  Effect.flatMap(decode(Tokens)),
  Effect.map((body) => body.tokens),
);

export const allTokens = call("GET", "/api/tokens?scope=all").pipe(
  Effect.flatMap(decode(Tokens)),
  Effect.map((body) => body.tokens),
);

export const createToken = (input: {
  name: string;
  access: Access;
  teams: ReadonlyArray<string> | null;
  expiresInDays: number | null;
}) =>
  call("POST", "/api/tokens", input).pipe(
    Effect.flatMap(decode(Schema.Struct({ token: Token, secret: Schema.String }))),
  );

export const revokeToken = (id: string) => call("DELETE", `/api/tokens/${id}`);

// ---------------------------------------------------------------- teams

export const Team = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  createdAt: Schema.Number,
  /** How many users are limited to it. Administrators only. */
  users: Schema.optional(Schema.Number),
});
export type Team = typeof Team.Type;

/** The teams the signed-in user may use: all of them, for an administrator. */
export const teams = call("GET", "/api/teams").pipe(
  Effect.flatMap(decode(Schema.Struct({ teams: Schema.Array(Team) }))),
  Effect.map((body) => body.teams),
);

export const createTeam = (input: { name: string; description: string }) =>
  call("POST", "/api/teams", input);

export const deleteTeam = (name: string) => call("DELETE", `/api/teams/${encodeURIComponent(name)}`);

// ---------------------------------------------------------------- users

export const users = call("GET", "/api/users").pipe(
  Effect.flatMap(decode(Schema.Struct({ users: Schema.Array(ListedUser) }))),
  Effect.map((body) => body.users),
);

export const invite = (input: {
  email: string;
  name: string;
  role: Role;
  teams: ReadonlyArray<string> | null;
}) =>
  call("POST", "/api/users", input).pipe(
    Effect.flatMap(decode(Schema.Struct({ user: ListedUser, ...Delivery.fields }))),
  );

export const updateUser = (
  id: string,
  change: { role?: Role; disabled?: boolean; teams?: ReadonlyArray<string> | null },
) =>
  call("PATCH", `/api/users/${id}`, change);

export const deleteUser = (id: string) => call("DELETE", `/api/users/${id}`);

export const newLink = (id: string) =>
  call("POST", `/api/users/${id}/link`, {}).pipe(Effect.flatMap(decode(Delivery)));

export const signOutUser = (id: string) => call("POST", `/api/users/${id}/sign-out`, {});

export const audit = call("GET", "/api/audit").pipe(
  Effect.flatMap(decode(Schema.Struct({ events: Schema.Array(AuditEvent) }))),
  Effect.map((body) => body.events),
);
