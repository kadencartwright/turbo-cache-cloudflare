/**
 * The cache as a stack of its own: `alchemy deploy` puts it in your Cloudflare
 * account and prints the URL and both tokens.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as TurboCache from "./src/index.ts";

export default Alchemy.Stack(
  "TurboCache",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  TurboCache.outputs,
);
