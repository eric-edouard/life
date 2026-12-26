import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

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
import { memoryPiHome, syncPiOpenRouterAuth } from "../../core/pi-login";
import { UNDER_AGENT } from "../../core/write-allowlists";
import { hostPlatform } from "../../host/platform/host-platform";
import { readOwnerName } from "../../models/prompt-parts";
import type { SendFacts } from "./tool-guard";
import { SEND_FACTS_ENV } from "./tool-guard";

// How the embedded T3 runs the send guard's hook (`send-guard-hook.ts`): as its `toolHooks`, before and after every tool
// call of every driver (`guardToolHooksOf`), in the environment T3 and its instances run in (`agentEnvOf`).

/** Bundled Bun runtime beside the compiled helper (`Helpers/bun` / `bun.exe`), falling back to `process.execPath` in dev checkouts or cross-builds. */
export const bundledBunPath = (execPath = process.execPath): string => {
  const beside = join(dirname(execPath), hostPlatform().bunExecutable);
  return existsSync(beside) ? beside : execPath;
};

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

/** Isolated `bunfig.toml` (`preload = []`) beside `script` so workspace configs can never preload code into the guard. */
const guardBunfigOf = (script: string) =>
  join(dirname(script), "send-guard-bunfig.toml");

/** What the guard reads beside a call (`SendFacts`): his name. */
const readSendFacts = (): SendFacts => ({ owner: readOwnerName() });

/** The guard as T3's tool hooks (T3's `settings.toolHooks`): bundled bun on the script with isolated flags, before and after each call. Throws if script or config is missing: no agent starts unguarded. */
export function guardToolHooksOf(
  script = SEND_GUARD,
  bunfig = script === undefined ? undefined : guardBunfigOf(script)
) {
  if (script === undefined) {
    throw new Error("Life's send guard is missing: no agent starts unguarded");
  }
  if (bunfig === undefined || !existsSync(bunfig)) {
    throw new Error(
      "Life's send guard config is missing: no agent starts unguarded"
    );
  }
  const argv = [
    bundledBunPath(),
    `--config=${bunfig}`,
    "--no-env-file",
    "--no-install",
    script,
  ];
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
 * shell's (`cliEnv`: his home and PATH), Life's own Codex home (made here: Codex refuses a missing one), Life's own
 * isolated Pi home (`PI_CODING_AGENT_DIR`), the guard's, the agents'
 * mark (`UNDER_AGENT`), `LIFE_BUN` (the bundled Bun runtime so packaged hosts without developer tools can run
 * `bun x` / `bun add -g`), and `BUN_BE_BUN` for dev/cross-build fallback when `LIFE_BUN` is the helper binary.
 * No secret of Life's.
 */
export const agentEnvOf = (): Record<string, string> => {
  mkdirSync(memoryCodexHome, { mode: 0o700, recursive: true });
  syncPiOpenRouterAuth();
  return {
    ...cliEnv(),
    // T3's own way to a Codex instance's home: every one that names none runs here, an added account sharing it. It
    // wins over one his shell exports (`cliEnv` passes none on).
    CODEX_HOME: memoryCodexHome,
    PI_CODING_AGENT_DIR: memoryPiHome,
    ...readGuardEnv(),
    ...UNDER_AGENT,
    BUN_BE_BUN: "1",
    LIFE_BUN: bundledBunPath(),
  };
};
