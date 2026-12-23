import { lstatSync } from "node:fs";
import { join } from "node:path";

import { MACHINE_DIR } from "./platform";

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
/**
 * Life's own Codex home: the one ChatGPT sign-in of its memory, its voice summaries and every Codex agent
 * (`CODEX_HOME` on the embedded T3 server), apart from the person's everyday Codex and everything in it.
 */
export const memoryCodexHome = join(MACHINE_DIR, "codex");

// The CLI loads home instructions even with --ignore-user-config. Recheck the real home on
// every launch, separately from the cached binary probe. lstat also catches dangling links.
export function checkCodexHome(home: string) {
  const auth = entry(join(home, "auth.json"));
  if (
    entry(home)?.isDirectory() !== true ||
    ["AGENTS.md", "AGENTS.override.md"].some((name) =>
      entry(join(home, name))
    ) ||
    (auth && !auth.isFile())
  ) {
    throw new Error("Life needs an isolated ChatGPT sign-in folder.");
  }
}
