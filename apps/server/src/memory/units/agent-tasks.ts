import type { Database } from "bun:sqlite";
import { readLogSince } from "../../core/jsonl";
import type { Instruction } from "../../records/ledger-entry";
import { LedgerEntry } from "../../records/ledger-entry";
import { LEDGER } from "../store/memory-paths";
import { peekFile } from "../store/projection";
import { readIndex } from "../store/read-index";

// The actions ledger's asks as tasks, each with its own lines: what the agent source reads, below the ledger's stage.

export interface Task {
  ask: LedgerEntry & { instruction: Instruction };
  /** Its own lines in ledger order. */
  lines: LedgerEntry[];
}

/** The actions ledger as asks, each with its own lines (an agent's updates and replies before 2 Nov 2026). */
export function tasksOf(entries: readonly LedgerEntry[]) {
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

/** The lines of `kind` with an instruction in `ledger_lines` (the asks), and every line targeting one, in ledger order. */
export function askLinesIn(db: Database, kind: "ask"): LedgerEntry[] {
  const asks = db
    .query<{ id: string; raw_json: string; seq: number }, [string]>(
      "select seq, id, raw_json from ledger_lines where kind = ? and has_instruction = 1 order by seq"
    )
    .all(kind);
  if (asks.length === 0) {
    return [];
  }
  const replies = db
    .query<{ raw_json: string; seq: number }, [string]>(
      "select seq, raw_json from ledger_lines where target in (select value from json_each(?)) order by seq"
    )
    .all(JSON.stringify(asks.map((a) => a.id)));
  return [...asks, ...replies]
    .sort((a, b) => a.seq - b.seq)
    .map((r) => JSON.parse(r.raw_json) as LedgerEntry);
}

/**
 * The tasks, fresh without writing: the index's mirrored lines plus the ledger's lines past its cursor (`peekFile`),
 * read-only; the whole ledger when the index isn't built or the ledger was replaced since. The ledger's own readers sync
 * the mirror (`readTasks`); the agent source, below them, only reads.
 */
export function readIndexedTasks() {
  const lines = readIndex((db) => {
    const tail = peekFile(db, LEDGER, LedgerEntry);
    return tail.reset ? tail.rows : [...askLinesIn(db, "ask"), ...tail.rows];
  });
  return tasksOf(lines ?? readLogSince(LEDGER, undefined, LedgerEntry).rows);
}
