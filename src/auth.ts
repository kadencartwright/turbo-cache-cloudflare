/**
 * Sign-in for the admin UI: passkeys and magic links, on Better Auth.
 *
 * There are no passwords and no self-service sign-up. A person exists because
 * an administrator invited them (or because they are the first administrator,
 * let in by the setup token). They first arrive through a magic link, and add
 * a passkey once signed in.
 *
 * Better Auth's own endpoint for requesting a magic link is not exposed. Every
 * link is made here, by `signInLink`, so the caller decides whether it is
 * emailed or handed to an administrator to pass on.
 */
import { BetterAuth } from "@alchemy.run/better-auth";
import { passkey } from "@better-auth/passkey";
import { admin, magicLink } from "better-auth/plugins";
import * as Effect from "effect/Effect";
import { type Role, roleOf } from "./roles.ts";

export const AUTH_PATH = "/api/auth";

/** Seconds a magic link can be used after it is made. It works once. */
export const LINK_SECONDS = 60 * 60;

/** A person who can sign in. */
export interface User {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly disabled: boolean;
  readonly createdAt: number;
}

const toUser = (row: Record<string, unknown>): User => ({
  id: String(row.id),
  email: String(row.email),
  name: String(row.name ?? ""),
  role: roleOf(row.role),
  disabled: Boolean(row.banned),
  createdAt: new Date(row.createdAt as string | number | Date).getTime(),
});

export const make = Effect.gen(function* () {
  // Links being made right now, by nonce. `sendMagicLink` fills in the one it
  // is asked for and nothing else, so a link never leaves except to its caller.
  const pending = new Map<string, string | undefined>();

  const auth = yield* BetterAuth({
    appName: "Turbo Cache",
    basePath: AUTH_PATH,
    // The Worker only lets auth requests through on its own hostname (see
    // `worker.ts`), so the request's host is the base URL.
    baseURL: { allowedHosts: ["*", "*:*"] },
    // For the same reason, the only origin a browser may call from is the one it is calling.
    trustedOrigins: (request) => (request === undefined ? [] : [new URL(request.url).origin]),
    emailAndPassword: { enabled: false },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24 },
    plugins: [
      // Adds `role` and `banned` to users and refuses sessions to banned ones.
      // Its HTTP endpoints are not exposed: users are managed through `/api/users`.
      admin({ defaultRole: "reader", adminRoles: ["admin"] }),
      magicLink({
        disableSignUp: true,
        expiresIn: LINK_SECONDS,
        sendMagicLink: async ({ url, metadata }) => {
          const nonce: unknown = metadata?.nonce;
          if (typeof nonce === "string" && pending.has(nonce)) pending.set(nonce, url);
        },
      }),
      passkey({ rpName: "Turbo Cache" }),
    ],
  });

  const context = auth.auth.pipe(Effect.flatMap((instance) => Effect.promise(() => instance.$context)));

  /**
   * A one-time sign-in link for an existing user, or `undefined` when there
   * is no such user. `headers` are the current request's: they say which
   * hostname the link is for.
   */
  const signInLink = (email: string, headers: Headers) =>
    Effect.suspend(() => {
      const nonce = crypto.randomUUID();
      pending.set(nonce, undefined);
      return auth.api
        .signInMagicLink({
          body: { email, callbackURL: "/", errorCallbackURL: "/?error=link", metadata: { nonce } },
          headers,
        })
        .pipe(
          Effect.ignore,
          Effect.map(() => pending.get(nonce)),
          Effect.ensuring(Effect.sync(() => pending.delete(nonce))),
        );
    });

  const findByEmail = (email: string) =>
    context.pipe(
      Effect.flatMap((ctx) => Effect.promise(() => ctx.internalAdapter.findUserByEmail(email))),
      Effect.map((found) => (found === null ? undefined : toUser(found.user))),
    );

  const findById = (id: string) =>
    context.pipe(
      Effect.flatMap((ctx) => Effect.promise(() => ctx.internalAdapter.findUserById(id))),
      Effect.map((user) => (user === null ? undefined : toUser(user))),
    );

  const create = (input: { email: string; name: string; role: Role }) =>
    context.pipe(
      Effect.flatMap((ctx) =>
        Effect.promise(() =>
          ctx.internalAdapter.createUser(
            { email: input.email, name: input.name, emailVerified: true, role: input.role },
            { method: "admin" },
          ),
        ),
      ),
      Effect.map(toUser),
    );

  const list = context.pipe(
    Effect.flatMap((ctx) =>
      Effect.promise(() =>
        ctx.internalAdapter.listUsers(1000, 0, { field: "createdAt", direction: "asc" }),
      ),
    ),
    Effect.map((users) => users.map(toUser)),
  );

  const update = (id: string, change: { role?: Role; name?: string; disabled?: boolean }) =>
    context.pipe(
      Effect.flatMap((ctx) =>
        Effect.promise(() =>
          ctx.internalAdapter.updateUser(id, {
            ...(change.role === undefined ? {} : { role: change.role }),
            ...(change.name === undefined ? {} : { name: change.name }),
            ...(change.disabled === undefined
              ? {}
              : { banned: change.disabled, banReason: null, banExpires: null }),
          }),
        ),
      ),
      Effect.map(toUser),
    );

  /** Signs a user out everywhere. */
  const revokeSessions = (id: string) =>
    context.pipe(
      Effect.flatMap((ctx) => Effect.promise(() => ctx.internalAdapter.deleteUserSessions(id))),
    );

  /** Deletes a user with their sessions, sign-in methods and passkeys. */
  const remove = (id: string) =>
    context.pipe(
      Effect.flatMap((ctx) =>
        Effect.promise(async () => {
          await ctx.internalAdapter.deleteUserSessions(id);
          await ctx.internalAdapter.deleteAccounts(id);
          await ctx.adapter.deleteMany({ model: "passkey", where: [{ field: "userId", value: id }] });
          await ctx.internalAdapter.deleteUser(id);
        }),
      ),
    );

  /** How many passkeys each user has. */
  const passkeyCounts = context.pipe(
    Effect.flatMap((ctx) =>
      Effect.promise(() => ctx.adapter.findMany<{ userId: string }>({ model: "passkey", limit: 5000 })),
    ),
    Effect.map((rows) => {
      const counts = new Map<string, number>();
      for (const row of rows) counts.set(row.userId, (counts.get(row.userId) ?? 0) + 1);
      return counts;
    }),
  );

  /** The signed-in user of the current request, unless disabled. */
  const currentUser = auth.getSession().pipe(
    Effect.map((session) => {
      if (session === null) return undefined;
      const user = toUser(session.user as Record<string, unknown>);
      return user.disabled ? undefined : user;
    }),
    Effect.orElseSucceed(() => undefined),
  );

  return {
    /** Better Auth's own routes, mounted under {@link AUTH_PATH}. */
    fetch: auth.fetch,
    currentUser,
    signInLink,
    findByEmail,
    findById,
    create,
    list,
    update,
    revokeSessions,
    remove,
    passkeyCounts,
  };
});

export type Auth = Effect.Success<typeof make>;
