import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { clock } from "../../core/clock";
import type { EngineChoice } from "../../core/engine";
import { dataGitOut } from "../../core/git";
import { OWNER_DATA_DIR } from "../../core/paths";
import { systemZone } from "../../core/platform";
import type { Settings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { integrity, loadTruth } from "../../memory/identity/read-truth";
import { noteZones } from "../../memory/time/note-zones";
import { readZoneHere } from "../../memory/time/zone-store";
import { SOURCES } from "../../memory/units/sources";
import { providerOf } from "../../models/llm";
import type { SettingChange } from "../../wire/settings/setting-definitions";
import { listRow } from "../acts/change-directory-entry";

// A new install's data: the smallest truth that validates (only the owner), his zone from now on, and the data repo
// the nightly commits to. Everything else is learned from his sources; goals, people and projects come when he says.

export interface Owner {
  email: string[];
  name: string;
  phone: string[];
}

/** Sources that need nothing from the owner and are on from day one (`Descriptor.defaultOn`). */
export const DEFAULT_SOURCES: readonly SourceName[] = SOURCES.filter(
  (s) => s.defaultOn
).map((s) => s.name);

const E164_PHONE = /^\+\d{6,15}$/;
const PHONE_PUNCTUATION = /[\s().-]+/g;

/** Normalizes a phone string into E.164 (`+<6–15 digits>`); returns undefined if it cannot validate. */
export function normalizePhone(raw: string): string | undefined {
  const cleaned = raw.trim().replaceAll(PHONE_PUNCTUATION, "");
  return E164_PHONE.test(cleaned) ? cleaned : undefined;
}

/**
 * The settings an engine pick changes (`init --engine`, `ai <choice>`), through the gate: initialize a never-configured agent service (what
 * its agents run on follows the explicit setup choice at the settings gate unless already configured); `both` runs memory on OpenRouter;
 * OpenRouter and both seed a default monthly spend cap when none is set yet.
 */
export function engineChangesOf(
  choice: EngineChoice,
  before: Pick<Settings, "agentService" | "budget"> = {}
): SettingChange[] {
  const engine = choice === "both" ? "openrouter" : choice;
  const defaultBudget = providerOf(engine).defaultMonthlyBudgetUsd;
  return [
    ...(before.agentService === undefined
      ? [{ key: "agentService", value: true }]
      : []),
    { key: "engine", value: engine },
    ...(defaultBudget !== undefined && before.budget === undefined
      ? [{ key: "budget.monthlyUsd", value: defaultBudget }]
      : []),
  ];
}

/**
 * What `life init` changes once: the engine's, Draft my replies where no agent choice was ever made, the zero-setup sources, the memory language, an explicit always-on
 * choice when given, and on a capable Mac (`capableLocalVoice`) local-only voice (`voice.transcriber = "local"` and
 * `"voice"` in `sources`, never writing inferred languages to `truth/people.yaml`).
 */
export function initialChangesOf(
  choice: EngineChoice | "later",
  before: Pick<Settings, "agentService" | "budget" | "sources" | "voice">,
  language?: string,
  neverSleep?: boolean,
  opts?: {
    agentAccess?: "ask" | "full";
    capableLocalVoice?: boolean;
    draftReplies?: boolean;
  }
): SettingChange[] {
  const capableLocalVoice = opts?.capableLocalVoice === true;
  const seededSources: readonly SourceName[] = capableLocalVoice
    ? [...DEFAULT_SOURCES, "voice"]
    : DEFAULT_SOURCES;
  const sources = [
    ...before.sources,
    ...seededSources.filter((s) => !before.sources.includes(s)),
  ];
  return [
    ...(choice === "later" ? [] : engineChangesOf(choice, before)),
    // Set drafting and access with the agent choice so a first-run opt-out never briefly enables broader access.
    ...(choice !== "later" && before.agentService === undefined
      ? [{ key: "messaging.agentReplies", value: opts?.draftReplies ?? true }]
      : []),
    ...(choice !== "later" &&
    before.agentService === undefined &&
    opts?.agentAccess !== undefined
      ? [{ key: "agentAccess", value: opts.agentAccess }]
      : []),
    ...(language !== undefined && language !== ""
      ? [{ key: "memoryLanguage", value: language }]
      : []),
    ...(neverSleep === undefined
      ? []
      : [{ key: "host.neverSleep", value: neverSleep }]),
    ...(capableLocalVoice && before.voice?.transcriber === undefined
      ? [{ key: "voice.transcriber", value: "local" }]
      : []),
    { key: "sources", value: sources },
  ];
}

const yaml = (key: string, list: unknown[]) =>
  `schemaVersion: 1\n${key}: ${list.length ? `\n${list.map(listRow).join("\n")}` : "[]"}\n`;

/** Whether `dir` has nothing in it (or isn't there): the one folder Life writes a new whole into. */
export const isEmpty = (dir: string) =>
  !existsSync(dir) || readdirSync(dir).length === 0;

/** Whether `data` holds an owner's truth: Life is set up there. */
export const isSetUp = (data = OWNER_DATA_DIR) =>
  existsSync(join(data, "truth", "people.yaml"));

/** Where `data` really is: a link's target, so a new install fills that and never replaces the link itself. */
function realDirOf(data: string) {
  try {
    return realpathSync(data);
  } catch {
    try {
      // Not there yet: a link's own target, when it is one.
      return resolve(dirname(data), readlinkSync(data));
    } catch {
      return data;
    }
  }
}

/** Whether no process has this id. One we may not signal is there all the same. */
const isGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
};

/** What `init` puts in its folder: one holding anything else is not its leftover. */
const STAGE_ENTRIES = new Set([".git", "memory", "truth"]);

/** Removes the half-made folders of `init`s that were killed. One whose process still runs stays, and one that can't be
 * removed waits for the next `init`: it never holds this one up, and why is returned. */
function removeLeftovers(dir: string): string | undefined {
  if (!existsSync(dirname(dir))) {
    return undefined;
  }
  const prefix = `${basename(dir)}.new-`;
  try {
    for (const name of readdirSync(dirname(dir))) {
      const pid = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      const path = join(dirname(dir), name);
      if (
        /^[1-9]\d{0,9}$/.test(pid) &&
        isGone(Number(pid)) &&
        lstatSync(path).isDirectory() &&
        readdirSync(path).every((entry) => STAGE_ENTRIES.has(entry))
      ) {
        rmSync(path, { force: true, recursive: true });
      }
    }
    return undefined;
  } catch (error) {
    return `a half-made folder stays: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Creates `data` for a new owner; refuses a folder that is not empty. Built whole in a folder beside it, then moved in at
 * the end: `started()` turns true only once the truth and the first commit are both there, so no other `life` process
 * ever sees a half-made data folder. Returns why a killed `init`'s folder stays, when one does.
 */
export async function init(
  owner: Owner,
  data = OWNER_DATA_DIR,
  now = clock(),
  beforePublish?: () => void
): Promise<string | undefined> {
  const dir = realDirOf(data);
  if (!isEmpty(dir)) {
    throw new Error(`${data} is not empty: nothing was changed`);
  }
  const leftover = removeLeftovers(dir);
  const stage = `${dir}.new-${process.pid}`;
  rmSync(stage, { force: true, recursive: true });
  try {
    const truth = join(stage, "truth");
    mkdirSync(join(stage, "memory"), { recursive: true });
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
      writeFile(join(truth, "me.md"), `# Me\n\n${owner.name}.\n`),
      // Where he is (the phone's zone, else the Mac's). Unlike a tick, a first line must name one, even with the voice server
      // unreadable: there is no earlier zone to stand.
      readZoneHere().then((tz) =>
        noteZones(
          [{ from: now.toISOString(), tz: tz ?? systemZone() ?? "UTC" }],
          join(stage, "memory", "zones.jsonl")
        )
      ),
    ]);
    const issues = integrity(await loadTruth(stage));
    if (issues.length > 0) {
      throw new Error(`the new truth does not validate: ${issues.join("; ")}`);
    }
    dataGitOut(stage, ["init", "-q"]);
    // The nightly commits as Life: a new Mac may have no identity for commits at all.
    dataGitOut(stage, ["config", "user.name", "Life"]);
    dataGitOut(stage, ["config", "user.email", "life@localhost"]);
    // Only Life's private history. Its unattended saves must never ask for a personal signing key.
    dataGitOut(stage, ["config", "--local", "commit.gpgSign", "false"]);
    dataGitOut(stage, ["add", "-A"]);
    dataGitOut(stage, ["commit", "-q", "-m", "Life: start"]);
    // An empty folder in its place: Windows can't rename onto one.
    if (existsSync(dir)) {
      rmdirSync(dir);
    }
    beforePublish?.();
    renameSync(stage, dir);
    return leftover;
  } catch (error) {
    rmSync(stage, { force: true, recursive: true });
    throw error;
  }
}
