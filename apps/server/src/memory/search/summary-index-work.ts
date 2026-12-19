import type { Database } from "bun:sqlite";
import { join } from "node:path";

import {
  ModelAnalysisResult,
  SUMMARY_READ,
} from "../../records/model-analysis-result";
import type { HeldSummary } from "../people/conversation-summaries";
import {
  currentSummaries,
  readSummaryValidationStamp,
} from "../people/conversation-summaries";
import { READ_REPLIES } from "../store/memory-paths";
import {
  advanceFolder,
  peekFolder,
  readProjectionStamp,
  writeProjectionStamp,
} from "../store/projection";

const CURSOR = "index-summary-replies";
const SUMMARY_VALIDATION_STAMP = "summary_validation_stamp";

/** Read reply changes past the search index's cursor. An unrelated arrival or other read doesn't force a summary fold.
 * A replaced file or changed voice/deletion input may invalidate older summaries, so those still revalidate as a set.
 */
const readSummaryIndexWork = async (
  db: Database,
  isFull: boolean,
  read?: typeof currentSummaries
): Promise<{
  advance: () => void;
  summaries: HeldSummary[] | undefined;
}> => {
  const scan = peekFolder(db, READ_REPLIES, ModelAnalysisResult, CURSOR);
  const stamp = readSummaryValidationStamp();
  const hasChanged = scan.changed.some(
    (f) =>
      f.rows.some((r) => r.read === SUMMARY_READ) ||
      (f.reset &&
        db
          .query("select 1 from projection_cursors where path = ?")
          .get(join(CURSOR, f.name)) !== null)
  );
  const shouldRead =
    isFull ||
    hasChanged ||
    scan.removed.length > 0 ||
    readProjectionStamp(db, SUMMARY_VALIDATION_STAMP) !== stamp;
  let summaries: HeldSummary[] | undefined;
  if (shouldRead) {
    summaries = read ? await read() : await currentSummaries();
  }
  return {
    advance: (): void => {
      advanceFolder(db, CURSOR, scan);
      writeProjectionStamp(db, SUMMARY_VALIDATION_STAMP, stamp);
    },
    summaries,
  };
};

export { readSummaryIndexWork, SUMMARY_VALIDATION_STAMP };
