import { LedgerEntry } from "../../records/ledger-entry";
import { tasksOf } from "../store/agent-tasks";
import {
  readLedgerAskById,
  readLedgerByKind,
  readLedgerIncremental,
} from "./ledger-store";

/** The actions ledger, in order: fed incrementally by `seq > lastSeq` from `index.sqlite` (`ledger_lines`). */
export const readLedger = (): readonly LedgerEntry[] =>
  readLedgerIncremental().entries;

/** Where ask `id` is in the actions ledger (its index in `readLedger`), if recorded. */
export const readAskPlace = (id: string) =>
  readLedgerIncremental().asks.get(id);

/** The ask `id` in the actions ledger, if recorded (`ledger_lines` index lookup). */
export const readAsk = (id: string): LedgerEntry | undefined =>
  readLedgerAskById(id);

/** One actions ledger line, null for a blank one. */
export const parseLedgerEntry = (line: string) =>
  line ? LedgerEntry.parse(JSON.parse(line)) : null;

/** The actions ledger's asks as tasks (`tasksOf`), read through the index's `ledger_lines`. */
export const readTasks = () => tasksOf(readLedgerByKind("ask"));
