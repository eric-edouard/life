import type { Db } from "@voice/db";

import {
  writeApplyMacEvent,
  writeBlockMac,
  writeSettleMac,
  writeStoreMacHeard,
} from "../store/index";
import type { MacReport } from "./quiet-dictation";
import { blocked, idle, settle, step, unblocked } from "./quiet-dictation";

export function applyMacEvent(
  db: Db,
  event: MacReport & { sent: number; seq: number }
) {
  return writeApplyMacEvent(db, event, idle, (state) => {
    const cleared = unblocked(state, event.at);
    const next = step(cleared.state, event);
    return { ...next, ranges: [...cleared.ranges, ...next.ranges] };
  });
}
export function blockMac(db: Db, { lost = false } = {}) {
  return writeBlockMac(db, idle, (state, heardAt) =>
    blocked(state, heardAt.getTime(), lost)
  );
}
export function settleMac(db: Db, now: Date) {
  return writeSettleMac(db, now, settle);
}
export function storeMacHeard(db: Db, heardAt: Date, { awake = false } = {}) {
  return writeStoreMacHeard(db, heardAt, idle, (state) =>
    awake
      ? step(state, { at: heardAt.getTime(), kind: "wake" })
      : { ranges: [], state }
  );
}
