import { existsSync } from "node:fs";

import { z } from "zod";

import { isOn } from "../../core/outputs";
import { execOk } from "../../core/proc";
import { notDone } from "../../core/refused";
import { isConnectorOn, setSettings, settings } from "../../core/settings";
import { OWN_PORT, PUBLIC_PORT } from "../connector/connector-http";
import { recordOwnerChange } from "../settings/owner-changes";
import { writeConnectorOriginPolicy } from "../status/update-checks-policy";
import { originToWriteOf } from "./web-address-rules";

// How the connector is reached with no domain of his own: Tailscale. `serve` puts Life's server on his tailnet, for
// his phone and his own computers; `funnel` puts it on the internet, for the agents that call from their makers'
// clouds (ChatGPT, Claude.ai), and Life's own sign-in (`oauth.ts`) guards it there. Either way the address is his
// Mac's tailnet name, and it becomes the connector's origin.

/** The Mac app's own command line, or one on the PATH. */
const BIN = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const tailscale = (args: string[]) =>
  execOk([existsSync(BIN) ? BIN : "tailscale", ...args], { timeout: 30_000 });

const TRAILING_DOT = /\.$/;
/** Life's public port (`server.ts`), the one a tunnel may reach. */
const SERVER = `http://127.0.0.1:${PUBLIC_PORT}`;

const Status = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string() }),
});

/** This Mac's name on its tailnet, from Tailscale itself; an error says what to fix first. */
export async function tailnetName(run = tailscale) {
  const s = Status.parse(
    JSON.parse(
      await run(["status", "--json"]).catch((e: unknown) => {
        throw new Error(
          `Tailscale is not running: ${e instanceof Error ? e.message : String(e)}`
        );
      })
    )
  );
  if (s.BackendState !== "Running") {
    throw new Error(`Tailscale is ${s.BackendState}: sign in first`);
  }
  return s.Self.DNSName.replace(TRAILING_DOT, "");
}

/**
 * Serves Life on this Mac's tailnet name (port 443): on his tailnet only, or `public` through Funnel for ChatGPT and
 * Claude.ai. Its origin becomes the connector's.
 */
export async function connect(publicToo: boolean, run = tailscale) {
  if (PUBLIC_PORT !== OWN_PORT) {
    throw new Error(
      `a second Life (LIFE_PORT ${PUBLIC_PORT}) never takes this Mac's tailnet name`
    );
  }
  if (!isOn("connector")) {
    throw notDone("connector is off; turn it on before connecting.");
  }
  const name = await tailnetName(run);
  if (!originToWriteOf(settings().connector, `https://${name}`)) {
    throw notDone(
      "connector already has an origin; keep its existing address."
    );
  }
  await run([publicToo ? "funnel" : "serve", "--bg", "--https=443", SERVER]);
  const origin = `https://${name}`;
  let wrote = false;
  let effectiveOrigin = origin;
  setSettings((current) => {
    if (!isConnectorOn(current)) {
      throw notDone("connector is off.");
    }
    if (originToWriteOf(current.connector, origin)) {
      wrote = true;
      return { connector: { ...current.connector, origin } };
    }
    effectiveOrigin = current.connector?.origin ?? origin;
    return {};
  });
  if (wrote) {
    writeConnectorOriginPolicy({ off: false, origin });
    recordOwnerChange({
      act: "setting",
      allowedBy: `connect${publicToo ? " --public" : ""}`,
      from: "terminal",
      ref: "connector.origin",
      what: `connector.origin set to ${origin}`,
    });
  }
  return effectiveOrigin;
}
