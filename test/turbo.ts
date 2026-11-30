/**
 * Runs the real `turbo` binary against a cache, in a throwaway one-package
 * monorepo. Local caching is off (`--cache=remote:rw`), so a cache hit can
 * only have come from the remote.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";

const turboBin = resolve(import.meta.dirname, "../node_modules/.bin/turbo");

export interface Fixture {
  readonly dir: string;
  /** The build's output file, restored by a cache hit. */
  readonly output: string;
}

/** A monorepo whose `build` writes `dist/out.txt` from `input.txt`. */
export const fixture = (options: { signature: boolean; input: string }) =>
  Effect.acquireRelease(
    Effect.sync((): Fixture => {
      const dir = mkdtempSync(join(tmpdir(), "turbo-cache-fixture-"));
      const app = join(dir, "packages/app");
      mkdirSync(app, { recursive: true });
      mkdirSync(join(dir, "home"));
      const write = (path: string, value: unknown) =>
        writeFileSync(join(dir, path), typeof value === "string" ? value : JSON.stringify(value));
      write("package.json", {
        name: "fixture",
        private: true,
        packageManager: "npm@10.9.2",
        workspaces: ["packages/*"],
      });
      write("turbo.json", {
        tasks: { build: { inputs: ["input.txt", "build.js"], outputs: ["dist/**"] } },
        remoteCache: { signature: options.signature },
      });
      write("packages/app/package.json", {
        name: "app",
        version: "0.0.0",
        scripts: { build: "node build.js" },
      });
      write("packages/app/input.txt", options.input);
      write(
        "packages/app/build.js",
        `const fs = require("node:fs");
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/out.txt", "built:" + fs.readFileSync("input.txt", "utf8"));
`,
      );
      return { dir, output: join(app, "dist/out.txt") };
    }),
    ({ dir }) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );

export interface TurboRun {
  readonly code: number;
  readonly output: string;
  readonly hit: boolean;
  readonly miss: boolean;
}

export interface TurboOptions {
  readonly url: string;
  readonly token: string;
  readonly team?: string;
  readonly signatureKey?: string;
  readonly preflight?: boolean;
}

/** `turbo run build` with only the remote cache. Never fails: read `code`. */
export const build = (fx: Fixture, options: TurboOptions) =>
  Effect.promise(
    () =>
      new Promise<TurboRun>((done) => {
        execFile(
          turboBin,
          ["run", "build", "--cache=remote:rw", ...(options.preflight ? ["--preflight"] : [])],
          {
            cwd: fx.dir,
            timeout: 90_000,
            // Nothing of the developer's own turbo or Vercel login may leak in.
            env: {
              PATH: process.env.PATH ?? "/usr/bin:/bin",
              HOME: join(fx.dir, "home"),
              XDG_CONFIG_HOME: join(fx.dir, "home/.config"),
              TURBO_API: options.url,
              TURBO_TOKEN: options.token,
              TURBO_TEAM: options.team ?? "fixture",
              TURBO_TELEMETRY_DISABLED: "1",
              DO_NOT_TRACK: "1",
              NO_COLOR: "1",
              ...(options.signatureKey === undefined
                ? {}
                : { TURBO_REMOTE_CACHE_SIGNATURE_KEY: options.signatureKey }),
            },
          },
          (error, stdout, stderr) => {
            const output = `${stdout}\n${stderr}`;
            done({
              code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
              output,
              hit: /cache hit/.test(output),
              miss: /cache miss/.test(output),
            });
          },
        );
      }),
  );

/** Removes the build output, so only a cache hit (or a rebuild) brings it back. */
export const clean = (fx: Fixture) =>
  Effect.sync(() => rmSync(join(fx.dir, "packages/app/dist"), { recursive: true, force: true }));

export const built = (fx: Fixture) =>
  Effect.sync(() => (existsSync(fx.output) ? readFileSync(fx.output, "utf8") : undefined));
