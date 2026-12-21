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

import { readJson, writeJson } from "../../../core/files";
import { sha256Hex } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { LIFE_CODE_DIR } from "../../../core/paths";
import { HOME, isOwnLife, MACHINE_DIR, WINDOWS } from "../../../core/platform";

// One-time seeding and untouched fast-forward of Life's default bundled `web-automation` skill into the shared native
// skill directory (`~/.agents/skills/web-automation`) with a link in `~/.claude/skills/web-automation` so every T3
// provider (including provider switches and quota fallbacks) shares one single source of truth. Tracked in
// `MACHINE_DIR/default-skills.json` with per-file SHA-256 digests so untouched bundled files upgrade cleanly while
// checkouts and restarts never overwrite user edits (to either `SKILL.md` or `LICENSE`), ambiguous user-owned copies,
// or resurrect deleted skills. Never blocks T3 startup.

const SKILL_NAME = "web-automation";
const SKILL_FILES = ["SKILL.md", "LICENSE"] as const;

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

export interface SeedDefaultSkillsOptions {
  bundledDir?: string;
  home?: string;
  isOwn?: boolean;
  linkDir?: (target: string, path: string, type: "dir" | "junction") => void;
  shippedHashes?: Partial<Record<string, readonly string[]>>;
  stateFile?: string;
  windows?: boolean;
}

export interface SeedDefaultSkillsResult {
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
      skill: SKILL_NAME,
      source,
      what: "default_skill.link_failed",
      ...errorOf(error),
    });
  }
}

/** Fast-forwards only untouched bundled files inside Life's seeded skill directory; never touches edits or deletions. */
function fastForwardUntouched(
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
  for (const file of SKILL_FILES) {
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
 * Seeds Life's default `web-automation` skill once on the owner's own Life (`isOwnLife`) and safely fast-forwards
 * untouched bundled files when Life updates. Writes no provider-specific config and never overwrites user edits or
 * resurrects deleted skills. Never throws.
 */
export function seedDefaultSkills(
  options: SeedDefaultSkillsOptions = {}
): SeedDefaultSkillsResult {
  if (!(options.isOwn ?? isOwnLife())) {
    return { changed: false, skipped: "not-own-life" };
  }
  const windows = options.windows ?? WINDOWS;
  const home = options.home ?? HOME;
  const stateFile =
    options.stateFile ?? join(MACHINE_DIR, "default-skills.json");
  const bundledDir =
    options.bundledDir ??
    join(LIFE_CODE_DIR, "assets", "default-skills", SKILL_NAME);
  const linkDir =
    options.linkDir ??
    ((target: string, dest: string, type: "dir" | "junction") => {
      symlinkSync(target, dest, type);
    });

  try {
    const parsed = SeedState.safeParse(readJson(stateFile));
    const seeded = parsed.success ? parsed.data.seeded : [];
    const hashes = parsed.success ? parsed.data.hashes : {};
    const agentsDir = join(home, ".agents", "skills", SKILL_NAME);
    const claudeDir = join(home, ".claude", "skills", SKILL_NAME);

    if (seeded.includes(SKILL_NAME)) {
      const { changed, nextHashes } = fastForwardUntouched(
        agentsDir,
        bundledDir,
        hashes[SKILL_NAME],
        options.shippedHashes ?? SHIPPED_HASHES[SKILL_NAME]
      );
      if (changed) {
        writeJson(stateFile, {
          hashes: { ...hashes, [SKILL_NAME]: nextHashes },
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
      tryLink(agentsDir, claudeDir, windows, linkDir);
    } else if (hasClaude && !hasAgents) {
      tryLink(claudeDir, agentsDir, windows, linkDir);
    } else if (!(hasAgents || hasClaude)) {
      if (!existsSync(join(bundledDir, "SKILL.md"))) {
        return { changed: false, skipped: "missing-bundle" };
      }
      mkdirSync(agentsDir, { recursive: true });
      const fileHashes: Record<string, string> = {};
      for (const file of SKILL_FILES) {
        const src = join(bundledDir, file);
        if (existsSync(src)) {
          copyFileSync(src, join(agentsDir, file));
          fileHashes[file] = sha256File(src);
        }
      }
      nextHashes[SKILL_NAME] = fileHashes;
      tryLink(agentsDir, claudeDir, windows, linkDir);
    }

    writeJson(stateFile, {
      hashes: nextHashes,
      seeded: [...seeded, SKILL_NAME],
    });
    return { changed: true };
  } catch (error) {
    const info = errorOf(error);
    log("agent-service.runtime", {
      skill: SKILL_NAME,
      what: "default_skill.seed_failed",
      ...info,
    });
    return { changed: false, error: info.error };
  }
}
