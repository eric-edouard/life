import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../../core/files";
import { sha256Hex } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { LIFE_CODE_DIR } from "../../../core/paths";
import { HOME, isOwnLife, MACHINE_DIR, WINDOWS } from "../../../core/platform";

// One-time seeding and untouched fast-forward of Life's default bundled skills (`DEFAULT_SKILLS`) into the shared native
// skill directory (`~/.agents/skills/<name>`) with a link in `~/.claude/skills/<name>` so every T3
// provider (including provider switches and quota fallbacks) shares one single source of truth. Tracked in
// `MACHINE_DIR/default-skills.json` with per-file SHA-256 digests so untouched bundled files upgrade cleanly while
// checkouts and restarts never overwrite user edits (to `SKILL.md` or its license), ambiguous user-owned copies,
// or resurrect deleted skills. Never blocks T3 startup.

/** Each bundled skill (`assets/default-skills/<name>`) and its files. `frontend-design` is Anthropic's, unchanged. */
const DEFAULT_SKILLS = {
  "frontend-design": ["SKILL.md", "LICENSE.txt"],
  "web-automation": ["SKILL.md", "LICENSE"],
} as const;
export type DefaultSkill = keyof typeof DEFAULT_SKILLS;

/** Exact SHA-256 digests of previously shipped untouched files (pre-hash installs from PR #4369). */
const SHIPPED_HASHES: Record<
  string,
  Partial<Record<string, readonly string[]>>
> = {
  "web-automation": {
    LICENSE: [
      "db5cfe32978232c5fb08ddc4b6687490c9071a4a2d234169892d626c768a3909",
    ],
    "SKILL.md": [
      "3d4dc3edd772515c19bfe580bebd5dac5e46eab0d555ae64f2689cbcedafc288",
    ],
  },
};

const SeedState = z.object({
  hashes: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  seeded: z.array(z.string()).default([]),
});

export interface SeedDefaultSkillOptions {
  bundledDir?: string;
  home?: string;
  isOwn?: boolean;
  linkDir?: (target: string, path: string, type: "dir" | "junction") => void;
  shippedHashes?: Partial<Record<string, readonly string[]>>;
  stateFile?: string;
  windows?: boolean;
}

export interface SeedDefaultSkillResult {
  changed: boolean;
  error?: string;
  skipped?: "already-seeded" | "missing-bundle" | "not-own-life";
}

const entryExists = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

const sha256File = (p: string): string => sha256Hex(readFileSync(p));

const isUntouchedShipped = (
  file: string,
  currentHash: string,
  recordedHash: string | undefined,
  shipped: Partial<Record<string, readonly string[]>> | undefined
): boolean => {
  if (recordedHash !== undefined) {
    return currentHash === recordedHash;
  }
  return shipped?.[file]?.includes(currentHash) === true;
};

function tryLink(
  name: DefaultSkill,
  source: string,
  dest: string,
  windows: boolean,
  linkDir: (target: string, path: string, type: "dir" | "junction") => void
): void {
  try {
    mkdirSync(dirname(dest), { recursive: true });
    linkDir(source, dest, windows ? "junction" : "dir");
  } catch (error) {
    log("agent-service.runtime", {
      dest,
      skill: name,
      source,
      what: "default_skill.link_failed",
      ...errorOf(error),
    });
  }
}

/** Fast-forwards only untouched bundled files inside Life's seeded skill directory; never touches edits or deletions. */
function fastForwardUntouched(
  name: DefaultSkill,
  agentsDir: string,
  bundledDir: string,
  recorded: Record<string, string> | undefined,
  shipped: Partial<Record<string, readonly string[]>> | undefined
): { changed: boolean; nextHashes: Record<string, string> } {
  const nextHashes: Record<string, string> = { ...recorded };
  const skillMdPath = join(agentsDir, "SKILL.md");
  if (
    !entryExists(agentsDir) ||
    lstatSync(agentsDir).isSymbolicLink() ||
    !existsSync(skillMdPath) ||
    !existsSync(join(bundledDir, "SKILL.md"))
  ) {
    return { changed: false, nextHashes };
  }
  let changed = false;
  for (const file of DEFAULT_SKILLS[name]) {
    const src = join(bundledDir, file);
    const dst = join(agentsDir, file);
    if (!(existsSync(src) && existsSync(dst))) {
      continue;
    }
    const currentHash = sha256File(dst);
    const bundledHash = sha256File(src);
    if (!isUntouchedShipped(file, currentHash, recorded?.[file], shipped)) {
      continue;
    }
    if (currentHash !== bundledHash) {
      copyFileSync(src, dst);
      changed = true;
    }
    if (nextHashes[file] !== bundledHash) {
      nextHashes[file] = bundledHash;
      changed = true;
    }
  }
  return { changed, nextHashes };
}

/**
 * Seeds Life's default skill `name` once on the owner's own Life (`isOwnLife`) and safely fast-forwards
 * untouched bundled files when Life updates. Writes no provider-specific config and never overwrites user edits or
 * resurrects deleted skills. Never throws.
 */
export function seedDefaultSkill(
  name: DefaultSkill,
  options: SeedDefaultSkillOptions = {}
): SeedDefaultSkillResult {
  if (!(options.isOwn ?? isOwnLife())) {
    return { changed: false, skipped: "not-own-life" };
  }
  const windows = options.windows ?? WINDOWS;
  const home = options.home ?? HOME;
  const stateFile =
    options.stateFile ?? join(MACHINE_DIR, "default-skills.json");
  const bundledDir =
    options.bundledDir ?? join(LIFE_CODE_DIR, "assets", "default-skills", name);
  const linkDir =
    options.linkDir ??
    ((target: string, dest: string, type: "dir" | "junction") => {
      symlinkSync(target, dest, type);
    });

  try {
    // A file that is there but can't be read throws: taken as empty, it would bring deleted skills back.
    const { hashes, seeded } = existsSync(stateFile)
      ? SeedState.parse(JSON.parse(readFileSync(stateFile, "utf8")))
      : { hashes: {}, seeded: [] };
    const agentsDir = join(home, ".agents", "skills", name);
    const claudeDir = join(home, ".claude", "skills", name);

    if (seeded.includes(name)) {
      const { changed, nextHashes } = fastForwardUntouched(
        name,
        agentsDir,
        bundledDir,
        hashes[name],
        options.shippedHashes ?? SHIPPED_HASHES[name]
      );
      if (changed) {
        writeJson(stateFile, {
          hashes: { ...hashes, [name]: nextHashes },
          seeded,
        });
        return { changed: true };
      }
      return { changed: false, skipped: "already-seeded" };
    }

    const hasAgents = entryExists(agentsDir);
    const hasClaude = entryExists(claudeDir);
    const nextHashes: Record<string, Record<string, string>> = { ...hashes };

    if (hasAgents && !hasClaude) {
      tryLink(name, agentsDir, claudeDir, windows, linkDir);
    } else if (hasClaude && !hasAgents) {
      tryLink(name, claudeDir, agentsDir, windows, linkDir);
    } else if (!(hasAgents || hasClaude)) {
      if (!existsSync(join(bundledDir, "SKILL.md"))) {
        return { changed: false, skipped: "missing-bundle" };
      }
      mkdirSync(agentsDir, { recursive: true });
      const fileHashes: Record<string, string> = {};
      for (const file of DEFAULT_SKILLS[name]) {
        const src = join(bundledDir, file);
        if (existsSync(src)) {
          copyFileSync(src, join(agentsDir, file));
          fileHashes[file] = sha256File(src);
        }
      }
      nextHashes[name] = fileHashes;
      tryLink(name, agentsDir, claudeDir, windows, linkDir);
    }

    writeJson(stateFile, {
      hashes: nextHashes,
      seeded: [...seeded, name],
    });
    return { changed: true };
  } catch (error) {
    const info = errorOf(error);
    log("agent-service.runtime", {
      skill: name,
      what: "default_skill.seed_failed",
      ...info,
    });
    return { changed: false, error: info.error };
  }
}

/** Seeds every default skill, each on its own: one that fails holds back no other. */
export function seedDefaultSkills(): void {
  seedDefaultSkill("web-automation");
  seedDefaultSkill("frontend-design");
}
