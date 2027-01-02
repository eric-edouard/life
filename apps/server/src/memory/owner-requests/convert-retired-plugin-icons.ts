import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { writeWhole } from "../../core/files";
import { oneAtATimeAcross, releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isPathInAppMachineDir, isPathInAppState } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { commitMemory } from "../store/commit-memory";
import { memoryLockPath } from "../store/memory-lock";
import { SubmittedRequestEvent } from "./submitted-request-events";

// One-time (his yes of 2 Jan 2027): the approval cards of the two live voice plugins were stored with a `microphone`
// icon, which the strict record refuses since 31 Dec 2026, and one refused line makes the whole log unreadable from its
// start. The icon becomes `chat`; the card's words stay. Life's start and a staged restore run it (`startup-admission.ts`).

const RETIRED = "microphone";

interface StoredCard {
  kind?: unknown;
  plugin?: { facts?: { icon?: unknown }[] };
}

const fileOf = (dataDir: string) =>
  join(dataDir, "memory", "requests-for-owner.jsonl");

/** `line` with the icon replaced; the same string when it holds none, or can't be read. */
function convertedLineOf(line: string): string {
  if (!line.includes(RETIRED)) return line;
  let card: StoredCard | null;
  try {
    card = JSON.parse(line) as StoredCard | null;
  } catch {
    return line;
  }
  const facts = card?.kind === "asked" ? card.plugin?.facts : undefined;
  if (!Array.isArray(facts)) return line;
  const retired = facts.filter((f) => f?.icon === RETIRED);
  for (const fact of retired) fact.icon = "chat";
  return retired.length === 0 ? line : JSON.stringify(card);
}

/** The whole log, line for line. What follows the last newline is an append cut short: it stays as it is. */
function convertedLogOf(text: string) {
  const before = text.split("\n");
  const cut = before.pop() ?? "";
  const lines = before.map(convertedLineOf);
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

/**
 * Converts `dataDir`'s log beside a copy in `stateDir`, and returns how many lines changed. Throws with nothing
 * written while a run holds memory's lock, or when another line can't be read: a new file is read from its start.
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
  const memoryLock = memoryLockPath(o.dataDir);
  const owner = takeOwned(memoryLock);
  if (owner === null) {
    throw new Error("memory is locked: the next start converts its cards");
  }
  try {
    const inTurn = oneAtATimeAcross(join(o.stateDir, "owner-requests.lock"));
    const changed = await inTurn(() => {
      const before = readFileSync(file, "utf8");
      const converted = convertedLogOf(before);
      if (converted.changed > 0) {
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
      }
      return Promise.resolve(converted.changed);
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
  } finally {
    releasePath(memoryLock, owner);
  }
}
