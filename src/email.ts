/**
 * Outgoing email, through Cloudflare Email Service. Optional: without
 * `TURBO_CACHE_EMAIL_FROM` nothing is bound and nothing is sent, and sign-in
 * links are handed to an administrator to pass on instead.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/**
 * The address sign-in links are sent from, e.g. `cache@example.com`. Its
 * domain must be set up for sending in your Cloudflare account.
 */
export const EmailFrom = Config.option(Config.String("TURBO_CACHE_EMAIL_FROM"));

export const Sender = Cloudflare.Email.SendEmail("Email");

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const make = Effect.gen(function* () {
  const from = yield* EmailFrom;
  if (Option.isNone(from)) return undefined;
  const sender = yield* Cloudflare.Email.Send(yield* Sender);

  /** Emails a sign-in link. `reason` is the sentence that says why it was sent. */
  const sendSignInLink = (to: string, link: string, reason: string) =>
    sender.send({
      from: { email: from.value, name: "Turbo Cache" },
      to,
      subject: "Your Turbo Cache sign-in link",
      text: `${reason}\n\nSign in: ${link}\n\nThe link works once and expires in an hour. If you did not expect it, ignore this email.`,
      html: `<p>${escapeHtml(reason)}</p><p><a href="${escapeHtml(link)}">Sign in to Turbo Cache</a></p><p>The link works once and expires in an hour. If you did not expect it, ignore this email.</p>`,
    });

  return { sendSignInLink };
});

export type Email = Effect.Success<typeof make>;
