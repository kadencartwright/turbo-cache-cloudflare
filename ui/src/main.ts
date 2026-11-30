/**
 * The admin UI (Foldkit): Model, Messages, Commands and update. The view is
 * in view.ts.
 */
import { Effect, Schema } from "effect";
import { Command, type Runtime, type Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import * as Api from "./api.ts";

// MODEL

export const Page = Schema.Literals([
  "welcome",
  "tokens",
  "account",
  "users",
  "teams",
  "all-tokens",
  "audit",
]);
export type Page = typeof Page.Type;

/** A secret or link shown once, for the person to copy. */
export const Reveal = Schema.Struct({
  kind: Schema.Literals(["token", "link"]),
  title: Schema.String,
  value: Schema.String,
  note: Schema.String,
  /** A token's team limits, to suggest a `TURBO_TEAM`. */
  teams: Schema.NullOr(Schema.Array(Schema.String)),
  emailed: Schema.Boolean,
  copied: Schema.Boolean,
  copiedEnv: Schema.Boolean,
  /** The person has ticked that they saved it. A token cannot be dismissed before. */
  confirmed: Schema.Boolean,
});
export type Reveal = typeof Reveal.Type;

export const Model = Schema.Struct({
  phase: Schema.Literals(["loading", "setup", "anonymous", "ready"]),
  emailEnabled: Schema.Boolean,
  me: Schema.NullOr(Api.User),
  page: Page,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  reveal: Schema.NullOr(Reveal),
  // sign in
  loginEmail: Schema.String,
  loginSent: Schema.Boolean,
  // tokens
  tokens: Schema.Array(Api.Token),
  tokensLoaded: Schema.Boolean,
  allTokens: Schema.Array(Api.Token),
  tokenFilter: Schema.String,
  tokenStatus: Schema.String,
  welcomeSeen: Schema.Boolean,
  tokenName: Schema.String,
  tokenAccess: Api.Access,
  tokenTeams: Schema.Array(Schema.String),
  // teams
  teams: Schema.Array(Api.Team),
  teamsLoaded: Schema.Boolean,
  teamName: Schema.String,
  teamDescription: Schema.String,
  confirmDeleteTeam: Schema.NullOr(Schema.String),
  tokenDays: Schema.String,
  // users
  users: Schema.Array(Api.ListedUser),
  inviteEmail: Schema.String,
  inviteName: Schema.String,
  inviteRole: Api.Role,
  inviteTeams: Schema.Array(Schema.String),
  /** The user whose teams are being edited, and the ones ticked so far. */
  editTeams: Schema.NullOr(
    Schema.Struct({ id: Schema.String, selected: Schema.Array(Schema.String) }),
  ),
  confirmDelete: Schema.NullOr(Schema.String),
  deleteConfirmText: Schema.String,
  audit: Schema.Array(Api.AuditEvent),
  auditFilter: Schema.String,
  // account
  nameDraft: Schema.String,
  passkeys: Schema.Array(Api.Passkey),
  passkeysLoaded: Schema.Boolean,
  passkeyName: Schema.String,
});
export type Model = typeof Model.Type;

// MESSAGE

export const Message = defineMessageUnion({
  GotConfig: { emailEnabled: Schema.Boolean },
  GotMe: { user: Schema.NullOr(Api.User) },
  Failed: { error: Schema.String, status: Schema.Number },
  Succeeded: { notice: Schema.String },
  ShowedPage: { page: Page },
  DismissedNotice: {},
  DismissedReveal: {},
  ClickedCopy: {},
  Copied: {},
  ClickedCopyEnv: {},
  CopiedEnv: {},
  ToggledRevealConfirm: {},
  ChangedTokenFilter: { value: Schema.String },
  ChangedTokenStatus: { value: Schema.String },
  ChangedAuditFilter: { value: Schema.String },
  ChangedDeleteConfirm: { value: Schema.String },
  // sign in
  ChangedLoginEmail: { value: Schema.String },
  SubmittedLoginEmail: {},
  SentLink: {},
  ClickedPasskeySignIn: {},
  SignedIn: {},
  ClickedSignOut: {},
  SignedOut: {},
  ClickedSignOutElsewhere: {},
  // tokens
  GotTokens: { tokens: Schema.Array(Api.Token) },
  GotAllTokens: { tokens: Schema.Array(Api.Token) },
  ChangedTokenName: { value: Schema.String },
  ChangedTokenAccess: { value: Schema.String },
  ToggledTokenTeam: { name: Schema.String },
  GotTeams: { teams: Schema.Array(Api.Team) },
  ChangedTeamName: { value: Schema.String },
  ChangedTeamDescription: { value: Schema.String },
  SubmittedTeam: {},
  ChangedTeams: { notice: Schema.String },
  ClickedDeleteTeam: { name: Schema.String },
  CancelledDeleteTeam: {},
  ConfirmedDeleteTeam: { name: Schema.String },
  ChangedTokenDays: { value: Schema.String },
  SubmittedToken: {},
  CreatedToken: { token: Api.Token, secret: Schema.String },
  ClickedRevokeToken: { id: Schema.String },
  RevokedToken: {},
  // users
  GotUsers: { users: Schema.Array(Api.ListedUser) },
  ChangedInviteEmail: { value: Schema.String },
  ChangedInviteName: { value: Schema.String },
  ChangedInviteRole: { value: Schema.String },
  ToggledInviteTeam: { name: Schema.String },
  ClickedEditTeams: { id: Schema.String },
  ToggledEditTeam: { name: Schema.String },
  CancelledEditTeams: {},
  SubmittedEditTeams: {},
  SubmittedInvite: {},
  GotLink: { email: Schema.String, link: Schema.String, emailed: Schema.Boolean },
  ChangedUserRole: { id: Schema.String, value: Schema.String },
  ClickedSetDisabled: { id: Schema.String, disabled: Schema.Boolean },
  ClickedNewLink: { id: Schema.String, email: Schema.String },
  ClickedSignOutUser: { id: Schema.String },
  ClickedDeleteUser: { id: Schema.String },
  CancelledDeleteUser: {},
  ConfirmedDeleteUser: { id: Schema.String },
  ChangedUsers: { notice: Schema.String },
  GotAudit: { events: Schema.Array(Api.AuditEvent) },
  // account
  ChangedNameDraft: { value: Schema.String },
  SubmittedName: {},
  GotPasskeys: { passkeys: Schema.Array(Api.Passkey) },
  ChangedPasskeyName: { value: Schema.String },
  SubmittedPasskey: {},
  AddedPasskey: {},
  ClickedRemovePasskey: { id: Schema.String },
  RemovedPasskey: {},
});
export type Message = typeof Message.Type;

// COMMAND

const failed = (error: Api.ApiError) =>
  Effect.succeed(Message.Failed({ error: error.message, status: error.status }));

const FetchConfig = Command.define("FetchConfig", {
  messages: [Message.GotConfig],
  execute: Api.config.pipe(
    Effect.map(({ emailEnabled }) => Message.GotConfig({ emailEnabled })),
    Effect.catch(() => Effect.succeed(Message.GotConfig({ emailEnabled: false }))),
  ),
});

const FetchMe = Command.define("FetchMe", {
  messages: [Message.GotMe, Message.Failed],
  execute: Api.me.pipe(
    Effect.map((user) => Message.GotMe({ user })),
    Effect.catch(failed),
  ),
});

/** Trades the setup token in the address bar for a sign-in link, and follows it. */
const RunSetup = Command.define("RunSetup", {
  args: { token: Schema.String },
  messages: [Message.Failed],
  execute: ({ token }) =>
    Api.setup(token).pipe(
      Effect.tap((url) => Effect.sync(() => window.location.replace(url))),
      Effect.andThen(Effect.never),
      Effect.catch(failed),
    ),
});

const RequestLink = Command.define("RequestLink", {
  args: { email: Schema.String },
  messages: [Message.SentLink, Message.Failed],
  execute: ({ email }) =>
    Api.requestLink(email).pipe(Effect.as(Message.SentLink()), Effect.catch(failed)),
});

const PasskeySignIn = Command.define("PasskeySignIn", {
  messages: [Message.SignedIn, Message.Failed],
  execute: Api.signInWithPasskey.pipe(Effect.as(Message.SignedIn()), Effect.catch(failed)),
});

const SignOut = Command.define("SignOut", {
  messages: [Message.SignedOut],
  execute: Api.signOut.pipe(Effect.ignore, Effect.as(Message.SignedOut())),
});

const SignOutElsewhere = Command.define("SignOutElsewhere", {
  messages: [Message.Succeeded, Message.Failed],
  execute: Api.signOutElsewhere.pipe(
    Effect.as(Message.Succeeded({ notice: "Signed out everywhere else." })),
    Effect.catch(failed),
  ),
});

const FetchTokens = Command.define("FetchTokens", {
  messages: [Message.GotTokens, Message.Failed],
  execute: Api.tokens.pipe(
    Effect.map((tokens) => Message.GotTokens({ tokens })),
    Effect.catch(failed),
  ),
});

const FetchAllTokens = Command.define("FetchAllTokens", {
  messages: [Message.GotAllTokens, Message.Failed],
  execute: Api.allTokens.pipe(
    Effect.map((tokens) => Message.GotAllTokens({ tokens })),
    Effect.catch(failed),
  ),
});

const CreateToken = Command.define("CreateToken", {
  args: {
    name: Schema.String,
    access: Api.Access,
    teams: Schema.NullOr(Schema.Array(Schema.String)),
    expiresInDays: Schema.NullOr(Schema.Number),
  },
  messages: [Message.CreatedToken, Message.Failed],
  execute: (input) =>
    Api.createToken(input).pipe(
      Effect.map(({ token, secret }) => Message.CreatedToken({ token, secret })),
      Effect.catch(failed),
    ),
});

const RevokeToken = Command.define("RevokeToken", {
  args: { id: Schema.String },
  messages: [Message.RevokedToken, Message.Failed],
  execute: ({ id }) =>
    Api.revokeToken(id).pipe(Effect.as(Message.RevokedToken()), Effect.catch(failed)),
});

const FetchTeams = Command.define("FetchTeams", {
  messages: [Message.GotTeams, Message.Failed],
  execute: Api.teams.pipe(
    Effect.map((teams) => Message.GotTeams({ teams })),
    Effect.catch(failed),
  ),
});

const CreateTeam = Command.define("CreateTeam", {
  args: { name: Schema.String, description: Schema.String },
  messages: [Message.ChangedTeams, Message.Failed],
  execute: (input) =>
    Api.createTeam(input).pipe(
      Effect.as(
        Message.ChangedTeams({
          notice: `Team ${input.name} created. Builds can use it as TURBO_TEAM now.`,
        }),
      ),
      Effect.catch(failed),
    ),
});

const DeleteTeam = Command.define("DeleteTeam", {
  args: { name: Schema.String },
  messages: [Message.ChangedTeams, Message.Failed],
  execute: ({ name }) =>
    Api.deleteTeam(name).pipe(
      Effect.as(
        Message.ChangedTeams({
          notice: `Team ${name} deleted. Requests for it are refused from now on.`,
        }),
      ),
      Effect.catch(failed),
    ),
});

const FetchUsers = Command.define("FetchUsers", {
  messages: [Message.GotUsers, Message.Failed],
  execute: Api.users.pipe(
    Effect.map((users) => Message.GotUsers({ users })),
    Effect.catch(failed),
  ),
});

const SetTeams = Command.define("SetTeams", {
  args: { id: Schema.String, teams: Schema.NullOr(Schema.Array(Schema.String)) },
  messages: [Message.ChangedUsers, Message.Failed],
  execute: ({ id, teams }) =>
    Api.updateUser(id, { teams }).pipe(
      Effect.as(
        Message.ChangedUsers({
          notice:
            teams === null
              ? "They may now use every team."
              : `They may now use only: ${teams.join(", ")}. This applies to all their tokens immediately.`,
        }),
      ),
      Effect.catch(failed),
    ),
});

const Invite = Command.define("Invite", {
  args: {
    email: Schema.String,
    name: Schema.String,
    role: Api.Role,
    teams: Schema.NullOr(Schema.Array(Schema.String)),
  },
  messages: [Message.GotLink, Message.Failed],
  execute: (input) =>
    Api.invite(input).pipe(
      Effect.map((body) =>
        Message.GotLink({ email: body.user.email, link: body.link ?? "", emailed: body.emailed }),
      ),
      Effect.catch(failed),
    ),
});

const UpdateUser = Command.define("UpdateUser", {
  args: {
    id: Schema.String,
    role: Schema.NullOr(Api.Role),
    disabled: Schema.NullOr(Schema.Boolean),
    notice: Schema.String,
  },
  messages: [Message.ChangedUsers, Message.Failed],
  execute: ({ id, role, disabled, notice }) =>
    Api.updateUser(id, {
      ...(role === null ? {} : { role }),
      ...(disabled === null ? {} : { disabled }),
    }).pipe(Effect.as(Message.ChangedUsers({ notice })), Effect.catch(failed)),
});

const NewLink = Command.define("NewLink", {
  args: { id: Schema.String, email: Schema.String },
  messages: [Message.GotLink, Message.Failed],
  execute: ({ id, email }) =>
    Api.newLink(id).pipe(
      Effect.map((body) =>
        Message.GotLink({ email, link: body.link ?? "", emailed: body.emailed }),
      ),
      Effect.catch(failed),
    ),
});

const SignOutUser = Command.define("SignOutUser", {
  args: { id: Schema.String },
  messages: [Message.ChangedUsers, Message.Failed],
  execute: ({ id }) =>
    Api.signOutUser(id).pipe(
      Effect.as(Message.ChangedUsers({ notice: "Signed them out everywhere." })),
      Effect.catch(failed),
    ),
});

const DeleteUser = Command.define("DeleteUser", {
  args: { id: Schema.String },
  messages: [Message.ChangedUsers, Message.Failed],
  execute: ({ id }) =>
    Api.deleteUser(id).pipe(
      Effect.as(Message.ChangedUsers({ notice: "Deleted the user and revoked their tokens." })),
      Effect.catch(failed),
    ),
});

const FetchAudit = Command.define("FetchAudit", {
  messages: [Message.GotAudit, Message.Failed],
  execute: Api.audit.pipe(
    Effect.map((events) => Message.GotAudit({ events })),
    Effect.catch(failed),
  ),
});

const Rename = Command.define("Rename", {
  args: { name: Schema.String },
  messages: [Message.GotMe, Message.Failed],
  execute: ({ name }) =>
    Api.rename(name).pipe(
      Effect.andThen(Api.me),
      Effect.map((user) => Message.GotMe({ user })),
      Effect.catch(failed),
    ),
});

const FetchPasskeys = Command.define("FetchPasskeys", {
  messages: [Message.GotPasskeys, Message.Failed],
  execute: Api.passkeys.pipe(
    Effect.map((passkeys) => Message.GotPasskeys({ passkeys })),
    Effect.catch(failed),
  ),
});

const AddPasskey = Command.define("AddPasskey", {
  args: { name: Schema.String },
  messages: [Message.AddedPasskey, Message.Failed],
  execute: ({ name }) =>
    Api.addPasskey(name).pipe(Effect.as(Message.AddedPasskey()), Effect.catch(failed)),
});

const RemovePasskey = Command.define("RemovePasskey", {
  args: { id: Schema.String },
  messages: [Message.RemovedPasskey, Message.Failed],
  execute: ({ id }) =>
    Api.removePasskey(id).pipe(Effect.as(Message.RemovedPasskey()), Effect.catch(failed)),
});

const Copy = Command.define("Copy", {
  args: { text: Schema.String, env: Schema.Boolean },
  messages: [Message.Copied, Message.CopiedEnv, Message.Failed],
  execute: ({ text, env }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.as(env ? Message.CopiedEnv() : Message.Copied()),
      Effect.catch(() =>
        Effect.succeed(Message.Failed({ error: "Could not copy. Select the text instead.", status: 0 })),
      ),
    ),
});

// UPDATE

type R = Update.Return<Model, Message>;

const isRole = Schema.is(Api.Role);
const isAccess = Schema.is(Api.Access);

/** What each page needs loaded when it is shown. */
const pageCommands = (page: Page) =>
  page === "tokens" || page === "welcome"
    ? [FetchTokens(), FetchTeams()]
    : page === "account"
      ? [FetchPasskeys()]
      : page === "users"
        ? [FetchUsers(), FetchTeams()]
        : page === "teams"
          ? [FetchTeams()]
          : page === "all-tokens"
            ? [FetchAllTokens()]
            : [FetchAudit()];

const signedOutModel = (model: Model, notice: string): Model => ({
  ...model,
  phase: "anonymous",
  me: null,
  page: "tokens",
  notice,
  error: "",
  busy: false,
  reveal: null,
  tokens: [],
  tokensLoaded: false,
  allTokens: [],
  users: [],
  audit: [],
  passkeys: [],
  passkeysLoaded: false,
  loginSent: false,
  confirmDelete: null,
  confirmDeleteTeam: null,
  editTeams: null,
  teams: [],
  teamsLoaded: false,
  welcomeSeen: false,
});

/** Ticks or unticks one name in a list. */
const toggle = (names: ReadonlyArray<string>, name: string): ReadonlyArray<string> =>
  names.includes(name) ? names.filter((other) => other !== name) : [...names, name];

/** A ticked list as the API wants it: nothing ticked means no limit. */
const limit = (names: ReadonlyArray<string>): ReadonlyArray<string> | null =>
  names.length === 0 ? null : names;

/** The environment variables turbo needs, for a token just created. */
export const envBlock = (reveal: Reveal) =>
  [
    `TURBO_API=${window.location.origin}`,
    `TURBO_TEAM=${reveal.teams?.[0] ?? "<a team name>"}`,
    `TURBO_TOKEN=${reveal.value}`,
  ].join("\n");

/**
 * Someone with no passkey and no token has just arrived for the first time:
 * show them what to do first, once.
 */
const maybeWelcome = (model: Model): Model =>
  model.passkeysLoaded &&
  model.tokensLoaded &&
  !model.welcomeSeen &&
  model.page === "tokens" &&
  model.passkeys.length === 0 &&
  model.tokens.length === 0
    ? { ...model, page: "welcome", welcomeSeen: true }
    : model;

export const update = (model: Model, message: Message): R =>
  Message.match<R>(message, {
    GotConfig: ({ emailEnabled }) => ({ model: { ...model, emailEnabled } }),
    GotMe: ({ user }) =>
      user === null
        ? { model: model.phase === "setup" ? model : { ...model, phase: "anonymous", me: null } }
        : {
            model: { ...model, phase: "ready", me: user, nameDraft: user.name, busy: false },
            commands:
              model.phase === "ready"
                ? []
                : [
                    ...pageCommands(model.page),
                    FetchPasskeys(),
                    FetchTeams(),
                    // Administrators see counts for these in the navigation.
                    ...(user.role === "admin" ? [FetchUsers(), FetchAllTokens()] : []),
                  ],
          },
    Failed: ({ error, status }) =>
      status === 401 && model.phase === "ready"
        ? { model: signedOutModel(model, "You were signed out. Sign in again.") }
        : { model: { ...model, error, notice: "", busy: false } },
    Succeeded: ({ notice }) => ({ model: { ...model, notice, error: "", busy: false } }),
    ShowedPage: ({ page }) => ({
      model: { ...model, page, error: "", notice: "", confirmDelete: null, welcomeSeen: true },
      commands: pageCommands(page),
    }),
    DismissedNotice: () => ({ model: { ...model, notice: "", error: "" } }),
    // A token's secret cannot be shown again, so it only goes away once they say they have it.
    DismissedReveal: () =>
      model.reveal !== null && model.reveal.kind === "token" && !model.reveal.confirmed
        ? { model }
        : { model: { ...model, reveal: null } },
    ClickedCopy: () =>
      model.reveal === null
        ? { model }
        : { model, commands: [Copy({ text: model.reveal.value, env: false })] },
    ClickedCopyEnv: () =>
      model.reveal === null
        ? { model }
        : { model, commands: [Copy({ text: envBlock(model.reveal), env: true })] },
    CopiedEnv: () => ({
      model: {
        ...model,
        reveal: model.reveal === null ? null : { ...model.reveal, copiedEnv: true },
      },
    }),
    ToggledRevealConfirm: () => ({
      model: {
        ...model,
        reveal:
          model.reveal === null ? null : { ...model.reveal, confirmed: !model.reveal.confirmed },
      },
    }),
    ChangedTokenFilter: ({ value }) => ({ model: { ...model, tokenFilter: value } }),
    ChangedTokenStatus: ({ value }) => ({ model: { ...model, tokenStatus: value } }),
    ChangedAuditFilter: ({ value }) => ({ model: { ...model, auditFilter: value } }),
    ChangedDeleteConfirm: ({ value }) => ({ model: { ...model, deleteConfirmText: value } }),
    Copied: () => ({
      model: { ...model, reveal: model.reveal === null ? null : { ...model.reveal, copied: true } },
    }),

    ChangedLoginEmail: ({ value }) => ({ model: { ...model, loginEmail: value, loginSent: false } }),
    SubmittedLoginEmail: () =>
      model.busy || model.loginEmail.trim() === ""
        ? { model }
        : {
            model: { ...model, busy: true, error: "", notice: "" },
            commands: [RequestLink({ email: model.loginEmail.trim() })],
          },
    SentLink: () => ({ model: { ...model, busy: false, loginSent: true } }),
    ClickedPasskeySignIn: () =>
      model.busy
        ? { model }
        : { model: { ...model, busy: true, error: "", notice: "" }, commands: [PasskeySignIn()] },
    SignedIn: () => ({ model: { ...model, phase: "loading", busy: false }, commands: [FetchMe()] }),
    ClickedSignOut: () => ({ model, commands: [SignOut()] }),
    SignedOut: () => ({ model: signedOutModel(model, "You are signed out.") }),
    ClickedSignOutElsewhere: () => ({ model, commands: [SignOutElsewhere()] }),

    GotTokens: ({ tokens }) => ({ model: maybeWelcome({ ...model, tokens, tokensLoaded: true }) }),
    GotAllTokens: ({ tokens }) => ({ model: { ...model, allTokens: tokens } }),
    ChangedTokenName: ({ value }) => ({ model: { ...model, tokenName: value } }),
    ChangedTokenAccess: ({ value }) =>
      isAccess(value) ? { model: { ...model, tokenAccess: value } } : { model },
    ToggledTokenTeam: ({ name }) => ({
      model: { ...model, tokenTeams: toggle(model.tokenTeams, name) },
    }),
    GotTeams: ({ teams }) => ({ model: { ...model, teams, teamsLoaded: true } }),
    ChangedTeamName: ({ value }) => ({ model: { ...model, teamName: value } }),
    ChangedTeamDescription: ({ value }) => ({ model: { ...model, teamDescription: value } }),
    SubmittedTeam: () =>
      model.busy || model.teamName.trim() === ""
        ? { model }
        : {
            model: { ...model, busy: true, error: "", notice: "" },
            commands: [
              CreateTeam({ name: model.teamName.trim(), description: model.teamDescription.trim() }),
            ],
          },
    ChangedTeams: ({ notice }) => ({
      model: { ...model, busy: false, notice, error: "", teamName: "", teamDescription: "" },
      commands: [FetchTeams()],
    }),
    ClickedDeleteTeam: ({ name }) => ({
      model: { ...model, confirmDeleteTeam: name, deleteConfirmText: "", error: "", notice: "" },
    }),
    CancelledDeleteTeam: () => ({ model: { ...model, confirmDeleteTeam: null } }),
    // Deleting needs the team's name typed out, here as well as in the view.
    ConfirmedDeleteTeam: ({ name }) =>
      model.deleteConfirmText.trim() === name
        ? { model: { ...model, confirmDeleteTeam: null }, commands: [DeleteTeam({ name })] }
        : { model },
    ChangedTokenDays: ({ value }) => ({ model: { ...model, tokenDays: value } }),
    SubmittedToken: () =>
      model.busy || model.tokenName.trim() === ""
        ? { model }
        : {
            model: { ...model, busy: true, error: "", notice: "" },
            commands: [
              CreateToken({
                name: model.tokenName.trim(),
                access: model.tokenAccess,
                teams: limit(model.tokenTeams),
                expiresInDays: model.tokenDays === "" ? null : Number(model.tokenDays),
              }),
            ],
          },
    CreatedToken: ({ token, secret }) => ({
      model: {
        ...model,
        busy: false,
        tokenName: "",
        tokenTeams: [],
        reveal: {
          kind: "token",
          title: token.name,
          value: secret,
          note: [
            token.access === "write" ? "Read & write" : "Read only",
            token.expiresAt === null
              ? "Never expires"
              : `Expires ${new Date(token.expiresAt).toLocaleDateString()}`,
          ].join(" · "),
          // Unlimited tokens still only work for their owner's teams.
          teams:
            token.teams ??
            model.me?.teams ??
            (model.teams.length === 0 ? null : model.teams.map((team) => team.name)),
          emailed: false,
          copied: false,
          copiedEnv: false,
          confirmed: false,
        },
      },
      commands: [FetchTokens(), ...(model.me?.role === "admin" ? [FetchAllTokens()] : [])],
    }),
    ClickedRevokeToken: ({ id }) => ({ model, commands: [RevokeToken({ id })] }),
    RevokedToken: () => ({
      model: { ...model, notice: "Token revoked. It stopped working immediately.", error: "" },
      commands: [FetchTokens(), ...(model.me?.role === "admin" ? [FetchAllTokens()] : [])],
    }),

    GotUsers: ({ users }) => ({ model: { ...model, users } }),
    ChangedInviteEmail: ({ value }) => ({ model: { ...model, inviteEmail: value } }),
    ChangedInviteName: ({ value }) => ({ model: { ...model, inviteName: value } }),
    ChangedInviteRole: ({ value }) =>
      isRole(value) ? { model: { ...model, inviteRole: value } } : { model },
    ToggledInviteTeam: ({ name }) => ({
      model: { ...model, inviteTeams: toggle(model.inviteTeams, name) },
    }),
    // A team that was deleted is dropped from the ticked ones: it can no longer be assigned.
    ClickedEditTeams: ({ id }) => ({
      model: {
        ...model,
        editTeams: {
          id,
          selected: (model.users.find((u) => u.id === id)?.teams ?? []).filter((name) =>
            model.teams.some((team) => team.name === name),
          ),
        },
      },
    }),
    ToggledEditTeam: ({ name }) => ({
      model: {
        ...model,
        editTeams:
          model.editTeams === null
            ? null
            : { ...model.editTeams, selected: toggle(model.editTeams.selected, name) },
      },
    }),
    CancelledEditTeams: () => ({ model: { ...model, editTeams: null } }),
    SubmittedEditTeams: () =>
      model.editTeams === null
        ? { model }
        : {
            model: { ...model, editTeams: null },
            commands: [
              SetTeams({ id: model.editTeams.id, teams: limit(model.editTeams.selected) }),
            ],
          },
    SubmittedInvite: () =>
      model.busy || model.inviteEmail.trim() === ""
        ? { model }
        : {
            model: { ...model, busy: true, error: "", notice: "" },
            commands: [
              Invite({
                email: model.inviteEmail.trim(),
                name: model.inviteName.trim(),
                role: model.inviteRole,
                teams: limit(model.inviteTeams),
              }),
            ],
          },
    GotLink: ({ email, link, emailed }) => ({
      model: {
        ...model,
        busy: false,
        inviteEmail: "",
        inviteName: "",
        inviteTeams: [],
        notice: emailed ? `Emailed a sign-in link to ${email}.` : "",
        reveal:
          link === ""
            ? null
            : {
                kind: "link",
                title: email,
                value: link,
                note: emailed
                  ? "It was also emailed to them. You can send it yourself as well. It works once and expires in an hour."
                  : "Send it to them yourself. It works once and expires in an hour.",
                teams: null,
                emailed,
                copied: false,
                copiedEnv: false,
                confirmed: true,
              },
      },
      commands: [FetchUsers()],
    }),
    ChangedUserRole: ({ id, value }) =>
      isRole(value)
        ? {
            model,
            commands: [
              UpdateUser({ id, role: value, disabled: null, notice: `Role changed to ${value}.` }),
            ],
          }
        : { model },
    ClickedSetDisabled: ({ id, disabled }) => ({
      model,
      commands: [
        UpdateUser({
          id,
          role: null,
          disabled,
          notice: disabled
            ? "Disabled. Their sessions ended and their tokens stopped working."
            : "Enabled. Their tokens work again; they need a new sign-in link.",
        }),
      ],
    }),
    ClickedNewLink: ({ id, email }) => ({ model, commands: [NewLink({ id, email })] }),
    ClickedSignOutUser: ({ id }) => ({ model, commands: [SignOutUser({ id })] }),
    ClickedDeleteUser: ({ id }) => ({
      model: { ...model, confirmDelete: id, deleteConfirmText: "", error: "", notice: "" },
    }),
    CancelledDeleteUser: () => ({ model: { ...model, confirmDelete: null } }),
    // Deleting needs the user's email typed out, here as well as in the view.
    ConfirmedDeleteUser: ({ id }) =>
      model.users.find((user) => user.id === id)?.email === model.deleteConfirmText.trim()
        ? { model: { ...model, confirmDelete: null }, commands: [DeleteUser({ id })] }
        : { model },
    ChangedUsers: ({ notice }) => ({
      model: { ...model, notice, error: "" },
      // Their own teams may be what changed, so who they are is fetched again too.
      commands: [FetchUsers(), FetchAllTokens(), FetchMe()],
    }),
    GotAudit: ({ events }) => ({ model: { ...model, audit: events } }),

    ChangedNameDraft: ({ value }) => ({ model: { ...model, nameDraft: value } }),
    SubmittedName: () =>
      model.nameDraft.trim() === ""
        ? { model }
        : { model, commands: [Rename({ name: model.nameDraft.trim() })] },
    GotPasskeys: ({ passkeys }) => ({
      model: maybeWelcome({ ...model, passkeys, passkeysLoaded: true }),
    }),
    ChangedPasskeyName: ({ value }) => ({ model: { ...model, passkeyName: value } }),
    SubmittedPasskey: () =>
      model.busy
        ? { model }
        : {
            model: { ...model, busy: true, error: "", notice: "" },
            commands: [AddPasskey({ name: model.passkeyName.trim() })],
          },
    AddedPasskey: () => ({
      model: {
        ...model,
        busy: false,
        passkeyName: "",
        notice: "Passkey added. You can sign in with it from now on.",
      },
      commands: [FetchPasskeys()],
    }),
    ClickedRemovePasskey: ({ id }) => ({ model, commands: [RemovePasskey({ id })] }),
    RemovedPasskey: () => ({
      model: { ...model, notice: "Passkey removed.", error: "" },
      commands: [FetchPasskeys()],
    }),
  });

// INIT

const emptyModel: Model = {
  phase: "loading",
  emailEnabled: false,
  me: null,
  page: "tokens",
  notice: "",
  error: "",
  busy: false,
  reveal: null,
  loginEmail: "",
  loginSent: false,
  tokens: [],
  tokensLoaded: false,
  allTokens: [],
  tokenFilter: "",
  tokenStatus: "all",
  welcomeSeen: false,
  tokenName: "",
  tokenAccess: "read",
  tokenTeams: [],
  teams: [],
  teamsLoaded: false,
  teamName: "",
  teamDescription: "",
  confirmDeleteTeam: null,
  tokenDays: "90",
  users: [],
  inviteEmail: "",
  inviteName: "",
  inviteRole: "reader",
  inviteTeams: [],
  editTeams: null,
  confirmDelete: null,
  deleteConfirmText: "",
  audit: [],
  auditFilter: "",
  nameDraft: "",
  passkeys: [],
  passkeysLoaded: false,
  passkeyName: "",
};

export const init: Runtime.ApplicationInit<Model, Message> = () => {
  const { pathname, hash, search } = window.location;
  // The setup link carries its token after the `#`, which browsers never send.
  if (pathname === "/setup" && hash.length > 1) {
    const token = hash.slice(1);
    window.history.replaceState(null, "", "/setup");
    return { model: { ...emptyModel, phase: "setup" }, commands: [RunSetup({ token })] };
  }
  const linkFailed = new URLSearchParams(search).has("error");
  if (linkFailed || pathname !== "/") window.history.replaceState(null, "", "/");
  return {
    model: {
      ...emptyModel,
      error: linkFailed
        ? "That sign-in link has expired or was already used. Ask for a new one."
        : "",
    },
    commands: [FetchConfig(), FetchMe()],
  };
};
