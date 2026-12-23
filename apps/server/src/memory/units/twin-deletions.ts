import { existsSync } from "node:fs";

import { readChangeStamp } from "../../core/file-stamp";
import type { Store } from "../../voice-server/voice-store";
import {
  isCaughtUp,
  readStore,
  requireCaughtUp,
  storeFiles,
} from "../../voice-server/voice-store";
import {
  computerTwinsOf,
  hasComputerRecordings,
  readConversationsNearComputer,
  readRecordingIds,
  requireKnownRecordings,
  turnRef,
} from "../../voice-server/voice-turns";
import type { Deletions } from "../corrections/deletions";
import {
  deletedAtOf,
  isCut,
  isGone,
  NO_DELETIONS,
  refKeyOf,
} from "../corrections/deletions";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";

// A call the computer and the Pendant both heard is deleted once: whichever copy he deleted, and whichever arrives later.
// By time alone, so it holds before anyone is recognized. Read from the deleted side, so it costs what he deleted.

/** The turns (`job:turn`) he deleted in their other recording, each with when he did. */
export type TwinDeletions = ReadonlyMap<string, string>;

const NONE: TwinDeletions = new Map();
const TURN_KEY = /^([^:]+):\d+$/u;
const isEmpty = (d: Deletions) => d.refs.size + d.cuts.size === 0;

/** The other recording's copy of every turn `d` names, by itself or by its conversation-day. */
function readCopies(store: Store, d: Deletions) {
  if (!hasComputerRecordings(store)) {
    return [];
  }
  const names = [...d.refs, ...d.cuts.keys()];
  const units = names.some((r) => r.startsWith("unit_"))
    ? readConversationsNearComputer(store).filter((c) =>
        [c.startAt, c.endAt].some((at) =>
          d.refs.has(voiceUnitId(c.id, localDate(at)))
        )
      )
    : [];
  return computerTwinsOf(store, [
    ...names.flatMap((r) => TURN_KEY.exec(r)?.[1] ?? []),
    ...units.flatMap((c) => readRecordingIds(store, c.id)),
  ]).flatMap((t) => {
    const day = localDate(t.twinAt);
    return [
      `${t.job}:${t.turn}`,
      voiceUnitId(t.conversation, localDate(t.at)),
    ].flatMap((named) =>
      isGone(named, d) || isCut(named, d)
        ? [
            {
              day,
              deletedAt: deletedAtOf(named, d) ?? "\uFFFF",
              ref: turnRef(t.twinJob, t.twinTurn, t.twinAt),
              unit: voiceUnitId(t.twinConversation, day),
            },
          ]
        : []
    );
  });
}

/**
 * `turnsWithDeletedTwin` over an open store. The whole turn goes, even for a cut: its places are the other transcript's.
 */
export function readTwinDeletions(
  store: Store,
  jobIds: string[],
  d: Deletions
): TwinDeletions {
  if (isEmpty(d)) {
    return NONE;
  }
  const copies = store.transaction(() => {
    requireKnownRecordings(store, jobIds);
    return readCopies(store, d);
  });
  const deleted = new Map<string, string>();
  for (const { deletedAt, ref } of copies) {
    const key = refKeyOf(ref);
    if (deletedAt > (deleted.get(key) ?? "")) {
      deleted.set(key, deletedAt);
    }
  }
  return deleted;
}

let memo: { d: Deletions; stamp: string; twins: TwinDeletions } | undefined;

/**
 * The turns whose words he deleted in the other recording of the same moment, safe to ask about these recordings: read
 * once until the store or his deletions change, since a list asks for hundreds.
 */
export function turnsWithDeletedTwin(
  jobIds: string[],
  d: Deletions
): TwinDeletions {
  const { file } = storeFiles();
  if (jobIds.length === 0 || isEmpty(d) || !existsSync(file)) {
    return NONE;
  }
  const stamp = readChangeStamp([file, `${file}-wal`]);
  if (memo?.d === d && memo.stamp === stamp) {
    return memo.twins;
  }
  const store = readStore();
  try {
    const twins = readTwinDeletions(store, jobIds, d);
    memo = isCaughtUp(store) ? { d, stamp, twins } : undefined;
    return twins;
  } finally {
    store.close();
  }
}

/** The copies in the other recording of what a deletion names: its turns, and every turn of its conversation-days. */
export function readTwinsOfDeleted(refs: readonly string[]) {
  const keys = refs.map(refKeyOf);
  if (
    !keys.some((r) => r.startsWith("unit_") || TURN_KEY.test(r)) ||
    !existsSync(storeFiles().file)
  ) {
    return [];
  }
  const store = readStore();
  try {
    return store.transaction(() => {
      requireCaughtUp(store);
      return readCopies(store, { ...NO_DELETIONS, refs: new Set(keys) });
    });
  } finally {
    store.close();
  }
}
