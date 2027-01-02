import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { log } from "../../core/log";
import { APP_DATA } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore, readStoreStamp } from "../../core/sqlite";
import type { CopierCheckpoint } from "../archive/archive-checkpoints";
import {
  readCopierCheckpoint,
  writeCopierCheckpoint,
} from "../archive/archive-checkpoints";
import { withPhoneArchive } from "../archive/archive-store";
import { ARCHIVE, archiveDb } from "../archive/archived";
import { fromAppleS } from "../shared/normalize";

export const PHONE = join(APP_DATA, "CallHistoryDB/CallHistory.storedata");

export const Call = z
  .object({
    address: z.string().nullable(),
    answered: z.number().nullable(),
    at: z.number(),
    duration: z.number().nonnegative().nullable(),
    fromMe: z.number(),
    id: z.string().min(1),
    participants: z.array(z.string()),
    provider: z.enum(["com.apple.Telephony", "com.apple.FaceTime"]),
    type: z.number(),
  })
  .strict();

export const PHONE_STORE_SHAPE: StoreShape = {
  Z_2REMOTEPARTICIPANTHANDLES: [
    "Z_2REMOTEPARTICIPANTCALLS",
    "Z_4REMOTEPARTICIPANTHANDLES",
  ],
  ZCALLRECORD: [
    "Z_PK",
    "ZUNIQUE_ID",
    "ZDATE",
    "ZADDRESS",
    "ZORIGINATED",
    "ZANSWERED",
    "ZDURATION",
    "ZCALLTYPE",
    "ZSERVICE_PROVIDER",
  ],
  ZHANDLE: ["Z_PK", "ZVALUE"],
};

/** Calls read from the phone's store per pass, fresh ones and a lap's each (F6). */
export const PHONE_SLICE = 500;

/** A full re-read of the store, `Z_PK` after `afterPk` through `endPk`, started by a stamp change (edits to old calls). */
interface PhoneLap {
  afterPk: number;
  endPk: number;
  stamp?: string;
}

/**
 * The checkpoint after a pass committed: fresh moves to its last row (the top once caught up), a lap stays open while
 * its slice was full, and the stamp moves only once nothing is open, to a lap's own, so a change during it starts the next.
 */
function nextPhoneCheckpointOf(p: {
  checkpoint: CopierCheckpoint<PhoneLap>;
  freshRows: readonly { pk: number }[];
  lap: PhoneLap | undefined;
  lapRows: readonly { pk: number }[];
  slice: number;
  stamp: string;
  top: number;
}): CopierCheckpoint<PhoneLap> {
  const isFreshOpen = p.freshRows.length === p.slice;
  const lapPk = p.lapRows.at(-1)?.pk;
  const openLap =
    p.lap && p.lapRows.length === p.slice && lapPk !== undefined
      ? { ...p.lap, afterPk: lapPk }
      : undefined;
  const doneStamp =
    isFreshOpen || openLap ? p.checkpoint.stamp : (p.lap?.stamp ?? p.stamp);
  return {
    fresh: isFreshOpen ? (p.freshRows.at(-1)?.pk ?? p.top) : p.top,
    ...(openLap ? { lap: openLap } : {}),
    ...(doneStamp !== undefined && doneStamp !== ""
      ? { stamp: doneStamp }
      : {}),
  };
}

/** Whether every call was copied once (`AppStore.hasFirstCopy`). */
export const hasCopiedPhone = (dir = ARCHIVE) =>
  readCopierCheckpoint<PhoneLap>("phone", dir).stamp !== undefined;

/**
 * Copies the phone's calls, one bounded slice of each kind a pass: new rows first (`Z_PK` past the checkpoint's, so a
 * call synced late with an old date still lands), then a lap of the whole store when its stamp changed (a duration
 * landing on an old call), continued every pass until it wraps. An unchanged store with nothing open opens nothing.
 * Every version still differs from its latest archived one; Apple's deletions never delete a copy.
 */
export function copyPhone(
  source = PHONE,
  dir = ARCHIVE,
  now = clock(),
  slice = PHONE_SLICE
) {
  const checkpoint = readCopierCheckpoint<PhoneLap>("phone", dir);
  const stamp = readStoreStamp(source);
  const isArchived = existsSync(archiveDb("phone", dir));
  if (stamp && isArchived && checkpoint.stamp === stamp && !checkpoint.lap) {
    return 0;
  }
  const db = openNativeStore(source, "phone", PHONE_STORE_SHAPE);
  try {
    const callsIn = db.query<
      Omit<z.infer<typeof Call>, "participants"> & {
        participants: string;
        pk: number;
      },
      [number, number, number]
    >(`
      select c.Z_PK as pk, c.ZUNIQUE_ID as id, c.ZDATE as at, c.ZADDRESS as address,
        c.ZORIGINATED as fromMe, c.ZANSWERED as answered, c.ZDURATION as duration,
        c.ZCALLTYPE as type, c.ZSERVICE_PROVIDER as provider,
        (select json_group_array(value) from (
          select distinct h.ZVALUE as value from Z_2REMOTEPARTICIPANTHANDLES p
          join ZHANDLE h on h.Z_PK = p.Z_4REMOTEPARTICIPANTHANDLES
          where p.Z_2REMOTEPARTICIPANTCALLS = c.Z_PK and h.ZVALUE <> '' order by h.ZVALUE
        )) as participants
      from ZCALLRECORD c
      where c.Z_PK > ?1 and c.Z_PK <= ?2
        and c.ZSERVICE_PROVIDER in (${Call.shape.provider.options.map((provider) => `'${provider}'`).join(", ")})
      order by c.Z_PK limit ?3`);
    const top =
      db
        .query<{ pk: number | null }, []>(
          "select max(Z_PK) as pk from ZCALLRECORD"
        )
        .get()?.pk ?? 0;
    const freshRows = callsIn.all(checkpoint.fresh, top, slice);
    const lap =
      checkpoint.lap ??
      (isArchived && checkpoint.stamp !== stamp
        ? { afterPk: 0, endPk: checkpoint.fresh, stamp }
        : undefined);
    const lapRows = lap ? callsIn.all(lap.afterPk, lap.endPk, slice) : [];
    const rows = [...freshRows, ...lapRows];
    const added = withPhoneArchive(dir, (archive) =>
      archive.appendCalls(
        rows.flatMap(({ pk, ...r }) => {
          const parsed = Call.safeParse({
            ...r,
            participants: parseJsonWith(
              r.participants,
              z.unknown(),
              "phone participants"
            ),
          });
          if (
            !(
              parsed.success &&
              Number.isFinite(fromAppleS(parsed.data.at).getTime())
            )
          ) {
            log("source.read", {
              ok: false,
              pk,
              reason: "invalid call row",
              source: "phone",
            });
            return [];
          }
          const call = parsed.data;
          return [
            {
              at: fromAppleS(call.at).toISOString(),
              id: call.id,
              payload: JSON.stringify(call),
              seenAt: now.toISOString(),
            },
          ];
        })
      )
    );
    writeCopierCheckpoint<PhoneLap>(
      "phone",
      dir,
      nextPhoneCheckpointOf({
        checkpoint,
        freshRows,
        lap,
        lapRows,
        slice,
        stamp,
        top,
      })
    );
    return added;
  } finally {
    db.close();
  }
}
