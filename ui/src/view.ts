/**
 * The view, in the "Ledger" design: one calm column, tabs across the top,
 * things listed as rows, and the high-stakes moments (a new token's secret,
 * deleting a user) given a screen of their own.
 *
 * Styling is plain CSS classes from styles.css. There are no inline styles,
 * because the page's content security policy forbids them.
 */
import type { Document, Html, HtmlBuilder } from "foldkit/html";
import type * as Api from "./api.ts";
import { envBlock, Message, type Model, type Page, type Reveal } from "./main.ts";

type H = HtmlBuilder<Message>;

const DAY = 86_400_000;

const date = (t: number) => new Date(t).toLocaleDateString();
const moment = (t: number) => new Date(t).toLocaleString();

const ago = (t: number | null) => {
  if (t === null) return "Never used";
  const seconds = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (seconds < 90) return "Last used just now";
  if (seconds < 3600) return `Last used ${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `Last used ${Math.round(seconds / 3600)}h ago`;
  return `Last used ${Math.round(seconds / 86_400)}d ago`;
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const roleName: Record<Api.Role, string> = { admin: "Admin", writer: "Writer", reader: "Reader" };

// ---------------------------------------------------------------- pieces

const brandMark = (h: H): Html => h.div([h.Class("brand-mark"), h.AriaHidden(true)], ["→"]);

const badge = (h: H, text: string, tone: "" | "active" | "warn" | "danger" | "accent" = "", dot = false) =>
  h.span(
    [h.Class(tone === "" ? "badge" : `badge badge-${tone}`)],
    [...(dot ? [h.span([h.Class("dot")], [])] : []), text],
  );

const field = (h: H, id: string, label: ReadonlyArray<Html | string>, control: Html, hint?: string): Html =>
  h.div(
    [h.Class("field")],
    [h.label([h.For(id)], label), control, ...(hint === undefined ? [] : [h.span([h.Class("hint")], [hint])])],
  );

/** A set of radio buttons drawn as pills. */
const radios = <A extends string>(
  h: H,
  name: string,
  value: A,
  options: ReadonlyArray<readonly [A, string, string?]>,
  onChange: (value: string) => Message,
): Html =>
  h.div(
    [h.Class("radio-row"), h.Role("radiogroup")],
    options.map(([option, text, detail]) =>
      h.label(
        [h.Class(option === value ? "radio-pill selected" : "radio-pill")],
        [
          h.input([h.Type("radio"), h.Name(name), h.Value(option), h.Checked(option === value), h.OnChange(onChange)]),
          text,
          ...(detail === undefined ? [] : [h.span([h.Class("faint")], [` — ${detail}`])]),
        ],
      ),
    ),
  );

const pageHead = (h: H, title: string, subtitle: string): Html =>
  h.div([h.Class("page-head")], [h.div([], [h.h1([], [title]), h.p([h.Class("subtitle")], [subtitle])])]);

const notices = (model: Model, h: H): ReadonlyArray<Html> => [
  ...(model.error === ""
    ? []
    : [
        h.div(
          [h.Class("callout callout-danger"), h.Role("alert")],
          [
            h.div([h.Class("grow")], [h.div([h.Class("callout-body")], [model.error])]),
            h.button([h.Class("btn btn-sm btn-ghost"), h.OnClick(Message.DismissedNotice())], ["Dismiss"]),
          ],
        ),
      ]),
  ...(model.notice === ""
    ? []
    : [
        h.div(
          [h.Class("callout callout-success"), h.Role("status")],
          [
            h.div([h.Class("grow")], [h.div([h.Class("callout-body")], [model.notice])]),
            h.button([h.Class("btn btn-sm btn-ghost"), h.OnClick(Message.DismissedNotice())], ["Dismiss"]),
          ],
        ),
      ]),
];

// ---------------------------------------------------------------- signed out

const narrow = (h: H, children: ReadonlyArray<Html>): Html =>
  h.main(
    [h.Class("container-narrow")],
    [
      h.div(
        [h.Class("signin-brand")],
        [
          brandMark(h),
          h.div([], [h.div([h.Class("brand-title")], ["Turbo Cache"]), h.div([h.Class("brand-host")], [window.location.host])]),
        ],
      ),
      ...children,
    ],
  );

const signInView = (model: Model, h: H): Html =>
  narrow(h, [
    ...notices(model, h),
    h.div(
      [h.Class("card card-pad")],
      [
        h.h1([h.Class("h-screen")], ["Sign in"]),
        h.p([h.Class("subtitle mb-20")], ["Access is by invitation only. No passwords are stored."]),
        h.button(
          [h.Class("btn btn-primary btn-lg btn-block"), h.Type("button"), h.Disabled(model.busy), h.OnClick(Message.ClickedPasskeySignIn())],
          ["Sign in with a passkey"],
        ),
        ...(model.emailEnabled
          ? [
              h.div([h.Class("divider-label")], ["or request a one-time link"]),
              h.form(
                [h.OnSubmit(Message.SubmittedLoginEmail())],
                [
                  h.div(
                    [h.Class("mb-12")],
                    [
                      field(
                        h,
                        "login-email",
                        ["Work email"],
                        h.input([
                          h.Id("login-email"),
                          h.Type("email"),
                          h.Value(model.loginEmail),
                          h.Attribute("autocomplete", "email"),
                          h.OnInput((value) => Message.ChangedLoginEmail({ value })),
                        ]),
                        "We'll email a one-time link, valid for 1 hour, if your address has an account.",
                      ),
                    ],
                  ),
                  h.button(
                    [h.Class("btn btn-block"), h.Type("submit"), h.Disabled(model.busy || model.loginEmail.trim() === "")],
                    ["Email me a sign-in link"],
                  ),
                  ...(model.loginSent
                    ? [h.p([h.Class("muted small mt-16 mb-0"), h.Role("status")], ["If that address has an account, a link is on its way."])]
                    : []),
                ],
              ),
            ]
          : [
              h.p(
                [h.Class("muted small mt-16 mb-0")],
                ["This cache does not send email. No passkey yet? Ask an administrator to make a one-time sign-in link for you."],
              ),
            ]),
      ],
    ),
  ]);

// ---------------------------------------------------------------- tokens

type TokenState = "active" | "expiring" | "expired" | "revoked";

const tokenState = (token: Api.Token): TokenState =>
  token.revokedAt !== null
    ? "revoked"
    : token.expiresAt === null
      ? "active"
      : token.expiresAt <= Date.now()
        ? "expired"
        : token.expiresAt - Date.now() < 14 * DAY
          ? "expiring"
          : "active";

const isLive = (token: Api.Token) => {
  const state = tokenState(token);
  return state === "active" || state === "expiring";
};

const stateBadge = (h: H, token: Api.Token): Html => {
  const state = tokenState(token);
  if (state === "revoked") return badge(h, "Revoked", "danger");
  if (state === "expired") return badge(h, "Expired", "warn");
  if (state === "expiring") {
    const days = Math.max(1, Math.ceil(((token.expiresAt ?? 0) - Date.now()) / DAY));
    return badge(h, `Expires in ${days}d`, "warn", true);
  }
  return badge(h, "Active", "active", true);
};

/** Working tokens first, then the ones that no longer work. */
const sorted = (tokens: ReadonlyArray<Api.Token>) =>
  [...tokens].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.createdAt - a.createdAt);

const summary = (tokens: ReadonlyArray<Api.Token>) => {
  const count = (states: ReadonlyArray<TokenState>) => tokens.filter((t) => states.includes(tokenState(t))).length;
  return [
    `${count(["active", "expiring"])} active`,
    ...(count(["expired"]) > 0 ? [`${count(["expired"])} expired`] : []),
    ...(count(["revoked"]) > 0 ? [`${count(["revoked"])} revoked`] : []),
  ].join(" · ");
};

/**
 * Team names as tags. When `known` is given, a name that is not in it belongs
 * to a team since deleted, and is struck through: it matches nothing.
 */
const teamTags = (h: H, teams: ReadonlyArray<string>, known?: ReadonlyArray<string>): ReadonlyArray<Html | string> =>
  teams.flatMap((team) =>
    known === undefined || known.includes(team)
      ? [h.span([h.Class("team-tag")], [team]), " "]
      : [h.span([h.Class("team-tag team-gone"), h.Title("This team was deleted")], [team]), " "],
  );

/** Teams to tick, from the ones that exist. */
const teamPicker = (
  h: H,
  options: {
    name: string;
    label: ReadonlyArray<Html | string>;
    teams: ReadonlyArray<Api.Team>;
    selected: ReadonlyArray<string>;
    onToggle: (name: string) => Message;
    hint: string;
    none: string;
  },
): Html =>
  h.div(
    [h.Class("field"), h.Role("group"), h.AriaLabel(options.label.filter((part) => typeof part === "string").join("").trim())],
    [
      h.span([h.Class("field-label")], options.label),
      options.teams.length === 0
        ? h.div([h.Class("plain-value muted")], [options.none])
        : h.div(
            [h.Class("radio-row")],
            options.teams.map((team) =>
              h.label(
                [h.Class(options.selected.includes(team.name) ? "radio-pill selected" : "radio-pill")],
                [
                  h.input([
                    h.Type("checkbox"),
                    h.Name(options.name),
                    h.Value(team.name),
                    h.Checked(options.selected.includes(team.name)),
                    h.OnChange(() => options.onToggle(team.name)),
                  ]),
                  h.span([h.Class("mono")], [team.name]),
                ],
              ),
            ),
          ),
      h.span([h.Class("hint")], [options.hint]),
    ],
  );

/**
 * `ownerTeams` are the teams the token's owner is limited to, when the view
 * knows them (it does for one's own tokens).
 */
const tokenRow = (h: H, token: Api.Token, withOwner: boolean, ownerTeams: ReadonlyArray<string> | null): Html =>
  h.li(
    [h.Class(isLive(token) ? "ledger-row" : "ledger-row dimmed"), h.DataAttribute("token", token.name)],
    [
      h.div(
        [h.Class("row-main")],
        [
          h.div(
            [h.Class("row-title-line")],
            [
              h.span([h.Class("row-name")], [token.name]),
              h.span([h.Class("prefix")], [`${token.prefix}…`]),
              stateBadge(h, token),
              badge(h, token.access === "write" ? "Read & write" : "Read only"),
            ],
          ),
          h.div(
            [h.Class("row-meta")],
            [
              ...(withOwner ? [h.span([], ["Owner: ", h.span([h.Class("mono")], [token.userEmail ?? "deleted user"])])] : []),
              h.span(
                [],
                token.teams !== null
                  ? ["Teams: ", ...teamTags(h, token.teams)]
                  : withOwner
                    ? ["Teams: ", h.strong([], ["All its owner may use"])]
                    : ownerTeams === null
                      ? ["Teams: ", h.strong([], ["All teams"])]
                      : ["Teams: all of yours ", ...teamTags(h, ownerTeams)],
              ),
              h.span([], [ago(token.lastUsedAt)]),
              h.span([], [token.expiresAt === null ? "Never expires" : `${token.expiresAt <= Date.now() ? "Expired" : "Expires"} ${date(token.expiresAt)}`]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("row-actions")],
        token.revokedAt === null
          ? [
              h.button(
                [
                  h.Class("btn btn-sm btn-danger-ghost"),
                  h.Type("button"),
                  h.Title("Stops working immediately"),
                  h.AriaLabel(`Revoke ${token.name}`),
                  h.OnClick(Message.ClickedRevokeToken({ id: token.id })),
                ],
                ["Revoke"],
              ),
            ]
          : [h.span([h.Class("faint smaller")], [`Revoked ${date(token.revokedAt)}`])],
      ),
    ],
  );

const tokenList = (
  h: H,
  tokens: ReadonlyArray<Api.Token>,
  withOwner: boolean,
  empty: string,
  ownerTeams: ReadonlyArray<string> | null = null,
): Html =>
  tokens.length === 0
    ? h.p([h.Class("empty")], [empty])
    : h.ul([h.Class("ledger-list")], sorted(tokens).map((token) => tokenRow(h, token, withOwner, ownerTeams)));

const tokensView = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [],
    [
      pageHead(h, "My tokens", "Bearer tokens used by Turborepo on your machines and CI jobs."),
      h.form(
        [h.Class("card"), h.OnSubmit(Message.SubmittedToken())],
        [
          h.div(
            [h.Class("card-header")],
            [h.h2([h.Class("h-plain")], ["Create a new token"]), h.span([h.Class("faint smaller")], ["The secret is shown once, after creation"])],
          ),
          h.div(
            [h.Class("card-pad")],
            [
              h.div(
                [h.Class("form-grid")],
                [
                  field(
                    h,
                    "token-name",
                    ["Token name"],
                    h.input([
                      h.Id("token-name"),
                      h.Type("text"),
                      h.Placeholder("e.g. github-actions-web"),
                      h.Value(model.tokenName),
                      h.OnInput((value) => Message.ChangedTokenName({ value })),
                    ]),
                    "Name the machine or CI workflow that will hold this token.",
                  ),
                  field(
                    h,
                    "token-days",
                    ["Expiration"],
                    h.select(
                      [h.Id("token-days"), h.OnChange((value) => Message.ChangedTokenDays({ value }))],
                      (
                        [
                          ["30", `30 days (${date(Date.now() + 30 * DAY)})`],
                          ["90", `90 days (${date(Date.now() + 90 * DAY)})`],
                          ["365", `1 year (${date(Date.now() + 365 * DAY)})`],
                          ["", "Never"],
                        ] as const
                      ).map(([value, text]) => h.option([h.Value(value), h.Selected(model.tokenDays === value)], [text])),
                    ),
                    "Shorter lifetimes limit the damage if a runner leaks.",
                  ),
                  h.div(
                    [h.Class("field")],
                    [
                      h.span([h.Class("field-label")], ["Access level"]),
                      radios(
                        h,
                        "token-access",
                        me.role === "reader" ? "read" : model.tokenAccess,
                        me.role === "reader"
                          ? [["read", "Read only"]]
                          : [
                              ["read", "Read only"],
                              ["write", "Read & write"],
                            ],
                        (value) => Message.ChangedTokenAccess({ value }),
                      ),
                      h.span(
                        [h.Class("hint")],
                        [me.role === "reader" ? "Your role is Reader, so your tokens can only download." : "Read only downloads artifacts. Read & write also uploads."],
                      ),
                    ],
                  ),
                  teamPicker(h, {
                    name: "token-team",
                    label: ["Restrict to teams ", h.span([h.Class("faint")], ["(optional)"])],
                    teams: model.teams,
                    selected: model.tokenTeams,
                    onToggle: (name) => Message.ToggledTokenTeam({ name }),
                    hint:
                      me.teams === null
                        ? "Tick the teams this token is for. None ticked allows every team."
                        : "Tick the teams this token is for. None ticked allows all of yours.",
                    none: me.role === "admin" ? "There are no teams yet. Create one under Teams." : "You have no teams. Ask an administrator.",
                  }),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.span([h.Class("muted small")], ["The token works as soon as it is created."]),
              h.button([h.Class("btn btn-primary"), h.Type("submit"), h.Disabled(model.busy || model.tokenName.trim() === "")], ["Create token"]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [
          h.div(
            [h.Class("card-header")],
            [h.h2([h.Class("h-plain")], ["Your tokens"]), h.span([h.Class("muted small")], [model.tokens.length === 0 ? "" : summary(model.tokens)])],
          ),
          tokenList(h, model.tokens, false, "You have no tokens yet. Create one above.", me.teams),
        ],
      ),
    ],
  );

/** The one time a token's secret is on screen. It has the page to itself. */
const secretView = (shown: Reveal, h: H): Html =>
  h.main(
    [h.Class("container container-mid")],
    [
      h.div(
        [h.Class("vault-card"), h.Role("region"), h.AriaLabel("New token secret"), h.DataAttribute("reveal", "token")],
        [
          h.div(
            [h.Class("card-pad")],
            [
              h.div([h.Class("row mb-8")], [badge(h, "Shown once", "warn"), h.span([h.Class("mono faint smaller")], [`${shown.title} · ${shown.note}`])]),
              h.h1([h.Class("h-screen")], ["Copy your new cache token now"]),
              h.p(
                [h.Class("subtitle")],
                ["Only a hash of this token is stored. Once you leave this screen the secret can never be shown again. If you lose it, revoke the token and create a new one."],
              ),
              h.div(
                [h.Class("secret-box")],
                [
                  h.code([h.Class("secret-value"), h.DataAttribute("secret", "")], [shown.value]),
                  h.button([h.Class("btn btn-primary btn-sm"), h.Type("button"), h.OnClick(Message.ClickedCopy())], [shown.copied ? "Copied" : "Copy token"]),
                ],
              ),
              h.div(
                [h.Class("row-between mt-20 mb-8")],
                [
                  h.h2([h.Class("h-plain")], ["Environment variables for Turborepo"]),
                  h.button([h.Class("btn btn-sm"), h.Type("button"), h.OnClick(Message.ClickedCopyEnv())], [shown.copiedEnv ? "Copied" : "Copy block"]),
                ],
              ),
              h.pre([h.Class("env-block"), h.DataAttribute("env", "")], [envBlock(shown)]),
              h.p(
                [h.Class("faint smaller mt-8 mb-20")],
                [
                  shown.teams === null
                    ? "There are no teams yet, so this token cannot be used until an administrator creates one."
                    : `This token works for: ${shown.teams.join(", ")}. Set TURBO_TEAM to one of them.`,
                ],
              ),
              h.label(
                [h.Class("checkbox-confirm")],
                [
                  h.input([h.Type("checkbox"), h.Checked(shown.confirmed), h.OnChange(() => Message.ToggledRevealConfirm())]),
                  h.span([], ["I have copied this token into my secret manager or CI configuration and understand it will not be shown again."]),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.span([h.Class("faint smaller")], ["Only its first characters stay visible in your token list."]),
              h.button(
                [h.Class("btn btn-primary"), h.Type("button"), h.Disabled(!shown.confirmed), h.OnClick(Message.DismissedReveal())],
                ["Done, return to My tokens"],
              ),
            ],
          ),
        ],
      ),
    ],
  );

const tokenMatches = (token: Api.Token, filter: string, status: string) => {
  const state = tokenState(token);
  const statusOk =
    status === "all" ||
    (status === "active" && (state === "active" || state === "expiring")) ||
    (status === "revoked" && state === "revoked") ||
    (status === "expired" && state === "expired");
  const text = [token.name, token.prefix, token.userEmail ?? "", ...(token.teams ?? [])].join(" ").toLowerCase();
  return statusOk && text.includes(filter.trim().toLowerCase());
};

const allTokensView = (model: Model, h: H): Html => {
  const shown = model.allTokens.filter((token) => tokenMatches(token, model.tokenFilter, model.tokenStatus));
  return h.div(
    [],
    [
      pageHead(h, "All tokens", "Every cache token of every user. Revoking one takes effect on its next request."),
      h.div(
        [h.Class("toolbar")],
        [
          h.input([
            h.Type("text"),
            h.AriaLabel("Filter tokens"),
            h.Placeholder("Filter by token name, prefix, owner or team…"),
            h.Value(model.tokenFilter),
            h.OnInput((value) => Message.ChangedTokenFilter({ value })),
          ]),
          h.select(
            [h.AriaLabel("Status filter"), h.OnChange((value) => Message.ChangedTokenStatus({ value }))],
            (
              [
                ["all", "All statuses"],
                ["active", "Active only"],
                ["revoked", "Revoked"],
                ["expired", "Expired"],
              ] as const
            ).map(([value, text]) => h.option([h.Value(value), h.Selected(model.tokenStatus === value)], [text])),
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [tokenList(h, shown, true, model.allTokens.length === 0 ? "Nobody has a token yet." : "No tokens match that filter.")],
      ),
    ],
  );
};

// ---------------------------------------------------------------- users

const roleOptions = [
  ["reader", "Reader", "download only"],
  ["writer", "Writer", "download & upload"],
  ["admin", "Admin", "also manages users & tokens"],
] as const;

/** The sign-in link just made for someone, for the administrator to pass on. */
const linkCard = (shown: Reveal, h: H): Html =>
  h.div(
    [h.Class("vault-card mb-20"), h.Role("region"), h.AriaLabel("One-time sign-in link"), h.DataAttribute("reveal", "link")],
    [
      h.div(
        [h.Class("card-pad")],
        [
          h.div(
            [h.Class("row-between mb-8")],
            [
              h.div(
                [h.Class("row")],
                [badge(h, "One-time sign-in link", "warn"), shown.emailed ? badge(h, `Also emailed to ${shown.title}`, "active") : badge(h, "Not emailed")],
              ),
              h.span([h.Class("faint smaller")], ["Expires in 1 hour"]),
            ],
          ),
          h.h3([], [`Sign-in link for ${shown.title}`]),
          h.p([h.Class("muted small mt-0 mb-0")], [shown.note]),
          h.div(
            [h.Class("secret-box mb-0")],
            [
              h.code([h.Class("secret-value"), h.DataAttribute("secret", "")], [shown.value]),
              h.button([h.Class("btn btn-primary btn-sm"), h.Type("button"), h.OnClick(Message.ClickedCopy())], [shown.copied ? "Copied" : "Copy link"]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card-footer")],
        [
          h.span([h.Class("faint smaller")], ["Anyone with this link can sign in as them, once."]),
          h.button([h.Class("btn btn-sm"), h.Type("button"), h.OnClick(Message.DismissedReveal())], ["Done"]),
        ],
      ),
    ],
  );

const userRow = (model: Model, me: Api.User, user: Api.ListedUser, h: H): Html => {
  const self = user.id === me.id;
  const editing = model.editTeams !== null && model.editTeams.id === user.id ? model.editTeams : undefined;
  return h.li(
    [h.Class(user.disabled ? "ledger-row dimmed" : "ledger-row"), h.DataAttribute("user", user.email)],
    [
      h.div(
        [h.Class("row-main")],
        [
          h.div(
            [h.Class("row-title-line")],
            [
              h.span([h.Class("row-name")], [user.name]),
              ...(self ? [badge(h, "You", "accent")] : []),
              badge(h, roleName[user.role]),
              user.disabled ? badge(h, "Disabled", "danger") : badge(h, "Active", "active", true),
              ...(user.passkeys === 0 && !user.disabled ? [badge(h, "No passkey", "warn")] : []),
            ],
          ),
          h.div(
            [h.Class("row-meta")],
            [
              h.span([h.Class("mono")], [user.email]),
              h.span([], [plural(user.passkeys, "passkey")]),
              h.span([], [user.disabled ? `${plural(user.tokens, "token")} suspended` : plural(user.tokens, "active token")]),
              h.span(
                [h.DataAttribute("teams", "")],
                user.teams === null
                  ? ["Teams: ", h.strong([], ["All teams"])]
                  : ["Teams: ", ...teamTags(h, user.teams, model.teamsLoaded ? model.teams.map((team) => team.name) : undefined)],
              ),
            ],
          ),
          ...(editing === undefined
            ? []
            : [
                h.form(
                  [h.Class("team-editor"), h.OnSubmit(Message.SubmittedEditTeams())],
                  [
                    teamPicker(h, {
                      name: `teams-${user.id}`,
                      label: [`Teams ${user.name} may use`],
                      teams: model.teams,
                      selected: editing.selected,
                      onToggle: (name) => Message.ToggledEditTeam({ name }),
                      hint: "Takes effect on their tokens' next request. None ticked allows every team.",
                      none: "There are no teams yet. Create one under Teams.",
                    }),
                    h.div(
                      [h.Class("row mt-8")],
                      [
                        h.button([h.Class("btn btn-sm btn-primary"), h.Type("submit")], ["Save teams"]),
                        h.button([h.Class("btn btn-sm"), h.Type("button"), h.OnClick(Message.CancelledEditTeams())], ["Cancel"]),
                      ],
                    ),
                  ],
                ),
              ]),
        ],
      ),
      h.div(
        [h.Class("row-actions")],
        self
          ? [
              h.button([h.Class("btn btn-sm"), h.Type("button"), h.OnClick(Message.ClickedEditTeams({ id: user.id }))], ["Teams"]),
              h.span([h.Class("faint smaller")], ["You cannot change your own role, disable or delete yourself"]),
            ]
          : [
              h.select(
                [h.Class("select-inline"), h.AriaLabel(`Role for ${user.name}`), h.OnChange((value) => Message.ChangedUserRole({ id: user.id, value }))],
                roleOptions.map(([role, text]) => h.option([h.Value(role), h.Selected(user.role === role)], [text])),
              ),
              h.button(
                [h.Class("btn btn-sm"), h.Type("button"), h.Title("Choose which teams they may use the cache for"), h.OnClick(Message.ClickedEditTeams({ id: user.id }))],
                ["Teams"],
              ),
              h.button(
                [h.Class("btn btn-sm"), h.Type("button"), h.Disabled(user.disabled), h.OnClick(Message.ClickedNewLink({ id: user.id, email: user.email }))],
                ["Sign-in link"],
              ),
              h.button(
                [h.Class("btn btn-sm"), h.Type("button"), h.Title("Ends all their browser sessions. Their tokens keep working."), h.OnClick(Message.ClickedSignOutUser({ id: user.id }))],
                ["Sign out"],
              ),
              h.button(
                [
                  h.Class("btn btn-sm"),
                  h.Type("button"),
                  h.Title(user.disabled ? "Lets them sign in again and restores their tokens" : "Ends their sessions and suspends their tokens, immediately"),
                  h.OnClick(Message.ClickedSetDisabled({ id: user.id, disabled: !user.disabled })),
                ],
                [user.disabled ? "Enable" : "Disable"],
              ),
              h.button([h.Class("btn btn-sm btn-danger-ghost"), h.Type("button"), h.OnClick(Message.ClickedDeleteUser({ id: user.id }))], ["Delete"]),
            ],
      ),
    ],
  );
};

const usersView = (model: Model, me: Api.User, h: H): Html => {
  const disabled = model.users.filter((user) => user.disabled).length;
  return h.div(
    [],
    [
      pageHead(h, "Users", "Invite teammates, change roles, or cut off access immediately."),
      ...(model.reveal !== null && model.reveal.kind === "link" ? [linkCard(model.reveal, h)] : []),
      h.form(
        [h.Class("card"), h.OnSubmit(Message.SubmittedInvite())],
        [
          h.div(
            [h.Class("card-header")],
            [h.h2([h.Class("h-plain")], ["Invite a user"]), h.span([h.Class("faint smaller")], ["Makes a one-time sign-in link, valid for 1 hour"])],
          ),
          h.div(
            [h.Class("card-pad")],
            [
              h.div(
                [h.Class("form-grid")],
                [
                  field(
                    h,
                    "invite-email",
                    ["Email address"],
                    h.input([
                      h.Id("invite-email"),
                      h.Type("email"),
                      h.Placeholder("colleague@example.com"),
                      h.Value(model.inviteEmail),
                      h.OnInput((value) => Message.ChangedInviteEmail({ value })),
                    ]),
                  ),
                  field(
                    h,
                    "invite-name",
                    ["Display name ", h.span([h.Class("faint")], ["(optional)"])],
                    h.input([h.Id("invite-name"), h.Type("text"), h.Value(model.inviteName), h.OnInput((value) => Message.ChangedInviteName({ value }))]),
                  ),
                  h.div(
                    [h.Class("field form-full")],
                    [h.span([h.Class("field-label")], ["Role"]), radios(h, "invite-role", model.inviteRole, roleOptions, (value) => Message.ChangedInviteRole({ value }))],
                  ),
                  h.div(
                    [h.Class("form-full")],
                    [
                      teamPicker(h, {
                        name: "invite-team",
                        label: ["Teams they may use ", h.span([h.Class("faint")], ["(optional)"])],
                        teams: model.teams,
                        selected: model.inviteTeams,
                        onToggle: (name) => Message.ToggledInviteTeam({ name }),
                        hint: "Their tokens will only work for the teams ticked. None ticked allows every team. You can change it later.",
                        none: "There are no teams yet. Create one under Teams.",
                      }),
                    ],
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.span(
                [h.Class("muted small")],
                [
                  model.emailEnabled
                    ? "The sign-in link will be emailed to them and shown here."
                    : "This cache does not send email. The link will be shown here for you to pass on.",
                ],
              ),
              h.button([h.Class("btn btn-primary"), h.Type("submit"), h.Disabled(model.busy || model.inviteEmail.trim() === "")], ["Send invite"]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [
          h.div(
            [h.Class("card-header")],
            [
              h.h2([h.Class("h-plain")], ["All users"]),
              h.span([h.Class("muted small")], [`${model.users.length - disabled} active${disabled > 0 ? ` · ${disabled} disabled` : ""}`]),
            ],
          ),
          model.users.length === 0
            ? h.p([h.Class("empty")], ["Loading…"])
            : h.ul([h.Class("ledger-list")], model.users.map((user) => userRow(model, me, user, h))),
        ],
      ),
    ],
  );
};

/** Deleting a user: what it destroys, and their email typed out to go ahead. */
const deleteView = (model: Model, user: Api.ListedUser, h: H): Html => {
  const matches = model.deleteConfirmText.trim() === user.email;
  return h.div(
    [h.Class("modal-stage")],
    [
      h.form(
        [
          h.Class("modal-box"),
          h.Role("alertdialog"),
          h.AriaLabel(`Delete ${user.name}?`),
          h.OnSubmit(Message.ConfirmedDeleteUser({ id: user.id })),
        ],
        [
          h.div(
            [h.Class("card-pad")],
            [
              h.div([h.Class("mb-8")], [badge(h, "Permanent action", "danger")]),
              h.h1([h.Class("h-screen")], [`Delete ${user.name}?`]),
              h.p(
                [h.Class("subtitle")],
                [
                  "This permanently removes ",
                  h.span([h.Class("mono")], [user.email]),
                  " and cannot be undone. If you only need to cut off access for now, ",
                  h.strong([], ["Disable"]),
                  " the user instead.",
                ],
              ),
              h.ul(
                [h.Class("consequence-list")],
                [
                  h.li([], [h.strong([], [plural(user.tokens, "active cache token")]), " will be revoked and stop working immediately."]),
                  h.li([], [h.strong([], ["All their browser sessions"]), " will end immediately."]),
                  h.li([], [h.strong([], [plural(user.passkeys, "passkey")]), " will be deleted."]),
                  h.li([], ["Past ", h.strong([], ["audit log entries"]), " about this user stay."]),
                ],
              ),
              h.div(
                [h.Class("mt-16")],
                [
                  field(
                    h,
                    "delete-confirm",
                    ["Type ", h.span([h.Class("mono")], [user.email]), " to confirm"],
                    h.input([
                      h.Id("delete-confirm"),
                      h.Type("text"),
                      h.Class("mono"),
                      h.Placeholder(user.email),
                      h.Value(model.deleteConfirmText),
                      h.Attribute("autocomplete", "off"),
                      h.OnInput((value) => Message.ChangedDeleteConfirm({ value })),
                    ]),
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.button([h.Class("btn"), h.Type("button"), h.OnClick(Message.CancelledDeleteUser())], ["Cancel"]),
              h.button([h.Class("btn btn-danger"), h.Type("submit"), h.Disabled(!matches)], ["Permanently delete user"]),
            ],
          ),
        ],
      ),
    ],
  );
};

// ---------------------------------------------------------------- teams

const teamsView = (model: Model, h: H): Html =>
  h.div(
    [],
    [
      pageHead(h, "Teams", "A team is a name builds share as TURBO_TEAM. The cache only serves the teams listed here."),
      h.form(
        [h.Class("card"), h.OnSubmit(Message.SubmittedTeam())],
        [
          h.div(
            [h.Class("card-header")],
            [h.h2([h.Class("h-plain")], ["Create a team"]), h.span([h.Class("faint smaller")], ["Builds can use it at once"])],
          ),
          h.div(
            [h.Class("card-pad")],
            [
              h.div(
                [h.Class("form-grid")],
                [
                  field(
                    h,
                    "team-name",
                    ["Team name"],
                    h.input([
                      h.Id("team-name"),
                      h.Type("text"),
                      h.Class("mono"),
                      h.Placeholder("e.g. web"),
                      h.Value(model.teamName),
                      h.OnInput((value) => Message.ChangedTeamName({ value })),
                    ]),
                    "Letters, digits, hyphens and underscores. It cannot be renamed.",
                  ),
                  field(
                    h,
                    "team-description",
                    ["Description ", h.span([h.Class("faint")], ["(optional)"])],
                    h.input([
                      h.Id("team-description"),
                      h.Type("text"),
                      h.Placeholder("What builds use this team"),
                      h.Value(model.teamDescription),
                      h.OnInput((value) => Message.ChangedTeamDescription({ value })),
                    ]),
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.span([h.Class("muted small")], ["Users with no teams assigned can use it straight away."]),
              h.button([h.Class("btn btn-primary"), h.Type("submit"), h.Disabled(model.busy || model.teamName.trim() === "")], ["Create team"]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [
          h.div([h.Class("card-header")], [h.h2([h.Class("h-plain")], ["All teams"]), h.span([h.Class("muted small")], [plural(model.teams.length, "team")])]),
          model.teams.length === 0
            ? h.p([h.Class("empty")], [model.teamsLoaded ? "No teams yet. Until there is one, the cache refuses every request." : "Loading…"])
            : h.ul(
                [h.Class("ledger-list")],
                model.teams.map((team) =>
                  h.li(
                    [h.Class("ledger-row"), h.DataAttribute("team", team.name)],
                    [
                      h.div(
                        [h.Class("row-main")],
                        [
                          h.div([h.Class("row-title-line")], [h.span([h.Class("row-name mono")], [team.name])]),
                          h.div(
                            [h.Class("row-meta")],
                            [
                              ...(team.description === "" ? [] : [h.span([], [team.description])]),
                              h.span([], [team.users === undefined || team.users === 0 ? "No users limited to it" : `${plural(team.users, "user")} limited to it`]),
                              h.span([], [`Created ${date(team.createdAt)}`]),
                            ],
                          ),
                        ],
                      ),
                      h.div(
                        [h.Class("row-actions")],
                        [
                          h.button(
                            [h.Class("btn btn-sm btn-danger-ghost"), h.Type("button"), h.AriaLabel(`Delete ${team.name}`), h.OnClick(Message.ClickedDeleteTeam({ name: team.name }))],
                            ["Delete"],
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
        ],
      ),
    ],
  );

/** Deleting a team: what stops working, and its name typed out to go ahead. */
const deleteTeamView = (model: Model, team: Api.Team, h: H): Html => {
  const matches = model.deleteConfirmText.trim() === team.name;
  return h.div(
    [h.Class("modal-stage")],
    [
      h.form(
        [h.Class("modal-box"), h.Role("alertdialog"), h.AriaLabel(`Delete team ${team.name}?`), h.OnSubmit(Message.ConfirmedDeleteTeam({ name: team.name }))],
        [
          h.div(
            [h.Class("card-pad")],
            [
              h.div([h.Class("mb-8")], [badge(h, "Takes effect immediately", "danger")]),
              h.h1([h.Class("h-screen")], [`Delete team ${team.name}?`]),
              h.p([h.Class("subtitle")], ["Builds using this team will stop getting cache hits and their uploads will be refused."]),
              h.ul(
                [h.Class("consequence-list")],
                [
                  h.li([], [h.strong([], ["Every request"]), " with TURBO_TEAM=", h.span([h.Class("mono")], [team.name]), " will be refused."]),
                  h.li(
                    [],
                    [
                      h.strong([], [team.users === undefined || team.users === 0 ? "No users" : plural(team.users, "user")]),
                      " limited to it keep its name, which will match nothing. They are not given other teams.",
                    ],
                  ),
                  h.li([], [h.strong([], ["Its artifacts"]), " are not erased. They stay until they expire."]),
                  h.li([], ["Creating a team with this name again ", h.strong([], ["brings all of that back"]), "."]),
                ],
              ),
              h.div(
                [h.Class("mt-16")],
                [
                  field(
                    h,
                    "delete-team-confirm",
                    ["Type ", h.span([h.Class("mono")], [team.name]), " to confirm"],
                    h.input([
                      h.Id("delete-team-confirm"),
                      h.Type("text"),
                      h.Class("mono"),
                      h.Placeholder(team.name),
                      h.Value(model.deleteConfirmText),
                      h.Attribute("autocomplete", "off"),
                      h.OnInput((value) => Message.ChangedDeleteConfirm({ value })),
                    ]),
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.button([h.Class("btn"), h.Type("button"), h.OnClick(Message.CancelledDeleteTeam())], ["Cancel"]),
              h.button([h.Class("btn btn-danger"), h.Type("submit"), h.Disabled(!matches)], ["Delete team"]),
            ],
          ),
        ],
      ),
    ],
  );
};

// ---------------------------------------------------------------- audit

const text = (value: unknown) => (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "");

/** One audit event as a sentence. */
const describe = (event: Api.AuditEvent, h: H): ReadonlyArray<Html | string> => {
  const detail = (typeof event.detail === "object" && event.detail !== null ? event.detail : {}) as Record<string, unknown>;
  const who = h.strong([], [event.actor ?? "Someone not signed in"]);
  const mono = (value: unknown) => h.span([h.Class("mono")], [text(value) || (event.target ?? "")]);
  switch (event.action) {
    case "token.created":
      return [who, " created token ", mono(detail.name), ` (${detail.access === "write" ? "read & write" : "read only"})`];
    case "token.revoked":
      return [who, " revoked token ", mono(detail.name)];
    case "user.invited":
      return [who, " invited ", mono(detail.email), ` as ${text(detail.role)}`, ...(detail.teams === undefined ? [] : [` for teams ${text(detail.teams)}`])];
    case "user.updated":
      return [
        who,
        " changed ",
        mono(detail.email),
        ": ",
        [
          ...(detail.role === undefined ? [] : [`role to ${text(detail.role)}`]),
          ...(detail.disabled === undefined ? [] : [detail.disabled === true ? "disabled" : "enabled"]),
          ...(detail.teams === undefined ? [] : [`teams to ${text(detail.teams)}`]),
          ...(detail.name === undefined ? [] : [`name to ${text(detail.name)}`]),
        ].join(", "),
      ];
    case "team.created":
      return [who, " created team ", mono(event.target)];
    case "team.deleted":
      return [who, " deleted team ", mono(event.target)];
    case "user.deleted":
      return [who, " deleted ", mono(detail.email)];
    case "user.link":
      return [who, " made a sign-in link for ", mono(detail.email)];
    case "user.signed-out":
      return [who, " signed out ", mono(detail.email), " everywhere"];
    case "link.emailed":
      return ["A sign-in link was requested and emailed to ", mono(event.target)];
    case "setup.used":
      return ["The setup link signed in ", mono(event.target)];
    case "setup.refused":
      return ["Someone tried the setup link with a wrong token"];
    default:
      return [who, " ", event.target ?? ""];
  }
};

const isDangerous = (event: Api.AuditEvent) =>
  ["user.deleted", "team.deleted", "token.revoked", "setup.refused"].includes(event.action) ||
  (event.action === "user.updated" && (event.detail as { disabled?: unknown } | null)?.disabled === true);

const auditView = (model: Model, h: H): Html => {
  const filter = model.auditFilter.trim().toLowerCase();
  const shown = model.audit.filter((event) =>
    [event.action, event.actor ?? "", event.target ?? "", JSON.stringify(event.detail ?? "")].join(" ").toLowerCase().includes(filter),
  );
  return h.div(
    [],
    [
      pageHead(h, "Audit log", "The last 200 security and access changes, newest first. Times are in your time zone."),
      h.div(
        [h.Class("toolbar")],
        [
          h.input([
            h.Type("text"),
            h.AriaLabel("Filter the audit log"),
            h.Placeholder("Filter by person, event or detail…"),
            h.Value(model.auditFilter),
            h.OnInput((value) => Message.ChangedAuditFilter({ value })),
          ]),
        ],
      ),
      h.div(
        [h.Class("card")],
        shown.length === 0
          ? [h.p([h.Class("empty")], [model.audit.length === 0 ? "Nothing yet." : "No events match that filter."])]
          : shown.map((event) =>
              h.div(
                [h.Class("audit-row")],
                [
                  h.span([h.Class("mono faint")], [moment(event.at)]),
                  h.span([h.Class(isDangerous(event) ? "audit-event danger-text" : "audit-event")], [event.action]),
                  h.div([], describe(event, h)),
                ],
              ),
            ),
      ),
    ],
  );
};

// ---------------------------------------------------------------- account

const passkeyAdded = (passkey: Api.Passkey) => {
  const at = typeof passkey.createdAt === "string" || typeof passkey.createdAt === "number" ? new Date(passkey.createdAt).getTime() : Number.NaN;
  return Number.isNaN(at) ? "" : `Added ${date(at)}`;
};

const accountView = (model: Model, me: Api.User, h: H): Html =>
  h.div(
    [],
    [
      pageHead(h, "Account", "Your display name, passkeys and browser sessions."),
      ...(model.passkeysLoaded && model.passkeys.length === 0
        ? [
            h.div(
              [h.Class("callout callout-warn"), h.Role("note")],
              [
                h.div(
                  [h.Class("grow")],
                  [
                    h.div([h.Class("callout-title")], ["No passkey registered"]),
                    h.div([h.Class("callout-body")], ["Add a passkey (Touch ID, Windows Hello or a hardware key) below. Without one you need a new sign-in link every time."]),
                  ],
                ),
              ],
            ),
          ]
        : []),
      h.form(
        [h.Class("card"), h.OnSubmit(Message.SubmittedName())],
        [
          h.div([h.Class("card-header")], [h.h2([h.Class("h-plain")], ["Profile"])]),
          h.div(
            [h.Class("card-pad")],
            [
              h.div(
                [h.Class("form-grid")],
                [
                  field(
                    h,
                    "account-name",
                    ["Display name"],
                    h.input([h.Id("account-name"), h.Type("text"), h.Value(model.nameDraft), h.OnInput((value) => Message.ChangedNameDraft({ value }))]),
                  ),
                  h.div(
                    [h.Class("field")],
                    [
                      h.span([h.Class("field-label")], ["Email, role & teams"]),
                      h.div(
                        [h.Class("plain-value")],
                        [
                          h.span([h.Class("mono")], [me.email]),
                          " · ",
                          badge(h, roleName[me.role]),
                          " · ",
                          ...(me.teams === null ? ["All teams"] : teamTags(h, me.teams)),
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("card-footer")],
            [
              h.span([h.Class("faint smaller")], ["Shown in the user list and the audit log."]),
              h.button(
                [h.Class("btn btn-primary btn-sm"), h.Type("submit"), h.Disabled(model.nameDraft.trim() === "" || model.nameDraft.trim() === me.name)],
                ["Save name"],
              ),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [
          h.div([h.Class("card-header")], [h.h2([h.Class("h-plain")], ["Passkeys"]), h.span([h.Class("muted small")], [plural(model.passkeys.length, "passkey")])]),
          model.passkeys.length === 0
            ? h.p([h.Class("empty")], ["No passkeys yet."])
            : h.ul(
                [h.Class("ledger-list")],
                model.passkeys.map((passkey) =>
                  h.li(
                    [h.Class("ledger-row"), h.DataAttribute("passkey", passkey.name ?? "")],
                    [
                      h.div(
                        [h.Class("row-main")],
                        [
                          h.div([h.Class("row-title-line")], [h.span([h.Class("row-name")], [passkey.name ?? "Unnamed passkey"])]),
                          h.div([h.Class("row-meta")], [h.span([], [passkeyAdded(passkey)])]),
                        ],
                      ),
                      h.div(
                        [h.Class("row-actions")],
                        [
                          h.button(
                            [h.Class("btn btn-sm btn-danger-ghost"), h.Type("button"), h.OnClick(Message.ClickedRemovePasskey({ id: passkey.id }))],
                            ["Remove"],
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
          h.form(
            [h.Class("card-footer"), h.OnSubmit(Message.SubmittedPasskey())],
            [
              h.div(
                [h.Class("grow")],
                [
                  field(
                    h,
                    "passkey-name",
                    ["Name for the new passkey ", h.span([h.Class("faint")], ["(optional)"])],
                    h.input([
                      h.Id("passkey-name"),
                      h.Type("text"),
                      h.Placeholder("e.g. Work laptop"),
                      h.Value(model.passkeyName),
                      h.OnInput((value) => Message.ChangedPasskeyName({ value })),
                    ]),
                  ),
                ],
              ),
              h.button([h.Class("btn btn-primary"), h.Type("submit"), h.Disabled(model.busy)], ["Add passkey"]),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class("card")],
        [
          h.div([h.Class("card-header")], [h.h2([h.Class("h-plain")], ["Sessions"])]),
          h.ul(
            [h.Class("ledger-list")],
            [
              h.li(
                [h.Class("ledger-row")],
                [
                  h.div(
                    [h.Class("row-main")],
                    [
                      h.div([h.Class("row-name")], ["Sign out everywhere else"]),
                      h.div([h.Class("muted small")], ["Ends your sessions in every other browser, immediately. Your cache tokens are not affected."]),
                    ],
                  ),
                  h.div(
                    [h.Class("row-actions")],
                    [h.button([h.Class("btn btn-sm"), h.Type("button"), h.OnClick(Message.ClickedSignOutElsewhere())], ["Sign out other sessions"])],
                  ),
                ],
              ),
              h.li(
                [h.Class("ledger-row")],
                [
                  h.div(
                    [h.Class("row-main")],
                    [
                      h.div([h.Class("row-name")], ["Sign out of this browser"]),
                      h.div([h.Class("muted small")], ["You will need a passkey or a sign-in link to come back."]),
                    ],
                  ),
                  h.div(
                    [h.Class("row-actions")],
                    [h.button([h.Class("btn btn-sm btn-danger-ghost"), h.Type("button"), h.OnClick(Message.ClickedSignOut())], ["Sign out"])],
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    ],
  );

// ---------------------------------------------------------------- first run

const step = (h: H, number: string, primary: boolean, title: ReadonlyArray<Html | string>, body: string, action: Html): Html =>
  h.div(
    [h.Class("step-item")],
    [
      h.div([h.Class(primary ? "step-num primary" : "step-num")], [number]),
      h.div([h.Class("step-body")], [h.div([h.Class("row mb-8")], title), h.p([h.Class("muted small mt-0 mb-12")], [body]), action]),
    ],
  );

const welcomeView = (me: Api.User, h: H): Html =>
  h.div(
    [h.Class("container-mid")],
    [
      pageHead(h, "Finish setting up", "You are signed in, but only in this browser. Do the first step before you close this tab."),
      h.div(
        [h.Class("card")],
        [
          step(
            h,
            "1",
            true,
            [h.h3([h.Class("h-plain")], ["Register a passkey"]), badge(h, "Recommended now", "warn")],
            "You have no passkey. Without one you will need a new sign-in link when this session ends.",
            h.button([h.Class("btn btn-primary"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "account" }))], ["Add a passkey"]),
          ),
          ...(me.role === "admin"
            ? [
                step(
                  h,
                  "2",
                  false,
                  [h.h3([h.Class("h-plain")], ["Create a team"])],
                  "A team is the name builds share as TURBO_TEAM. The cache refuses every request until one exists.",
                  h.button([h.Class("btn"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "teams" }))], ["Create a team"]),
                ),
              ]
            : []),
          step(
            h,
            me.role === "admin" ? "3" : "2",
            false,
            [h.h3([h.Class("h-plain")], ["Create your first cache token"])],
            "Make a token and set TURBO_API, TURBO_TEAM and TURBO_TOKEN on your laptop or CI runner.",
            h.button([h.Class("btn"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "tokens" }))], ["Create a token"]),
          ),
          ...(me.role === "admin"
            ? [
                step(
                  h,
                  "4",
                  false,
                  [h.h3([h.Class("h-plain")], ["Invite teammates"]), h.span([h.Class("faint")], ["(optional)"])],
                  "Add a second administrator as a backup, or invite developers as writers or readers.",
                  h.button([h.Class("btn"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "users" }))], ["Invite users"]),
                ),
              ]
            : []),
        ],
      ),
      h.div(
        [h.Class("text-right")],
        [h.button([h.Class("btn btn-ghost"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "tokens" }))], ["Skip for now and go to My tokens →"])],
      ),
    ],
  );

// ---------------------------------------------------------------- shell

const header = (model: Model, me: Api.User, h: H, withNav: boolean): Html => {
  const live = model.tokens.filter(isLive).length;
  const tabs: ReadonlyArray<readonly [Page, string, number | null]> = [
    ["tokens", "My tokens", model.tokensLoaded ? live : null],
    ...(me.role === "admin"
      ? ([
          ["users", "Users", model.users.length === 0 ? null : model.users.length],
          ["teams", "Teams", model.teamsLoaded ? model.teams.length : null],
          ["all-tokens", "All tokens", model.allTokens.length === 0 ? null : model.allTokens.filter(isLive).length],
          ["audit", "Audit log", null],
        ] as const)
      : []),
    ["account", "Account", null],
  ];
  return h.header(
    [h.Class("app-header")],
    [
      h.div(
        [h.Class("app-header-inner")],
        [
          h.div(
            [h.Class("header-top")],
            [
              h.div(
                [h.Class("brand-lockup")],
                [brandMark(h), h.span([h.Class("brand-title")], ["Turbo Cache"]), h.span([h.Class("brand-host")], [window.location.host])],
              ),
              h.div(
                [h.Class("user-chip")],
                [
                  h.span([], [me.name || me.email]),
                  h.span([h.Class("role-pill")], [roleName[me.role]]),
                  h.button([h.Class("btn btn-sm btn-ghost"), h.Type("button"), h.OnClick(Message.ClickedSignOut())], ["Sign out"]),
                ],
              ),
            ],
          ),
          ...(withNav
            ? [
                h.nav(
                  [h.Class("top-nav"), h.AriaLabel("Primary")],
                  tabs.map(([page, label, count]) =>
                    h.button(
                      [
                        h.Class(model.page === page ? "nav-link current" : "nav-link"),
                        h.Type("button"),
                        h.AriaCurrent(model.page === page ? "page" : "false"),
                        h.DataAttribute("nav", page),
                        h.OnClick(Message.ShowedPage({ page })),
                      ],
                      [label, ...(count === null ? [] : [h.span([h.Class("nav-count")], [String(count)])])],
                    ),
                  ),
                ),
              ]
            : []),
        ],
      ),
    ],
  );
};

const noPasskey = (model: Model, h: H): ReadonlyArray<Html> =>
  model.passkeysLoaded && model.passkeys.length === 0 && model.page !== "account" && model.page !== "welcome"
    ? [
        h.div(
          [h.Class("callout callout-warn"), h.Role("note")],
          [
            h.div(
              [h.Class("grow")],
              [
                h.div([h.Class("callout-title")], ["No passkey registered"]),
                h.div([h.Class("callout-body")], ["Add one so you can sign in again without a link."]),
              ],
            ),
            h.button([h.Class("btn btn-sm btn-primary"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "account" }))], ["Add a passkey"]),
          ],
        ),
      ]
    : [];

/** With no teams the cache serves nobody, so say so wherever tokens are made. */
const noTeams = (model: Model, me: Api.User, h: H): ReadonlyArray<Html> =>
  model.teamsLoaded && model.teams.length === 0 && model.page === "tokens"
    ? [
        h.div(
          [h.Class("callout callout-warn"), h.Role("note")],
          [
            h.div(
              [h.Class("grow")],
              [
                h.div([h.Class("callout-title")], [me.role === "admin" ? "No teams yet" : "You have no teams"]),
                h.div(
                  [h.Class("callout-body")],
                  [
                    me.role === "admin"
                      ? "The cache only serves teams you have created. Until there is one, it refuses every request."
                      : "The cache only serves teams an administrator has created and let you use. Ask one.",
                  ],
                ),
              ],
            ),
            ...(me.role === "admin"
              ? [h.button([h.Class("btn btn-sm btn-primary"), h.Type("button"), h.OnClick(Message.ShowedPage({ page: "teams" }))], ["Create a team"])]
              : []),
          ],
        ),
      ]
    : [];

const titles: Record<Page, string> = {
  welcome: "Finish setting up",
  tokens: "My tokens",
  account: "Account",
  users: "Users",
  teams: "Teams",
  "all-tokens": "All tokens",
  audit: "Audit log",
};

export const view = (model: Model, h: H): Document => {
  if (model.phase === "loading") {
    return { title: "Turbo Cache", body: narrow(h, [h.p([h.Class("muted")], ["Loading…"])]) };
  }
  if (model.phase === "setup") {
    return {
      title: "Setting up · Turbo Cache",
      body: narrow(h, [
        ...notices(model, h),
        h.p([h.Class("muted")], [model.error === "" ? "Signing you in as the first administrator…" : "Use the setup link from your deploy output."]),
      ]),
    };
  }
  const me = model.me;
  if (model.phase === "anonymous" || me === null) {
    return { title: "Sign in · Turbo Cache", body: signInView(model, h) };
  }

  // The two moments that get the screen to themselves.
  if (model.reveal !== null && model.reveal.kind === "token") {
    return { title: "New token · Turbo Cache", body: h.div([], [header(model, me, h, false), secretView(model.reveal, h)]) };
  }
  const deleting = model.confirmDelete === null ? undefined : model.users.find((user) => user.id === model.confirmDelete);
  if (deleting !== undefined) {
    return { title: `Delete ${deleting.name}? · Turbo Cache`, body: h.div([], [header(model, me, h, false), deleteView(model, deleting, h)]) };
  }

  const deletingTeam = model.confirmDeleteTeam === null ? undefined : model.teams.find((team) => team.name === model.confirmDeleteTeam);
  if (deletingTeam !== undefined) {
    return { title: `Delete team ${deletingTeam.name}? · Turbo Cache`, body: h.div([], [header(model, me, h, false), deleteTeamView(model, deletingTeam, h)]) };
  }

  return {
    title: `${titles[model.page]} · Turbo Cache`,
    body: h.div(
      [],
      [
        header(model, me, h, true),
        h.main(
          [h.Class("container")],
          [
            ...noPasskey(model, h),
            ...noTeams(model, me, h),
            ...notices(model, h),
            model.page === "welcome"
              ? welcomeView(me, h)
              : model.page === "tokens"
                ? tokensView(model, me, h)
                : model.page === "account"
                  ? accountView(model, me, h)
                  : model.page === "users"
                    ? usersView(model, me, h)
                    : model.page === "teams"
                      ? teamsView(model, h)
                    : model.page === "all-tokens"
                      ? allTokensView(model, h)
                      : auditView(model, h),
          ],
        ),
      ],
    ),
  };
};
