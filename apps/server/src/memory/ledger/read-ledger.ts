import { type Instruction, LedgerEntry } from "../../records/ledger-entry";
import {
  readLedgerAskById,
  readLedgerByKind,
  readLedgerIncremental,
} from "./ledger-store";

/** The actions ledger, in order: fed incrementally by `seq > lastSeq` from `index.sqlite` (`ledger_lines`). */
export const readLedger = (): readonly LedgerEntry[] =>
  readLedgerIncremental().entries;

/** Where ask `id` is in the actions ledger (its index in `readLedger`), if recorded. */
export const askPlaceOf = (id: string) => readLedgerIncremental().asks.get(id);

/** The ask `id` in the actions ledger, if recorded (`ledger_lines` index lookup). */
export const askOf = (id: string): LedgerEntry | undefined =>
  readLedgerAskById(id);

/** One actions ledger line, null for a blank one. */
export const parseLedgerEntry = (line: string) =>
  line ? LedgerEntry.parse(JSON.parse(line)) : null;

export interface Task {
  ask: LedgerEntry & { instruction: Instruction };
  /** Its own lines in ledger order. */
  lines: LedgerEntry[];
}

/** The actions ledger as asks, each with its own lines (an agent's updates and replies before 2 Nov 2026). */
export function tasksOf(
  entries: readonly LedgerEntry[] = readLedgerByKind("ask")
) {
  const tasks = new Map<string, Task>();
  for (const a of entries) {
    if (a.kind === "ask" && a.instruction) {
      tasks.set(a.id, { ask: { ...a, instruction: a.instruction }, lines: [] });
    } else {
      tasks.get(a.target)?.lines.push(a);
    }
  }
  return [...tasks.values()];
}

/** The agent's last update of an ask (before 2 Nov 2026), and its outcome once done. */
export const lastUpdate = (t: Task) =>
  t.lines.findLast((l) => l.kind === "update");
