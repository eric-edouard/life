import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { appendJsonl, parseLenientJsonlLines } from "../../core/jsonl";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LedgerEntry } from "../../records/ledger-entry";
import { commitMemory } from "../store/commit-memory";
import { LEDGER } from "../store/memory-paths";
import { MOST_SAID } from "./instruction-schemas";
import {
  INSTRUCTIONS_FILE,
  OwnerInstruction,
  withInstructionLock,
} from "./instructions";

// The daily limit he had set on automatic to-dos (`preferences.autoAddDaily`, retired 22 Dec 2026) as what it meant,
// with no model: a limit becomes an instruction in words, 0 (it paused them) turns `autoAdd` off. Life's start runs it
// before the settings drop the number (`host/updates/startup-admission.ts`), so a stop between the two runs it again:
// the line's id comes from the limit, and one already there is never appended twice. Once the line is on disk nothing here
// may stop a start.

const LEDGER_FILE = basename(LEDGER);

/** Whole lines only: an append cut anywhere, even just before its newline, is not there yet, and `appendJsonl` sets it aside. */
const linesOf = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf-8").split("\n").slice(0, -1) : [];

/** Appends `daily`'s line under `dataDir`'s memory and commits it (a failed commit is logged: the night commits memory); `said`, his recorded words for it, when Life has them. */
export async function convertDailyTodoLimit(o: {
  commit: boolean;
  daily: number;
  dataDir: string;
  said?: string;
}) {
  const memory = join(o.dataDir, "memory");
  // No memory yet: setup builds it whole in a folder beside it, so nothing may start one here.
  if (!existsSync(memory)) {
    return;
  }
  const at = clock().toISOString();
  const key = digest("sha256", `retired:autoAddDaily:${o.daily}`, 12);
  const name = o.daily === 0 ? LEDGER_FILE : INSTRUCTIONS_FILE;
  const file = join(memory, name);
  if (o.daily === 0) {
    const switched = parseLenientJsonlLines(linesOf(file), LedgerEntry);
    if (switched.findLast((a) => a.kind === "auto_add")?.after.on === true) {
      appendJsonl(file, LedgerEntry, [
        {
          after: { on: false },
          at,
          id: `entry_${key}`,
          ...(o.said === undefined
            ? {}
            : { instruction: { at, quote: o.said, ref: `session:${at}` } }),
          kind: "auto_add",
          result: "ok",
          schemaVersion: 1,
          target: "auto_add",
          via: "session",
          why: "his daily limit of 0 paused automatic to-dos",
        },
      ]);
    }
  } else {
    const id = `ins_${key}`;
    const text = `Add at most ${o.daily} to-do${o.daily === 1 ? "" : "s"} a day on your own; ask me about the rest.`;
    withInstructionLock(() => {
      const kept = parseLenientJsonlLines(linesOf(file), OwnerInstruction);
      if (!kept.some((i) => i.id === id)) {
        appendJsonl(file, OwnerInstruction, [
          {
            at,
            id,
            // With no words of his on record, Life's own line, marked: never a quote he did not say.
            said: o.said?.slice(0, MOST_SAID) ?? text,
            schemaVersion: 2,
            scope: "to-dos Life adds on its own",
            text,
            ...(o.said === undefined ? { via: "converted" as const } : {}),
          },
        ]);
      }
    });
  }
  if (o.commit) {
    try {
      await commitMemory(
        [join("memory", name)],
        "Keep his daily limit on automatic to-dos as his words",
        o.dataDir
      );
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "daily-todo-limit.commit" });
    }
  }
}
