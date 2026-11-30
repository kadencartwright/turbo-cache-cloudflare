/**
 * The admin UI in a real browser (headless Chromium) against the locally
 * emulated cache. Passkeys use Chromium's virtual authenticator, so the
 * WebAuthn ceremonies run for real: the browser signs, the Worker verifies.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import { type Browser, chromium, type Page } from "playwright-core";
import { describe, expect } from "vitest";
import * as Harness from "./harness.ts";
import { call } from "./harness.ts";

const { test, stack } = Harness.make("browser");

const shots = resolve(import.meta.dirname, "../.local/screenshots");

/** A page with a platform authenticator that approves every prompt. */
const withPage = <A>(use: (page: Page, problems: string[]) => Promise<A>) =>
  Effect.acquireUseRelease(
    Effect.promise(() => chromium.launch({ headless: true })),
    (browser: Browser) =>
      Effect.promise(async () => {
        const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("console", (message) => {
          if (message.type() === "error") problems.push(message.text());
        });
        page.on("pageerror", (error) => problems.push(String(error)));
        const cdp = await context.newCDPSession(page);
        await cdp.send("WebAuthn.enable");
        await cdp.send("WebAuthn.addVirtualAuthenticator", {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        });
        return await use(page, problems);
      }),
    (browser) => Effect.promise(() => browser.close()),
  );

const shot = async (page: Page, name: string) => {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}.png`), fullPage: true });
};

describe("admin UI", () => {
  test(
    "sets up the first administrator, enrols a passkey and signs back in with it",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      yield* withPage(async (page, problems) => {
        // The setup link signs in and leaves no token in the address bar.
        await page.goto(setupUrl);
        await page.getByRole("heading", { name: "My tokens" }).waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
        expect(page.url()).not.toContain("#");
        await page.locator(".user-chip").getByText("Administrator").waitFor();
        await page.getByText("No passkey registered").waitFor();
        await shot(page, "1-tokens");

        // Enrol a passkey.
        await page.getByRole("button", { name: "Add a passkey" }).first().click();
        await page.getByRole("heading", { name: "Account" }).waitFor();
        await page.getByLabel("Name for the new passkey (optional)").fill("Test laptop");
        await page.getByRole("button", { name: "Add passkey" }).click();
        await page.getByText("Passkey added.").waitFor();
        await page.locator('[data-passkey="Test laptop"]').waitFor();
        await shot(page, "2-account");

        // Sign out, then back in with nothing but the passkey.
        await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
        await page.getByRole("heading", { name: "Sign in" }).waitFor();
        await page.getByText("This cache does not send email.").waitFor();
        await page.getByText(new URL(url).host).waitFor();
        await shot(page, "3-sign-in");
        await page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await page.getByRole("heading", { name: "My tokens" }).waitFor();
        await page.locator(".user-chip").getByText("Administrator").waitFor();
        expect(await page.getByText("No passkey registered").count()).toBe(0);

        // Removing the passkey brings the reminder back.
        await page.locator('[data-nav="account"]').click();
        await page.locator('[data-passkey="Test laptop"]').getByRole("button", { name: "Remove" }).click();
        await page.getByText("Passkey removed.").waitFor();
        await page.getByText("No passkey registered").waitFor();

        expect(problems).toEqual([]);
      });
      // A used setup link's sign-in link is spent, but the cache itself is untouched.
      expect((yield* call(url, "GET", "/v8/artifacts/status")).status).toBe(401);
    }),
  );

  test(
    "creates a token that works, and revokes it",
    Effect.gen(function* () {
      const { url, setupUrl } = yield* stack;
      const secret = yield* withPage(async (page, problems) => {
        await page.goto(setupUrl);
        await page.getByRole("heading", { name: "My tokens" }).waitFor();
        await page.getByLabel("Token name").fill("browser-ci");
        await page.getByRole("radio", { name: "Read & write" }).check();
        // Teams are ticked from the ones that exist, not typed.
        await page.locator('input[name="token-team"][value="web"]').check();
        await page.locator('input[name="token-team"][value="docs"]').check();
        await page.getByLabel("Expiration").selectOption("30");
        await page.getByRole("button", { name: "Create token" }).click();

        // The secret has the screen to itself: no navigation, and no way out
        // until the box is ticked.
        const revealed = page.locator('[data-reveal="token"]');
        await revealed.waitFor();
        expect(await page.locator("[data-nav]").count()).toBe(0);
        const value = (await revealed.locator("[data-secret]").textContent()) ?? "";
        expect(value).toMatch(/^tcc_[0-9a-f]{48}$/);
        expect(await revealed.locator("[data-env]").textContent()).toBe(
          `TURBO_API=${url}\nTURBO_TEAM=web\nTURBO_TOKEN=${value}`,
        );
        await revealed.getByRole("button", { name: "Copy token" }).click();
        await revealed.getByRole("button", { name: "Copied" }).waitFor();
        expect(await page.evaluate("navigator.clipboard.readText()")).toBe(value);
        await revealed.getByRole("button", { name: "Copy block" }).click();
        await revealed.getByRole("button", { name: "Copied" }).nth(1).waitFor();
        expect(await page.evaluate("navigator.clipboard.readText()")).toContain(`TURBO_TOKEN=${value}`);
        const done = revealed.getByRole("button", { name: "Done, return to My tokens" });
        expect(await done.isDisabled()).toBe(true);
        await shot(page, "4-token-secret");
        await revealed.getByRole("checkbox").check();
        await done.click();
        await revealed.waitFor({ state: "detached" });
        expect(await page.content()).not.toContain(value);

        const row = page.locator('[data-token="browser-ci"]');
        await row.getByText("web", { exact: true }).waitFor();
        await row.getByText("docs", { exact: true }).waitFor();
        await row.getByText("Active").waitFor();
        await row.getByText("Read & write").waitFor();
        await shot(page, "5-tokens");
        expect(problems).toEqual([]);
        return value;
      });

      const put = call(url, "PUT", "/v8/artifacts/bbbbbbbbbbbbbbbb", {
        token: secret,
        team: "web",
        body: Harness.payload(32),
      });
      expect((yield* put).status).toBe(202);
      expect(
        (yield* call(url, "GET", "/v8/artifacts/bbbbbbbbbbbbbbbb", { token: secret, team: "mobile" }))
          .status,
      ).toBe(403);

      yield* withPage(async (page) => {
        await page.goto(setupUrl);
        await page.locator('[data-token="browser-ci"]').getByRole("button", { name: "Revoke" }).click();
        await page.getByText("Token revoked.").waitFor();
        await page.locator('[data-token="browser-ci"]').getByText("Revoked", { exact: true }).waitFor();
        // A token that no longer works sinks below the ones that do.
        const names = await page.locator("[data-token]").evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("data-token")),
        );
        expect(names.at(-1)).toBe("browser-ci");
      });
      expect((yield* put).status).toBe(401);
    }),
  );

  test(
    "invites a user who signs in with the link and sees only their own things",
    Effect.gen(function* () {
      const { setupUrl } = yield* stack;
      yield* withPage(async (page, problems) => {
        await page.goto(setupUrl);
        await page.locator('[data-nav="users"]').click();
        await page.getByRole("heading", { name: "Users", exact: true }).waitFor();
        await page.getByLabel("Email address").fill("invited@example.com");
        await page.getByLabel("Display name (optional)").fill("Invited Person");
        await page.getByRole("radio", { name: /^Writer/ }).check();
        await page.getByRole("button", { name: "Send invite" }).click();

        const revealed = page.locator('[data-reveal="link"]');
        await revealed.waitFor();
        await revealed.getByText("Send it to them yourself.").waitFor();
        const link = (await revealed.locator("[data-secret]").textContent()) ?? "";
        expect(link).toContain("/api/auth/magic-link/verify?token=");
        const row = page.locator('[data-user="invited@example.com"]');
        await row.getByText("Invited Person").waitFor();
        await row.getByText("No passkey").waitFor();

        // Assign them teams: it shows on their row and says when it takes effect.
        await row.locator("[data-teams]").getByText("All teams").waitFor();
        await row.getByRole("button", { name: "Teams" }).click();
        await row.locator('input[type="checkbox"][value="web"]').check();
        await row.locator('input[type="checkbox"][value="docs"]').check();
        await shot(page, "6-users");
        await row.getByRole("button", { name: "Save teams" }).click();
        await page.getByText("They may now use only: web, docs.").waitFor();
        await row.locator("[data-teams]").getByText("docs", { exact: true }).waitFor();

        // The audit log shows the invitation, as a sentence.
        await page.locator('[data-nav="audit"]').click();
        await page.getByText("user.invited").first().waitFor();
        await page.getByText("invited invited@example.com as writer").first().waitFor();
        await shot(page, "7-audit");

        // The invited person follows the link in their own browser.
        const theirs = await page.context().browser()!.newContext();
        const invited = await theirs.newPage();
        await invited.goto(link);
        // Someone new, with no passkey and no token, is told what to do first.
        await invited.getByRole("heading", { name: "Finish setting up" }).waitFor();
        await invited.getByText("Register a passkey").waitFor();
        expect(await invited.getByText("Invite teammates").count()).toBe(0);
        await invited.screenshot({ path: resolve(shots, "8-first-run.png") });
        await invited.getByRole("button", { name: /Skip for now/ }).click();
        await invited.getByRole("heading", { name: "My tokens" }).waitFor();
        await invited.getByText("Invited Person").first().waitFor();
        // They are only offered the teams they were given.
        await invited.locator('input[name="token-team"][value="web"]').waitFor();
        expect(
          await invited.locator('input[name="token-team"]').evaluateAll((boxes) =>
            boxes.map((box) => box.getAttribute("value")),
          ),
        ).toEqual(["docs", "web"]);
        expect(await invited.locator('[data-nav="users"]').count()).toBe(0);
        expect(await invited.locator('[data-nav="audit"]').count()).toBe(0);

        // The administrator disables them: their next request signs them out.
        await page.locator('[data-nav="users"]').click();
        await page.locator('[data-user="invited@example.com"]').getByRole("button", { name: "Disable" }).click();
        await page.getByText("Disabled.").waitFor();
        await page.locator('[data-user="invited@example.com"]').getByText("Disabled", { exact: true }).waitFor();
        await invited.locator('[data-nav="account"]').click();
        await invited.getByRole("heading", { name: "Sign in" }).waitFor();
        await theirs.close();

        // Deleting gets a screen of its own, says what it destroys, and wants
        // the email typed out.
        await page.locator('[data-user="invited@example.com"]').getByRole("button", { name: "Delete" }).click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("heading", { name: "Delete Invited Person?" }).waitFor();
        await dialog.getByText("0 passkeys").waitFor();
        const confirm = dialog.getByRole("button", { name: "Permanently delete user" });
        expect(await confirm.isDisabled()).toBe(true);
        await dialog.getByRole("textbox").fill("invited@example.co");
        expect(await confirm.isDisabled()).toBe(true);
        await dialog.getByRole("textbox").fill("invited@example.com");
        await shot(page, "9-delete");
        await confirm.click();
        await page.getByText("Deleted the user").waitFor();
        await page.locator('[data-user="invited@example.com"]').waitFor({ state: "detached" });
        expect(problems).toEqual([]);
      });
    }),
  );

  test(
    "creates a team the cache then serves, and deletes it by name",
    Effect.gen(function* () {
      const { url, setupUrl, readWriteToken: token } = yield* stack;
      const put = call(url, "PUT", "/v8/artifacts/cccccccccccccccc", {
        token,
        team: "ui-made",
        body: Harness.payload(16),
      });
      expect((yield* put).status).toBe(403);

      yield* withPage(async (page, problems) => {
        await page.goto(setupUrl);
        await page.locator('[data-nav="teams"]').click();
        await page.getByRole("heading", { name: "Teams", exact: true }).waitFor();
        await page.getByLabel("Team name").fill("ui-made");
        await page.getByLabel("Description (optional)").fill("Made in the browser test");
        await page.getByRole("button", { name: "Create team" }).click();
        await page.getByText("Team ui-made created.").waitFor();
        const row = page.locator('[data-team="ui-made"]');
        await row.getByText("Made in the browser test").waitFor();
        await row.getByText("No users limited to it").waitFor();
        await shot(page, "10-teams");

        // A bad name is refused with the reason.
        await page.getByLabel("Team name").fill("not ok");
        await page.getByRole("button", { name: "Create team" }).click();
        await page.getByRole("alert").getByText("A team name is 1 to 64").waitFor();
        expect(problems.filter((p) => !p.includes("400"))).toEqual([]);
      });
      expect((yield* put).status).toBe(202);

      yield* withPage(async (page) => {
        await page.goto(setupUrl);
        await page.locator('[data-nav="teams"]').click();
        await page.locator('[data-team="ui-made"]').getByRole("button", { name: "Delete" }).click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("heading", { name: "Delete team ui-made?" }).waitFor();
        await dialog.getByText("are not erased").waitFor();
        const confirm = dialog.getByRole("button", { name: "Delete team" });
        expect(await confirm.isDisabled()).toBe(true);
        await dialog.getByRole("textbox").fill("ui-made");
        await shot(page, "11-delete-team");
        await confirm.click();
        await page.getByText("Team ui-made deleted.").waitFor();
        await page.locator('[data-team="ui-made"]').waitFor({ state: "detached" });
      });
      expect((yield* put).status).toBe(403);
    }),
  );

  test(
    "tells someone with a spent sign-in link what happened",
    Effect.gen(function* () {
      const { url } = yield* stack;
      yield* withPage(async (page) => {
        await page.goto(`${url}/api/auth/magic-link/verify?token=not-a-token&callbackURL=/&errorCallbackURL=/%3Ferror%3Dlink`);
        await page.getByRole("heading", { name: "Sign in" }).waitFor();
        await page.getByText("That sign-in link has expired or was already used.").waitFor();
        expect(new URL(page.url()).search).toBe("");
      });
    }),
  );
});
