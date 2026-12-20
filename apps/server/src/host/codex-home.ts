import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { codexHomeUnder, codexLinkedMarker } from "../core/codex-login";

// A machine-local decision only. No account IDs or credentials are read or copied.
// The marker lives outside the CLI home so signing out cannot switch back to another login.
const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });

export function linkedCodexHome(
  root: string,
  eligible: boolean
): string | undefined {
  if (!eligible) return undefined;
  const file = entry(codexLinkedMarker(root));
  if (!file) return undefined;
  if (!file.isFile() || file.size !== 0)
    throw new Error("Cannot verify Life's ChatGPT sign-in choice.");
  return codexHomeUnder(root);
}

export function linkCodexHome(root: string) {
  writeFileSync(codexLinkedMarker(root), "", { flag: "wx", mode: 0o600 });
}

// A person who used any of the three accounts before setup keeps them until an explicit link.
export function hasPriorCodexHome(root: string, personal: string) {
  return [
    join(personal, ".codex"),
    join(root, "voice-quiet", "codex"),
    codexHomeUnder(root),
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
