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

/** A harness for one test file. `stage` keeps each file's local deployment apart. */
export const make = (stage: string) => {
  const api = Test.make({ providers: Cloudflare.providers(), dev: true, stage });
  const stack = api.beforeAll(api.deploy(Stack));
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
