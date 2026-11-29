import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clock } from "../core/clock";
import type { Engine, RuntimeName } from "../core/names";
import { OWNER_DATA_DIR } from "../core/paths";
import { systemZone } from "../core/platform";
import { git } from "../core/proc";
import type { Settings } from "../core/settings";
import { LOCK_NAME } from "../memory/memory-lock";
import { integrity, loadTruth } from "../memory/read-truth";
import { noteZones, readZoneHere } from "../memory/zones";
import { newMemoryMigrations } from "./migrate";

// A new install's data: the smallest truth that validates (only the owner), his zone from now on, and the data repo
// the nightly commits to. Everything else is learned from his sources; goals, people and projects come when he says.

export interface Owner {
  email: string[];
  name: string;
  phone: string[];
}

/** What `bun life init --engine` offers: memory on Claude, memory on OpenRouter, or memory on OpenRouter and the desk on Claude. */
export const ENGINE_CHOICES = ["claude", "openrouter", "both"] as const;
export type EngineChoice = (typeof ENGINE_CHOICES)[number];

/**
 * The settings a new install starts with, by that choice (spec: `docs/plans/2026-11-28-packaging/spec.md`): OpenRouter
 * alone needs no Claude sign-in, and with `both` the desk runs on Claude while memory runs on OpenRouter.
 */
export function engineSettingsOf(
  choice: EngineChoice,
  desk: Settings["desk"] = { runtimes: {} }
) {
  const engine: Engine = choice === "claude" ? "claude" : "openrouter";
  const defaultRuntime: RuntimeName = choice === "openrouter" ? "pi" : "claude";
  return { desk: { ...desk, defaultRuntime }, engine };
}

/** One row of a truth/ list: a JSON flow mapping, which is YAML. */
export const listRow = (x: unknown) => `  - ${JSON.stringify(x)}`;

const yaml = (key: string, list: unknown[]) =>
  `schemaVersion: 1\n${key}: ${list.length ? `\n${list.map(listRow).join("\n")}` : "[]"}\n`;

/** Whether `dir` has nothing in it (or isn't there): the one folder Life writes a new whole into. */
export const isEmpty = (dir: string) =>
  !existsSync(dir) || readdirSync(dir).length === 0;

/** Whether `data` holds an owner's truth: Life is set up there. */
export const started = (data = OWNER_DATA_DIR) =>
  existsSync(join(data, "truth", "people.yaml"));

/** Creates `data` for a new owner; refuses a folder that is not empty. */
export async function init(owner: Owner, data = OWNER_DATA_DIR, now = clock()) {
  const truth = join(data, "truth");
  if (!isEmpty(data)) {
    throw new Error(`${data} is not empty: nothing was changed`);
  }
  // A new memory has nothing to migrate, and no other `life` process may see `memory/` without that written: a poll
  // would take memory's lock beside this start (`.nightly.lock`, which the commit below must not sweep up either).
  mkdirSync(join(data, "memory"), { recursive: true });
  writeFileSync(
    join(data, "memory", "migrations.jsonl"),
    newMemoryMigrations()
  );
  await mkdir(join(truth, "projects"), { recursive: true });
  const me = {
    handles: { email: owner.email, phone: owner.phone },
    id: "me",
    name: owner.name,
  };
  await Promise.all([
    writeFile(join(truth, "people.yaml"), yaml("people", [me])),
    writeFile(join(truth, "chats.yaml"), yaml("chats", [])),
    writeFile(join(truth, "areas.yaml"), yaml("areas", [])),
    writeFile(join(truth, "projects", ".gitkeep"), ""),
    // What only runs is not his life: memory's lock, which another process may take while this start commits.
    writeFile(join(data, ".gitignore"), `${LOCK_NAME}\n`),
    writeFile(join(truth, "me.md"), `# Me\n\n${owner.name}.\n`),
    // Where he is (the phone's zone, else the Mac's). Unlike a tick, a first line must name one, even with the voice server
    // unreadable: there is no earlier zone to stand.
    readZoneHere().then((tz) =>
      noteZones(
        [{ from: now.toISOString(), tz: tz ?? systemZone() ?? "UTC" }],
        join(data, "memory", "zones.jsonl")
      )
    ),
  ]);
  const issues = integrity(await loadTruth(data));
  if (issues.length > 0) {
    throw new Error(`the new truth does not validate: ${issues.join("; ")}`);
  }
  git(data, ["init", "-q"]);
  // The nightly commits as Life: a new Mac may have no identity for commits at all.
  git(data, ["config", "user.name", "Life"]);
  git(data, ["config", "user.email", "life@localhost"]);
  git(data, ["add", "-A"]);
  git(data, ["commit", "-q", "-m", "Life: start"]);
}
