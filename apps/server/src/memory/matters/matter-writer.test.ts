import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/jsonl";
import * as locks from "../../core/lock";
import { MatterEvent } from "../../records/matter-event";
import { NO_DELETIONS } from "../corrections/deletions";
import { projectMatterEvents, projectMatterLog } from "./matter-events";
import { readOpenMattersIndexed } from "./matter-index-reads";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvent, appendMatterEvents } from "./matter-writer";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});
const logFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-writer-"));
  dirs.push(dir);
  return join(dir, "matter-log.jsonl");
};
const AT = "2026-12-01T09:00:00Z";
const RAW = "msg:whatsapp|w1";
const idOf = (n: number): string =>
  `matter_${n.toString(16).padStart(12, "0")}`;
const opened = (matterId: string, by = "owner"): MatterEventDraft =>
  MatterEvent.parse({
    at: AT,
    by,
    goal: `Goal of ${matterId}`,
    id: "mev_000000000000",
    kind: "opened",
    matterId,
    origin: "ask",
    primary: { at: AT, ref: RAW },
  }) as MatterEventDraft;

describe("matter writer", () => {
  it("matter-writer-busy-refuses: another process holding the index past the wait refuses every draft as busy, nothing written", () => {
    const file = logFile();
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    try {
      expect(
        appendMatterEvent(opened(idOf(1)), { d: NO_DELETIONS, file })
      ).toStrictEqual({ refused: "busy" });
    } finally {
      lock.mockRestore();
    }
    expect(
      projectMatterLog(NO_DELETIONS, () => undefined, file).matters
    ).toHaveLength(0);
  });

  it("matter-writer-parity: the index-validated writer accepts and refuses exactly what a whole-log fold does", () => {
    const file = logFile();
    const [a, b] = [idOf(1), idOf(2)];
    const drafts: MatterEventDraft[] = [
      opened(a),
      {
        at: AT,
        by: "code",
        kind: "closed",
        ending: "done",
        matterId: b,
        refs: [{ at: AT, ref: RAW }],
      },
      opened(b, "code"),
      {
        at: AT,
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: a,
        refs: [],
      },
      {
        at: AT,
        by: "code",
        kind: "closing",
        matterId: a,
        refs: [{ at: AT, ref: RAW }],
      },
      { at: AT, by: "owner", kind: "reopened", matterId: a, refs: [] },
      { action: "take", at: AT, by: "owner", kind: "control", matterId: b },
    ] as MatterEventDraft[];
    const written = drafts.map(
      (d) =>
        "event" in
        appendMatterEvent(d, {
          d: NO_DELETIONS,
          file,
          instantOf: () => undefined,
        })
    );
    const whole = projectMatterEvents(
      drafts.map((d, i) =>
        MatterEvent.parse({
          ...d,
          id: `mev_${(i + 1).toString(16).padStart(12, "0")}`,
        })
      ),
      () => undefined,
      NO_DELETIONS
    );
    const refusedWhole = new Set(whole.refused);
    expect(written).toStrictEqual(
      drafts.map(
        (_, i) =>
          !refusedWhole.has(`mev_${(i + 1).toString(16).padStart(12, "0")}`)
      )
    );
    expect(readOpenMattersIndexed(NO_DELETIONS, file)).toStrictEqual(
      whole.matters.filter((m) => m.lifecycle === "open")
    );
  });

  it("matter-index-grows-in-batches: a long missing suffix grows in slices and reads as a rebuild does", () => {
    const file = logFile();
    appendMatterEvents([opened(idOf(1))], { d: NO_DELETIONS, file });
    const suffix = Array.from({ length: 1200 }, (_, i) =>
      MatterEvent.parse({
        ...opened(idOf(i + 2)),
        id: `mev_${(i + 2).toString(16).padStart(12, "0")}`,
      })
    );
    appendJsonl(file, MatterEvent, suffix);
    const grown = readOpenMattersIndexed(NO_DELETIONS, file).map((m) => m.id);
    expect(grown).toHaveLength(1201);
    expect(grown.toSorted()).toStrictEqual(
      projectMatterLog(NO_DELETIONS, () => undefined, file)
        .matters.map((m) => m.id)
        .toSorted()
    );
  });
  it("matter-noop-owner-event-accepted & matter-noop-life-event-refused: Life's look that changes nothing is refused, his same word is kept", () => {
    const file = logFile();
    const id = idOf(1);
    const look = (by: string) =>
      appendMatterEvent(
        {
          at: AT,
          by,
          kind: "revised",
          matterId: id,
          nextLook: "2026-12-09T09:00:00Z",
          refs: [{ at: AT, ref: RAW }],
        } as MatterEventDraft,
        { d: NO_DELETIONS, file }
      );
    appendMatterEvent(opened(id), { d: NO_DELETIONS, file });
    expect("event" in look("code")).toBe(true);
    expect(look("code")).toStrictEqual({ refused: "not_accepted" });
    expect("event" in look("owner")).toBe(true);
  });
});
