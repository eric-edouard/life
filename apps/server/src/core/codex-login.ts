import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const marker = (root: string) => join(root, "codex-linked");
const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });

export const codexHomeUnder = (root: string) => join(root, "codex");

export function linkedCodexHome(
  root: string,
  eligible: boolean
): string | undefined {
  if (!eligible) return undefined;
  const file = entry(marker(root));
  if (!file) return undefined;
  if (!file.isFile() || file.size !== 0)
    throw new Error("Cannot verify Life's ChatGPT sign-in choice.");
  return join(root, "codex");
}

export function linkCodexHome(root: string) {
  writeFileSync(marker(root), "", { flag: "wx", mode: 0o600 });
}

export function hasPriorCodexHome(root: string, personal: string) {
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
