import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACTS_ENV,
  ROOT_SESSIONS_ENV,
  TURN_RECIPIENTS_ENV,
} from "../../core/agent-acts";
import { cliEnv } from "../../core/cli-env";
import { memoryCodexHome } from "../../core/codex-login";
import {
  AGENT_ACTS,
  LIFE_CODE_DIR,
  ROOT_SESSIONS,
  TURN_RECIPIENTS,
} from "../../core/paths";
import { UNDER_AGENT } from "../../core/write-allowlists";
import { mailedTo } from "../../host/outputs/report";
import { ownMailAddressesNow } from "../../memory/units/sources";
import { readOwnerName } from "../../models/prompt-parts";
import type { SendFacts } from "./send-guard";
import { SEND_FACTS_ENV } from "./send-guard";

// How the embedded T3 runs the send guard's hook (`send-guard-hook.ts`): as its `toolHooks`, before and after every tool
// call of every driver (`guardToolHooksOf`), in the environment T3 and its instances run in (`agentEnvOf`).

/** The guard's script: bundled under the app's resources (`scripts/packaging/helper.ts`), the source in a checkout. */
const SEND_GUARD = ["js", "ts"]
  .map((e) =>
    join(
      LIFE_CODE_DIR,
      "apps",
      "server",
      "src",
      "agent-service",
      "runtimes",
      `send-guard-hook.${e}`
    )
  )
  .find(existsSync);

/** What the guard reads beside a call (`SendFacts`): his own addresses, as Mail and his Google accounts know them, Life's mail to him, and his name. */
const readSendFacts = (): SendFacts => {
  const to = mailedTo();
  return {
    ownAddresses: [...ownMailAddressesNow(), ...(to ? [to] : [])],
    owner: readOwnerName(),
  };
};

/** The guard as T3's tool hooks (T3's `settings.toolHooks`): this bun on the script, before and after each call. Throws with no script: no agent starts unguarded. */
export function guardToolHooksOf(script = SEND_GUARD) {
  if (script === undefined) {
    throw new Error("Life's send guard is missing: no agent starts unguarded");
  }
  const argv = [process.execPath, script];
  return [
    { argv, event: "preToolUse" },
    { argv, event: "postToolUse" },
  ];
}

/** The environment the guard's hook reads, the facts as now. */
export const readGuardEnv = (): Record<string, string> => ({
  [AGENT_ACTS_ENV]: AGENT_ACTS,
  [ROOT_SESSIONS_ENV]: ROOT_SESSIONS,
  [SEND_FACTS_ENV]: JSON.stringify(readSendFacts()),
  [TURN_RECIPIENTS_ENV]: TURN_RECIPIENTS,
});

/**
 * What the embedded T3 server runs with beyond its own launch (`t3LaunchOf`), so its instances and hooks inherit it: his
 * shell's (`cliEnv`: his home and PATH), Life's own Codex home (made here: Codex refuses a missing one), the guard's, the agents'
 * mark (`UNDER_AGENT`), `LIFE_BUN` (this executable, which runs as Bun under `BUN_BE_BUN=1` so packaged hosts without
 * developer tools can run `bun x` / `bun add -g`), and `BUN_BE_BUN` so a packaged Life's bun runs the guard's script.
 * No secret of Life's.
 */
export const agentEnvOf = (): Record<string, string> => {
  mkdirSync(memoryCodexHome, { mode: 0o700, recursive: true });
  return {
    ...cliEnv(),
    // T3's own way to a Codex instance's home: every one that names none runs here, an added account sharing it. It
    // wins over one his shell exports (`cliEnv` passes none on).
    CODEX_HOME: memoryCodexHome,
    ...readGuardEnv(),
    ...UNDER_AGENT,
    BUN_BE_BUN: "1",
    LIFE_BUN: process.execPath,
  };
};
