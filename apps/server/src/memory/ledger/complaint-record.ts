import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { appendJsonl, readAppended } from "../../core/jsonl";
import { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { isoDateTime } from "../../records/fields";
import type { LedgerEntry } from "../../records/ledger-entry";
import { complaintOf } from "../../records/ledger-entry";
import { MEMORY } from "../store/memory-paths";

// The complaint record (`memory/complaints.jsonl`): one row per complaint (his words through Ask Life, an ask in the ledger), what
// the caretaker's later work and the developer's counts start from. It holds no words of his and no card: the ask's id,
// the kind of card, the stage that made it and that stage's prompt, as his complaint froze them in the ask. Appended only
// here, by the agent service as it receives a complaint (`agent-service/caretaker/complaint-intake.ts`): one process (one agent service per Mac), each tick
// one at a time, only for the complaints it is receiving, so its recording and its recovery after a crash are the same
// pass, before the receipt.

export const COMPLAINTS = join(MEMORY, "complaints.jsonl");

export const ComplaintRow = z
  .object({
    ask: z.string(),
    at: isoDateTime,
    /** The card's kind; `unknown` when none, or it had left before his complaint. */
    kind: z.union([RequestForOwnerGroup, z.literal("unknown")]),
    prompt: z.string().nullable(),
    schemaVersion: z.literal(1),
    stage: z.string(),
  })
  .strict();
export type ComplaintRow = z.infer<typeof ComplaintRow>;

/** The row of complaint `a`, from what its ask froze. */
function rowOf(a: LedgerEntry): ComplaintRow {
  const c = complaintOf(a);
  const kind = RequestForOwnerGroup.safeParse(c?.kind);
  return {
    ask: a.id,
    at: a.at,
    kind: kind.success ? kind.data : "unknown",
    prompt: c?.prompt ?? null,
    schemaVersion: 1,
    stage: c?.stage ?? "unknown",
  };
}

/** The asks the complaint record holds a row for (one fold per process: only new lines are parsed). */
const readRecorded = () =>
  readAppended<ComplaintRow, Set<string>>(
    COMPLAINTS,
    ComplaintRow,
    () => new Set(),
    (held, r) => {
      held.add(r.ask);
    }
  );

/**
 * Ends the record on a whole line before an append. Only its last byte is read, unless a crash left its last line
 * unterminated: cut short (no JSON), it is dropped, at its byte offset; a whole row, it is ended; whole JSON that is
 * not a row throws, its bytes kept, shown and never rewritten.
 */
function mendTail() {
  const size = statSync(COMPLAINTS, { throwIfNoEntry: false })?.size ?? 0;
  const last = Buffer.alloc(1);
  if (size > 0) {
    const fd = openSync(COMPLAINTS, "r");
    try {
      readSync(fd, last, 0, 1, size - 1);
    } finally {
      closeSync(fd);
    }
  }
  if (size === 0 || last[0] === 10) {
    return;
  }
  const bytes = readFileSync(COMPLAINTS);
  const end = bytes.lastIndexOf(10) + 1;
  let tail: unknown;
  try {
    tail = JSON.parse(bytes.subarray(end).toString("utf8"));
  } catch {
    truncateSync(COMPLAINTS, end);
    return;
  }
  ComplaintRow.parse(tail);
  appendFileSync(COMPLAINTS, "\n");
}

/**
 * Writes the complaint record's row for each of `asks` (complaints) that has none, in order: the intake's pending ones,
 * so a crash after an ask is recovered by the next tick with no second ask. Synchronous, so nothing runs between its
 * read and its append; a bad row throws before anything is appended. The rows appended.
 */
export function recordComplaints(asks: readonly LedgerEntry[]) {
  // Read only for a complaint to record: a bad row then holds the complaints, never fails every tick.
  if (asks.length === 0) {
    return [];
  }
  // Every whole row is read first (a bad one throws), so the tail is mended only behind rows that hold.
  readRecorded();
  mendTail();
  const held = readRecorded();
  const added = asks.filter((a) => !held.has(a.id)).map(rowOf);
  appendJsonl(COMPLAINTS, ComplaintRow, added);
  return added;
}
