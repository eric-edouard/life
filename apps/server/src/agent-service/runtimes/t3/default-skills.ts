import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../../core/files";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { LIFE_CODE_DIR } from "../../../core/paths";
import { HOME, isOwnLife, MACHINE_DIR, WINDOWS } from "../../../core/platform";

// One-time seeding of Life's default bundled `web-automation` skill into the shared native skill directory
// (`~/.agents/skills/web-automation`) with a link in `~/.claude/skills/web-automation` so every T3 provider
// (including provider switches and quota fallbacks) shares one single source of truth. Tracked once in `MACHINE_DIR`
// so checkouts and restarts never overwrite or resurrect an edited or deleted skill. Never blocks T3 startup.

const SKILL_NAME = "web-automation";
const SKILL_FILES = ["SKILL.md", "LICENSE"] as const;

const SeedState = z.object({
  seeded: z.array(z.string()).default([]),
});

export interface SeedDefaultSkillsOptions {
  bundledDir?: string;
  home?: string;
  isOwn?: boolean;
  linkDir?: (target: string, path: string, type: "dir" | "junction") => void;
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

/**
 * Seeds Life's default `web-automation` skill once on the owner's own Life (`isOwnLife`). Writes no provider-specific
 * config and never touches the skill again once recorded in `MACHINE_DIR/default-skills.json`. Never throws.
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
    if (seeded.includes(SKILL_NAME)) {
      return { changed: false, skipped: "already-seeded" };
    }

    const agentsDir = join(home, ".agents", "skills", SKILL_NAME);
    const claudeDir = join(home, ".claude", "skills", SKILL_NAME);
    const hasAgents = entryExists(agentsDir);
    const hasClaude = entryExists(claudeDir);

    if (hasAgents && !hasClaude) {
      tryLink(agentsDir, claudeDir, windows, linkDir);
    } else if (hasClaude && !hasAgents) {
      tryLink(claudeDir, agentsDir, windows, linkDir);
    } else if (!(hasAgents || hasClaude)) {
      if (!existsSync(join(bundledDir, "SKILL.md"))) {
        return { changed: false, skipped: "missing-bundle" };
      }
      mkdirSync(agentsDir, { recursive: true });
      for (const file of SKILL_FILES) {
        const src = join(bundledDir, file);
        if (existsSync(src)) {
          copyFileSync(src, join(agentsDir, file));
        }
      }
      tryLink(agentsDir, claudeDir, windows, linkDir);
    }

    writeJson(stateFile, { seeded: [...seeded, SKILL_NAME] });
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
