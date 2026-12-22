import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  APP_MACHINE_DIR,
  HOME,
  isMac,
  isOwnLife,
  MACHINE_DIR,
} from "./platform";

// A machine-local decision only. No account IDs or credentials are read or copied.
// The marker lives outside the CLI home so signing out cannot switch back to another login.
const marker = (root: string) => join(root, "codex-linked");
const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
export const memoryCodexHome = join(MACHINE_DIR, "codex");

export function linkedCodexHome(
  root = MACHINE_DIR,
  eligible = isMac && isOwnLife()
): string | undefined {
  if (!eligible) return undefined;
  const file = entry(marker(root));
  if (!file) return undefined;
  if (!file.isFile() || file.size !== 0)
    throw new Error("Cannot verify Life's ChatGPT sign-in choice.");
  return join(root, "codex");
}

/** The ChatGPT login voice's model calls run on: the linked one, else its own, apart from the owner's everyday Codex. */
export const voiceCodexHome = () =>
  linkedCodexHome() ?? join(APP_MACHINE_DIR, "voice-quiet", "codex");

export function linkCodexHome(root: string) {
  writeFileSync(marker(root), "", { flag: "wx", mode: 0o600 });
}

// A person who used any of the three accounts before setup keeps them until an explicit link.
export function hasPriorCodexHome(root: string, personal = HOME) {
  return [
    join(personal, ".codex"),
    join(root, "voice-quiet", "codex"),
    join(root, "codex"),
  ].some(
    (home) =>
      entry(home)?.isSymbolicLink() === true ||
      entry(join(home, "auth.json")) !== undefined ||
      entry(join(home, "config.toml")) !== undefined
  );
}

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
