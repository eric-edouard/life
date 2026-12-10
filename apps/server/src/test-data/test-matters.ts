import "./only-in-tests";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendMatterAsEvents } from "../memory/matters/matter-carry";
import { recordMatterControl } from "../memory/matters/matter-controls";
import { projectMatterLog } from "../memory/matters/matter-events";
import {
  matterNowOfLegacy,
  matterOfNow,
} from "../memory/matters/matter-legacy";
import { deletionsNow, MATTER_LOG } from "../memory/memory-files";
import type { MatterControl, MatterNow } from "../records/matter-event";
import type { Matter } from "../records/matter-version";

/**
 * Tests only: `matters` (whole, as a test builds them) written into the matter log at `file` as the migration moved
 * them (`isFromHistory`: his holds, marks and closes as his events), past the admission bar (`isTouched`), open ones
 * as if a worker held them (`hasLease`), each read back as it now stands (its `rev`, the log's revision).
 */
export function seedMatters(matters: readonly Matter[], file = MATTER_LOG) {
  return matters.map((m) => {
    const { outcome } = appendMatterAsEvents(m, {
      by: "model",
      file,
      hasLease: () => true,
      isFromHistory: true,
      isTouched: true,
    });
    const now = projectMatterLog(deletionsNow(), undefined, file).matters.find(
      (x) => x.id === m.id
    );
    if (!now) {
      throw new Error(`seedMatters: ${m.id} not written (${outcome})`);
    }
    return snapshotOfFixture(now);
  });
}

/** Tests only: `m` after his `control` at `at`, as the log reads it (`recordMatterControl`, in a log of its own). */
export function afterHisControl(
  m: Matter,
  control: MatterControl,
  at: string
): Matter {
  const dir = mkdtempSync(join(tmpdir(), "life-his-control-"));
  try {
    const file = join(dir, "matter-log.jsonl");
    seedMatters([m], file);
    const done = recordMatterControl(m.id, control, {
      file,
      now: new Date(at),
    });
    if (!done) {
      throw new Error(`afterHisControl: ${m.id} not in the log`);
    }
    return snapshotOfFixture(done.now);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** Current gate fixture from an existing snapshot test setup; never used by production readers. */
export const matterNowOfFixture = (m: Matter) => matterNowOfLegacy(m);

/** Snapshot baseline shared by the migration tests, never a production reader. */
export const snapshotOfFixture = (m: MatterNow) => matterOfNow(m);
