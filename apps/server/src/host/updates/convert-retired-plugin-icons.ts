import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { writeWhole } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isPathInAppMachineDir, isPathInAppState } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { isObject } from "../../core/settings-schema";
import { SubmittedRequestEvent } from "../../memory/owner-requests/submitted-request-events";
import { commitMemory, memoryLockPath } from "../../memory/store/memory-lock";
import { OWNER_REQUESTS } from "../../memory/store/memory-paths";

// One-time (his yes of 2 Jan 2027): the approval cards of the two live voice plugins were stored with a `microphone`
// icon, which the strict record refuses since 31 Dec 2026, and one refused line makes the whole log unreadable from its
// start. The icon becomes `chat`; the card's words stay. Life's start and a staged restore run it (`startup-admission.ts`).

const RETIRED = "microphone";

const fileOf = (dataDir: string) =>
  join(dataDir, "memory", basename(OWNER_REQUESTS));

/** `line` with the icon replaced; the same string when it holds none, or can't be read. */
export function convertedPluginIconLineOf(line: string): string {
  if (!line.includes(RETIRED)) return line;
  let card: unknown;
  try {
    card = JSON.parse(line);
  } catch {
    return line;
  }
  if (!isObject(card) || card.kind !== "asked" || !isObject(card.plugin)) {
    return line;
  }
  const { facts } = card.plugin;
  const retired = (Array.isArray(facts) ? facts : [])
    .filter(isObject)
    .filter((fact) => fact.icon === RETIRED);
  for (const fact of retired) fact.icon = "chat";
  return retired.length === 0 ? line : JSON.stringify(card);
}

/** The whole log, line for line. What follows the last newline is an append cut short: it stays as it is. */
function convertedLogOf(text: string) {
  const before = text.split("\n");
  const cut = before.pop() ?? "";
  const lines = before.map(convertedPluginIconLineOf);
  return {
    changed: lines.filter((line, n) => line !== before[n]).length,
    lines,
    text: [...lines, cut].join("\n"),
  };
}

export function needsPluginIconConversion(dataDir: string): boolean {
  const file = fileOf(dataDir);
  return (
    existsSync(file) && convertedLogOf(readFileSync(file, "utf8")).changed > 0
  );
}

/** Runs `run` holding the lock file `path`; throws at once when another run holds it, so a start never waits. */
async function holding<T>(path: string, run: () => T | Promise<T>): Promise<T> {
  const owner = takeOwned(path);
  if (owner === null) {
    throw new Error(`${basename(path)} is held: the next start converts`);
  }
  try {
    return await run();
  } finally {
    releasePath(path, owner);
  }
}

/**
 * Converts `dataDir`'s log beside a copy in `stateDir`, and returns how many lines changed. Throws with nothing
 * written while another run holds either lock, or when another line can't be read: a new file is read from its start.
 */
export async function convertRetiredPluginIcons(o: {
  commit: boolean;
  dataDir: string;
  now: () => number;
  stateDir: string;
}): Promise<number> {
  if (isPathInAppState(o.stateDir) || isPathInAppMachineDir(o.dataDir)) {
    throw new Error("a checkout never converts Life.app's live memory");
  }
  const file = fileOf(o.dataDir);
  const requestsLock = join(o.stateDir, "owner-requests.lock");
  return await holding(memoryLockPath(o.dataDir), async () => {
    const changed = await holding(requestsLock, () => {
      const before = readFileSync(file, "utf8");
      const converted = convertedLogOf(before);
      if (converted.changed === 0) return 0;
      for (const [n, line] of converted.lines.entries()) {
        if (
          line.trim() !== "" &&
          !SubmittedRequestEvent.safeParse(JSON.parse(line)).success
        ) {
          throw new Error(`line ${n + 1} of the requests can't be read`);
        }
      }
      writePrivate(
        join(
          o.stateDir,
          "migrations-backup",
          `requests-for-owner-${o.now()}.jsonl`
        ),
        before
      );
      writeWhole(file, converted.text);
      return converted.changed;
    });
    if (changed > 0 && o.commit) {
      try {
        await commitMemory(
          [relative(o.dataDir, file)],
          "Replace the retired microphone icon on stored plugin cards (his yes of 2 Jan 2027)",
          o.dataDir
        );
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "plugin-icons.commit" });
      }
    }
    return changed;
  });
}
