import { readJson, writeJson } from "../../core/files";
import { archiveCheckpointPath } from "./archived";

// The copiers' own progress, JSON beside the archive (`LIFE_STATE_DIR`): each copier's checkpoint and each one-time
// backfill's range. Never archive rows: those are archive-store.ts' alone.

/**
 * A copier's checkpoint (`archiveCheckpointPath`): the store stamp it last finished on (written only when nothing is
 * open), its fresh high-water mark, and the lap it has open, if any.
 */
export interface CopierCheckpoint<Lap> {
  fresh: number;
  lap?: Lap;
  stamp?: string;
}

export const readCopierCheckpoint = <Lap>(
  name: string,
  dir: string
): CopierCheckpoint<Lap> =>
  readJson<CopierCheckpoint<Lap>>(archiveCheckpointPath(name, dir)) ?? {
    fresh: 0,
  };

export const writeCopierCheckpoint = <Lap>(
  name: string,
  dir: string,
  checkpoint: CopierCheckpoint<Lap>
) => writeJson(archiveCheckpointPath(name, dir), checkpoint);

/**
 * A one-time backfill's next range (`after`, `through`], kept at `path`: started at `live`, where its store's live copier
 * stood (what is past it is the live copier's), none once done or when there was nothing to fill.
 */
export function backfillRangeOf(path: string, live: number) {
  const stored = readJson<{ after: number; through: number }>(path);
  if (!stored) {
    writeJson(path, { after: 0, through: live });
    return live > 0 ? { after: 0, through: live } : undefined;
  }
  return stored.after < stored.through ? stored : undefined;
}

/** Records how far a backfill went: the last item of its slice, `through` once it reached its end. */
export const backfilledTo = (path: string, after: number, through: number) =>
  writeJson(path, { after, through });
