import type { Document, Html, HtmlBuilder } from "foldkit/html";
import type * as Api from "./api.ts";
import { Message, type Model, type Page } from "./main.ts";

type H = HtmlBuilder<Message>;

const button =
  "inline-flex items-center justify-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40";
const quiet =
  "inline-flex items-center justify-center rounded-md border border-line px-2.5 py-1 text-sm text-ink hover:bg-line/40 disabled:cursor-not-allowed disabled:opacity-40";
const danger =
  "inline-flex items-center justify-center rounded-md border border-bad/40 px-2.5 py-1 text-sm text-bad hover:bg-bad/10";
const field =
  "w-full rounded-md border border-line bg-panel px-3 py-1.5 text-sm text-ink placeholder:text-muted";
const caption = "block text-xs font-medium text-muted";
const panel = "rounded-lg border border-line bg-panel";
const th = "px-3 py-2 text-left text-xs font-medium text-muted";
const td = "px-3 py-2 align-middle text-sm";

const when = (t: number | null) => (t === null ? "never" : new Date(t).toLocaleDateString());
const moment = (t: number) => new Date(t).toLocaleString();

const labelled = (h: H, id: string, text: string, control: Html, extra = ""): Html =>
  h.div([h.Class(extra)], [h.label([h.Class(caption), h.For(id)], [text]), h.div([h.Class("mt-1")], [control])]);

const badge = (h: H, text: string, tone: "ok" | "warn" | "bad" | "plain") =>
  h.span(
    [
      h.Class(
        `inline-block rounded-full border px-2 py-0.5 text-xs ${
          tone === "ok"
            ? "border-ok/40 text-ok"
            : tone === "warn"
              ? "border-warn/40 text-warn"
              : tone === "bad"
                ? "border-bad/40 text-bad"
                : "border-line text-muted"
        }`,
      ),
    ],
    [text],
  );

const heading = (h: H, title: string, lede: string): Html =>
  h.div(
    [h.Class("mb-4")],
    [h.h1([h.Class("text-lg font-semibold")], [title]), h.p([h.Class("mt-1 text-sm text-muted")], [lede])],
  );

const table = (h: H, columns: ReadonlyArray<string>, rows: ReadonlyArray<Html>, empty: string): Html =>
  h.div(
    [h.Class(`${panel} overflow-x-auto`)],
    [
      rows.length === 0
        ? h.p([h.Class("px-3 py-6 text-center text-sm text-muted")], [empty])
        : h.table(
            [h.Class("w-full border-collapse")],
            [
              h.thead([], [h.tr([h.Class("border-b border-line")], columns.map((c) => h.th([h.Class(th)], [c])))]),
              h.tbody([], rows),
            ],
          ),
    ],
  );

// ---------------------------------------------------------------- messages

const notices = (model: Model, h: H): ReadonlyArray<Html> => [
  ...(model.error === ""
    ? []
    : [
        h.div(
          [h.Class("mb-4 flex items-start justify-between gap-3 rounded-md border border-bad/40 px-3 py-2 text-sm text-bad"), h.Role("alert")],
          [h.span([], [model.error]), h.button([h.Class("text-xs underline"), h.OnClick(Message.DismissedNotice())], ["Dismiss"])],
        ),
      ]),
  ...(model.notice === ""
    ? []
    : [
        h.div(
          [h.Class("mb-4 flex items-start justify-between gap-3 rounded-md border border-ok/40 px-3 py-2 text-sm text-ok"), h.Role("status")],
          [h.span([], [model.notice]), h.button([h.Class("text-xs underline"), h.OnClick(Message.DismissedNotice())], ["Dismiss"])],
        ),
      ]),
];

/** A token or sign-in link, shown once for copying. */
const reveal = (model: Model, h: H): ReadonlyArray<Html> => {
  const shown = model.reveal;
  if (shown === null) return [];
  const origin = window.location.origin;
  return [
    h.div(
      [h.Class(`${panel} mb-4 border-accent/60 p-4`), h.Role("region"), h.AriaLabel(shown.title), h.DataAttribute("reveal", shown.kind)],
      [
        h.div(
          [h.Class("flex items-start justify-between gap-3")],
          [
            h.div([], [h.h2([h.Class("text-sm font-semibold")], [shown.title]), h.p([h.Class("mt-1 text-sm text-muted")], [shown.note])]),
            h.button([h.Class(quiet), h.OnClick(Message.DismissedReveal())], ["Done"]),
          ],
        ),
        h.div(
          [h.Class("mt-3 flex items-center gap-2")],
          [
            h.code(
              [h.Class("min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border border-line bg-paper px-3 py-2 font-mono text-sm"), h.DataAttribute("secret", "")],
              [shown.value],
            ),
            h.button([h.Class(button), h.OnClick(Message.ClickedCopy())], [shown.copied ? "Copied" : "Copy"]),
          ],
        ),
        ...(shown.kind === "token"
          ? [
              h.pre(
                [h.Class("mt-3 overflow-x-auto rounded-md border border-line bg-paper px-3 py-2 font-mono text-xs text-muted")],
                [`export TURBO_API=${origin}\nexport TURBO_TEAM=my-team\nexport TURBO_TOKEN=${shown.value}`],
              ),
            ]
          : []),
      ],
    ),
  ];
};

// ---------------------------------------------------------------- signed out

const centred = (h: H, children: ReadonlyArray<Html>): Html =>
  h.main(
    [h.Class("mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6 py-12")],
    [h.div([h.Class("mb-6")], [h.p([h.Class("text-xl font-semibold")], ["Turbo Cache"])]), ...children],
  );

const loginView = (model: Model, h: H): Html =>
  centred(h, [
    ...notices(model, h),
    h.div(
      [h.Class(`${panel} p-5`)],
      [
        h.h1([h.Class("text-base font-semibold")], ["Sign in"]),
        h.button(
          [h.Class(`${button} mt-4 w-full`), h.Disabled(model.busy), h.OnClick(Message.ClickedPasskeySignIn())],
          ["Sign in with a passkey"],
        ),
        h.div([h.Class("my-5 border-t border-line")], []),
        ...(model.emailEnabled
          ? [
              h.form(
                [h.OnSubmit(Message.SubmittedLoginEmail())],
                [
                  labelled(
                    h,
                    "login-email",
                    "Email address",
                    h.input([
                      h.Id("login-email"),
                      h.Type("email"),
                      h.Class(field),
                      h.Value(model.loginEmail),
                      h.Attribute("autocomplete", "email"),
                      h.OnInput((value) => Message.ChangedLoginEmail({ value })),
                    ]),
                  ),
                  h.button(
                    [h.Type("submit"), h.Class(`${quiet} mt-3 w-full`), h.Disabled(model.busy || model.loginEmail.trim() === "")],
                    ["Email me a sign-in link"],
                  ),
                  ...(model.loginSent
                    ? [
                        h.p(
                          [h.Class("mt-3 text-sm text-muted"), h.Role("status")],
                          ["If that address has an account, a link is on its way. It works once and expires in an hour."],
                        ),
                      ]
                    : []),
                ],
              ),
            ]
          : [
              h.p(
                [h.Class("text-sm text-muted")],
                ["No passkey yet? Ask an administrator for a sign-in link. This cache does not send email."],
              ),
            ]),
      ],
    ),
  ]);

// ---------------------------------------------------------------- tokens

const tokenState = (h: H, token: Api.Token): Html =>
  token.revokedAt !== null
    ? badge(h, "revoked", "bad")
    : token.expiresAt !== null && token.expiresAt <= Date.now()
      ? badge(h, "expired", "warn")
      : badge(h, "active", "ok");

const tokenRows = (h: H, tokens: ReadonlyArray<Api.Token>, withOwner: boolean): ReadonlyArray<Html> =>
  tokens.map((token) =>
    h.tr(
      [h.Class("border-b border-line last:border-0"), h.DataAttribute("token", token.name)],
      [
        h.td([h.Class(td)], [h.div([h.Class("font-medium")], [token.name]), h.div([h.Class("font-mono text-xs text-muted")], [`${token.prefix}…`])]),
        ...(withOwner ? [h.td([h.Class(td)], [token.userEmail ?? "deleted user"])] : []),
        h.td([h.Class(td)], [badge(h, token.access, "plain")]),
        h.td([h.Class(td)], [token.teams === null ? "all teams" : token.teams.join(", ")]),
        h.td([h.Class(td)], [when(token.lastUsedAt)]),
        h.td([h.Class(td)], [token.expiresAt === null ? "never" : when(token.expiresAt)]),
        h.td([h.Class(td)], [tokenState(h, token)]),
        h.td(
          [h.Class(`${td} text-right`)],
          token.revokedAt === null
            ? [h.button([h.Class(danger), h.AriaLabel(`Revoke ${token.name}`), h.OnClick(Message.ClickedRevokeToken({ id: token.id }))], ["Revoke"])]
            : [],
        ),
      ],
    ),
  );

const tokensView = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [],
    [
      heading(h, "My tokens", "A token is what turbo sends as TURBO_TOKEN. Create one per machine or CI job, so each can be revoked alone."),
      h.form(
        [h.Class(`${panel} mb-4 grid gap-3 p-4 sm:grid-cols-[2fr_1.5fr_2fr_1.3fr_auto] sm:items-end`), h.OnSubmit(Message.SubmittedToken())],
        [
          labelled(
            h,
            "token-name",
            "Name",
            h.input([h.Id("token-name"), h.Class(field), h.Placeholder("ci-main"), h.Value(model.tokenName), h.OnInput((value) => Message.ChangedTokenName({ value }))]),
          ),
          labelled(
            h,
            "token-access",
            "Access",
            h.select(
              [h.Id("token-access"), h.Class(field), h.OnChange((value) => Message.ChangedTokenAccess({ value }))],
              [
                h.option([h.Value("read"), h.Selected(model.tokenAccess === "read")], ["Read"]),
                ...(me.role === "reader" ? [] : [h.option([h.Value("write"), h.Selected(model.tokenAccess === "write")], ["Read and write"])]),
              ],
            ),
          ),
          labelled(
            h,
            "token-teams",
            "Teams (blank for all)",
            h.input([h.Id("token-teams"), h.Class(field), h.Placeholder("web, docs"), h.Value(model.tokenTeams), h.OnInput((value) => Message.ChangedTokenTeams({ value }))]),
          ),
          labelled(
            h,
            "token-days",
            "Expires",
            h.select(
              [h.Id("token-days"), h.Class(field), h.OnChange((value) => Message.ChangedTokenDays({ value }))],
              [
                ["30", "In 30 days"],
                ["90", "In 90 days"],
                ["365", "In a year"],
                ["", "Never"],
              ].map(([value, text]) => h.option([h.Value(value!), h.Selected(model.tokenDays === value)], [text!])),
            ),
          ),
          h.button([h.Type("submit"), h.Class(button), h.Disabled(model.busy || model.tokenName.trim() === "")], ["Create token"]),
        ],
      ),
      table(h, ["Token", "Access", "Teams", "Last used", "Expires", "State", ""], tokenRows(h, model.tokens, false), "You have no tokens yet."),
    ],
  );

const allTokensView = (model: Model, h: H): Html =>
  h.div(
    [],
    [
      heading(h, "All tokens", "Every token of every user. Revoking one takes effect on its next request."),
      table(h, ["Token", "Owner", "Access", "Teams", "Last used", "Expires", "State", ""], tokenRows(h, model.allTokens, true), "Nobody has a token yet."),
    ],
  );

// ---------------------------------------------------------------- users

const roleSelect = (h: H, id: string, value: Api.Role, onChange: (value: string) => Message, disabled = false): Html =>
  h.select(
    [h.Id(id), h.Class(field), h.Disabled(disabled), h.OnChange(onChange)],
    (
      [
        ["reader", "Reader"],
        ["writer", "Writer"],
        ["admin", "Administrator"],
      ] as const
    ).map(([role, text]) => h.option([h.Value(role), h.Selected(value === role)], [text])),
  );

const userRow = (model: Model, me: Api.User, user: Api.ListedUser, h: H): Html => {
  const self = user.id === me.id;
  const confirming = model.confirmDelete === user.id;
  return h.tr(
    [h.Class("border-b border-line last:border-0"), h.DataAttribute("user", user.email)],
    [
      h.td([h.Class(td)], [h.div([h.Class("font-medium")], [user.name, ...(self ? [" (you)"] : [])]), h.div([h.Class("text-xs text-muted")], [user.email])]),
      h.td(
        [h.Class(`${td} w-48`)],
        [roleSelect(h, `role-${user.id}`, user.role, (value) => Message.ChangedUserRole({ id: user.id, value }), self)],
      ),
      h.td([h.Class(td)], [String(user.passkeys)]),
      h.td([h.Class(td)], [String(user.tokens)]),
      h.td([h.Class(td)], [user.disabled ? badge(h, "disabled", "bad") : badge(h, "active", "ok")]),
      h.td(
        [h.Class(`${td} text-right`)],
        self
          ? []
          : confirming
            ? [
                h.div(
                  [h.Class("flex flex-wrap justify-end gap-2")],
                  [
                    h.span([h.Class("self-center text-sm text-muted")], ["Delete for good?"]),
                    h.button([h.Class(danger), h.OnClick(Message.ConfirmedDeleteUser({ id: user.id }))], ["Yes, delete"]),
                    h.button([h.Class(quiet), h.OnClick(Message.CancelledDeleteUser())], ["Cancel"]),
                  ],
                ),
              ]
            : [
                h.div(
                  [h.Class("flex flex-wrap justify-end gap-2")],
                  [
                    h.button([h.Class(quiet), h.Disabled(user.disabled), h.OnClick(Message.ClickedNewLink({ id: user.id, email: user.email }))], ["Sign-in link"]),
                    h.button([h.Class(quiet), h.OnClick(Message.ClickedSignOutUser({ id: user.id }))], ["Sign out"]),
                    h.button([h.Class(quiet), h.OnClick(Message.ClickedSetDisabled({ id: user.id, disabled: !user.disabled }))], [user.disabled ? "Enable" : "Disable"]),
                    h.button([h.Class(danger), h.OnClick(Message.ClickedDeleteUser({ id: user.id }))], ["Delete"]),
                  ],
                ),
              ],
      ),
    ],
  );
};

const usersView = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [],
    [
      heading(h, "Users", "Readers download artifacts. Writers also upload. Administrators also manage users."),
      h.form(
        [h.Class(`${panel} mb-4 grid gap-3 p-4 sm:grid-cols-[2fr_2fr_1fr_auto] sm:items-end`), h.OnSubmit(Message.SubmittedInvite())],
        [
          labelled(
            h,
            "invite-email",
            "Email address",
            h.input([h.Id("invite-email"), h.Type("email"), h.Class(field), h.Value(model.inviteEmail), h.OnInput((value) => Message.ChangedInviteEmail({ value }))]),
          ),
          labelled(
            h,
            "invite-name",
            "Name (optional)",
            h.input([h.Id("invite-name"), h.Class(field), h.Value(model.inviteName), h.OnInput((value) => Message.ChangedInviteName({ value }))]),
          ),
          labelled(h, "invite-role", "Role", roleSelect(h, "invite-role", model.inviteRole, (value) => Message.ChangedInviteRole({ value }))),
          h.button([h.Type("submit"), h.Class(button), h.Disabled(model.busy || model.inviteEmail.trim() === "")], ["Invite"]),
        ],
      ),
      table(
        h,
        ["User", "Role", "Passkeys", "Tokens", "State", ""],
        model.users.map((user) => userRow(model, me, user, h)),
        "Loading…",
      ),
    ],
  );

// ---------------------------------------------------------------- audit

const detailText = (detail: unknown) =>
  detail === null || typeof detail !== "object"
    ? ""
    : Object.entries(detail)
        .map(([key, value]) => `${key}: ${String(value)}`)
        .join(", ");

const auditView = (model: Model, h: H): Html =>
  h.div(
    [],
    [
      heading(h, "Audit log", "The last 200 things done here, newest first."),
      table(
        h,
        ["When", "Who", "What", "Details"],
        model.audit.map((event) =>
          h.tr(
            [h.Class("border-b border-line last:border-0")],
            [
              h.td([h.Class(`${td} whitespace-nowrap text-muted`)], [moment(event.at)]),
              h.td([h.Class(td)], [event.actor ?? "—"]),
              h.td([h.Class(`${td} font-mono text-xs`)], [event.action]),
              h.td([h.Class(`${td} text-xs text-muted`)], [detailText(event.detail)]),
            ],
          ),
        ),
        "Nothing yet.",
      ),
    ],
  );

// ---------------------------------------------------------------- account

const accountView = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [],
    [
      heading(h, "Account", `${me.email} · ${me.role}`),
      h.form(
        [h.Class(`${panel} mb-4 flex items-end gap-3 p-4`), h.OnSubmit(Message.SubmittedName())],
        [
          labelled(
            h,
            "account-name",
            "Name",
            h.input([h.Id("account-name"), h.Class(field), h.Value(model.nameDraft), h.OnInput((value) => Message.ChangedNameDraft({ value }))]),
            "flex-1",
          ),
          h.button([h.Type("submit"), h.Class(quiet), h.Disabled(model.nameDraft.trim() === "" || model.nameDraft.trim() === me.name)], ["Save"]),
        ],
      ),
      h.h2([h.Class("mb-2 text-sm font-semibold")], ["Passkeys"]),
      h.form(
        [h.Class(`${panel} mb-3 flex items-end gap-3 p-4`), h.OnSubmit(Message.SubmittedPasskey())],
        [
          labelled(
            h,
            "passkey-name",
            "Name for the new passkey (optional)",
            h.input([h.Id("passkey-name"), h.Class(field), h.Placeholder("Work laptop"), h.Value(model.passkeyName), h.OnInput((value) => Message.ChangedPasskeyName({ value }))]),
            "flex-1",
          ),
          h.button([h.Type("submit"), h.Class(button), h.Disabled(model.busy)], ["Add a passkey"]),
        ],
      ),
      table(
        h,
        ["Passkey", ""],
        model.passkeys.map((passkey) =>
          h.tr(
            [h.Class("border-b border-line last:border-0"), h.DataAttribute("passkey", passkey.name ?? "")],
            [
              h.td([h.Class(td)], [passkey.name ?? "Unnamed passkey"]),
              h.td(
                [h.Class(`${td} text-right`)],
                [h.button([h.Class(danger), h.OnClick(Message.ClickedRemovePasskey({ id: passkey.id }))], ["Remove"])],
              ),
            ],
          ),
        ),
        "No passkeys. Without one you need a sign-in link every time.",
      ),
      h.h2([h.Class("mb-2 mt-6 text-sm font-semibold")], ["Sessions"]),
      h.div(
        [h.Class(`${panel} flex flex-wrap items-center gap-3 p-4`)],
        [
          h.button([h.Class(quiet), h.OnClick(Message.ClickedSignOutElsewhere())], ["Sign out everywhere else"]),
          h.button([h.Class(quiet), h.OnClick(Message.ClickedSignOut())], ["Sign out"]),
        ],
      ),
    ],
  );

// ---------------------------------------------------------------- shell

const pages = (me: Api.User): ReadonlyArray<readonly [Page, string]> => [
  ["tokens", "My tokens"],
  ["account", "Account"],
  ...(me.role === "admin"
    ? ([
        ["users", "Users"],
        ["all-tokens", "All tokens"],
        ["audit", "Audit log"],
      ] as const)
    : []),
];

const shell = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [h.Class("mx-auto max-w-5xl px-4 pb-16")],
    [
      h.header(
        [h.Class("flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line py-3")],
        [
          h.p([h.Class("text-base font-semibold")], ["Turbo Cache"]),
          h.nav(
            [h.Class("flex flex-1 flex-wrap gap-1"), h.AriaLabel("Sections")],
            pages(me).map(([page, text]) =>
              h.button(
                [
                  h.Class(`rounded-md px-2.5 py-1 text-sm ${model.page === page ? "bg-line/60 font-medium text-ink" : "text-muted hover:text-ink"}`),
                  h.AriaCurrent(model.page === page ? "page" : "false"),
                  h.OnClick(Message.ShowedPage({ page })),
                ],
                [text],
              ),
            ),
          ),
          h.span([h.Class("text-sm text-muted")], [me.email]),
          h.button([h.Class(quiet), h.OnClick(Message.ClickedSignOut())], ["Sign out"]),
        ],
      ),
      h.main(
        [h.Class("pt-6")],
        [
          ...(model.passkeysLoaded && model.passkeys.length === 0 && model.page !== "account"
            ? [
                h.div(
                  [h.Class("mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warn/40 px-3 py-2 text-sm"), h.Role("note")],
                  [
                    h.span([], ["You have no passkey. Add one so you can sign in again without a link."]),
                    h.button([h.Class(quiet), h.OnClick(Message.ShowedPage({ page: "account" }))], ["Add a passkey"]),
                  ],
                ),
              ]
            : []),
          ...notices(model, h),
          ...reveal(model, h),
          model.page === "tokens"
            ? tokensView(model, me, h)
            : model.page === "account"
              ? accountView(model, me, h)
              : model.page === "users"
                ? usersView(model, me, h)
                : model.page === "all-tokens"
                  ? allTokensView(model, h)
                  : auditView(model, h),
        ],
      ),
    ],
  );

const titles: Record<Page, string> = {
  tokens: "My tokens",
  account: "Account",
  users: "Users",
  "all-tokens": "All tokens",
  audit: "Audit log",
};

export const view = (model: Model, h: H): Document => {
  if (model.phase === "loading") {
    return { title: "Turbo Cache", body: centred(h, [h.p([h.Class("text-sm text-muted")], ["Loading…"])]) };
  }
  if (model.phase === "setup") {
    return {
      title: "Setting up · Turbo Cache",
      body: centred(h, [
        ...notices(model, h),
        h.p([h.Class("text-sm text-muted")], [model.error === "" ? "Signing you in as the first administrator…" : "Use the setup link from your deploy output."]),
      ]),
    };
  }
  if (model.phase === "anonymous" || model.me === null) {
    return { title: "Sign in · Turbo Cache", body: loginView(model, h) };
  }
  return { title: `${titles[model.page]} · Turbo Cache`, body: shell(model, model.me, h) };
};
