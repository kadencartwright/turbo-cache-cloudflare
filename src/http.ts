/** Response helpers shared by the cache protocol and the admin API. */
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { ...HEADERS, ...headers } });

/** An error in the shape turbo parses: `{ error: { code, message } }`. */
export const fail = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);
