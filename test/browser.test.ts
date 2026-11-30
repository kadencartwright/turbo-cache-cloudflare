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
import { ADMIN_EMAIL, call } from "./harness.ts";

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
        await page.getByText(ADMIN_EMAIL).first().waitFor();
        await page.getByText("You have no passkey.").waitFor();
        await shot(page, "1-tokens-empty");

        // Enrol a passkey.
        await page.getByRole("button", { name: "Add a passkey" }).first().click();
        await page.getByRole("heading", { name: "Account" }).waitFor();
        await page.getByLabel("Name for the new passkey (optional)").fill("Test laptop");
        await page.getByRole("button", { name: "Add a passkey" }).click();
        await page.getByText("Passkey added.").waitFor();
        await page.locator('[data-passkey="Test laptop"]').waitFor();
        await shot(page, "2-account");

        // Sign out, then back in with nothing but the passkey.
        await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
        await page.getByRole("heading", { name: "Sign in" }).waitFor();
        await page.getByText("This cache does not send email.").waitFor();
        await shot(page, "3-sign-in");
        await page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await page.getByRole("heading", { name: "My tokens" }).waitFor();
        await page.getByText(ADMIN_EMAIL).first().waitFor();
        expect(await page.getByText("You have no passkey.").count()).toBe(0);

        // Removing the passkey brings the reminder back.
        await page.getByRole("button", { name: "Account" }).click();
        await page.locator('[data-passkey="Test laptop"]').getByRole("button", { name: "Remove" }).click();
        await page.getByText("Passkey removed.").waitFor();
        await page.getByText("No passkeys.").waitFor();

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
        await page.getByLabel("Name").fill("browser-ci");
        await page.getByLabel("Access").selectOption("write");
        await page.getByLabel("Teams (blank for all)").fill("web, docs");
        await page.getByLabel("Expires").selectOption("30");
        await page.getByRole("button", { name: "Create token" }).click();

        const revealed = page.locator('[data-reveal="token"]');
        await revealed.waitFor();
        const value = (await revealed.locator("[data-secret]").textContent()) ?? "";
        expect(value).toMatch(/^tcc_[0-9a-f]{48}$/);
        await revealed.getByText(`export TURBO_TOKEN=${value}`).waitFor();
        await revealed.getByRole("button", { name: "Copy" }).click();
        await revealed.getByRole("button", { name: "Copied" }).waitFor();
        expect(await page.evaluate("navigator.clipboard.readText()")).toBe(value);
        await shot(page, "4-token-created");

        const row = page.locator('[data-token="browser-ci"]');
        await row.getByText("web, docs").waitFor();
        await row.getByText("active").waitFor();
        // The secret is on screen once: dismissing it removes it from the page.
        await revealed.getByRole("button", { name: "Done" }).click();
        await revealed.waitFor({ state: "detached" });
        expect(await page.content()).not.toContain(value);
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
        await page.locator('[data-token="browser-ci"]').getByText("revoked").waitFor();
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
        await page.getByRole("button", { name: "Users" }).click();
        await page.getByRole("heading", { name: "Users" }).waitFor();
        await page.getByLabel("Email address").fill("invited@example.com");
        await page.getByLabel("Name (optional)").fill("Invited Person");
        await page.getByLabel("Role", { exact: true }).selectOption("writer");
        await page.getByRole("button", { name: "Invite" }).click();

        const revealed = page.locator('[data-reveal="link"]');
        await revealed.waitFor();
        await revealed.getByText("Send it to them yourself.").waitFor();
        const link = (await revealed.locator("[data-secret]").textContent()) ?? "";
        expect(link).toContain("/api/auth/magic-link/verify?token=");
        const row = page.locator('[data-user="invited@example.com"]');
        await row.getByText("Invited Person").waitFor();
        await shot(page, "5-users");

        // The audit log shows the invitation.
        await page.getByRole("button", { name: "Audit log" }).click();
        await page.getByText("user.invited").first().waitFor();
        await shot(page, "6-audit");

        // The invited person follows the link in their own browser.
        const theirs = await page.context().browser()!.newContext();
        const invited = await theirs.newPage();
        await invited.goto(link);
        await invited.getByRole("heading", { name: "My tokens" }).waitFor();
        await invited.getByText("invited@example.com").first().waitFor();
        expect(await invited.getByRole("button", { name: "Users" }).count()).toBe(0);
        expect(await invited.getByRole("button", { name: "Audit log" }).count()).toBe(0);

        // The administrator disables them: their next request signs them out.
        await page.getByRole("button", { name: "Users" }).click();
        await page.locator('[data-user="invited@example.com"]').getByRole("button", { name: "Disable" }).click();
        await page.getByText("Disabled.").waitFor();
        await page.locator('[data-user="invited@example.com"]').getByText("disabled").waitFor();
        await invited.getByRole("button", { name: "Account" }).click();
        await invited.getByRole("heading", { name: "Sign in" }).waitFor();
        await theirs.close();

        // Deleting asks first.
        const again = page.locator('[data-user="invited@example.com"]');
        await again.getByRole("button", { name: "Delete" }).click();
        await again.getByText("Delete for good?").waitFor();
        await again.getByRole("button", { name: "Yes, delete" }).click();
        await page.getByText("Deleted the user").waitFor();
        await page.locator('[data-user="invited@example.com"]').waitFor({ state: "detached" });
        expect(problems).toEqual([]);
      });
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
