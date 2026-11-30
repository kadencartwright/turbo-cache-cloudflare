/**
 * The same cache for `pnpm dev`: state is kept on disk in `.alchemy/` instead
 * of in Cloudflare, so local development needs no Cloudflare account.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as TurboCache from "./src/index.ts";

export default Alchemy.Stack(
  "TurboCache",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  TurboCache.outputs,
);
