import { LedgerEntry } from "../../records/ledger-entry";
import { tasksOf } from "../store/agent-tasks";
import { readLedgerByKind, readLedgerIncremental } from "./ledger-store";

/** The actions ledger, in order: fed incrementally by `seq > lastSeq` from `index.sqlite` (`ledger_lines`). */
export const readLedger = (): readonly LedgerEntry[] =>
  readLedgerIncremental().entries;

/** One actions ledger line, null for a blank one. */
export const parseLedgerEntry = (line: string) =>
  line ? LedgerEntry.parse(JSON.parse(line)) : null;

/** The actions ledger's asks as tasks (`tasksOf`), read through the index's `ledger_lines`. */
export const readTasks = () => tasksOf(readLedgerByKind("ask"));

export {
  ICON_PICKS,
  askItemsOf,
  iconNow,
  matterItemOf,
  readIconPicks,
} from "./icon-picks";
