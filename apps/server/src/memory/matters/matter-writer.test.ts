import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { MatterEvent } from "../../records/matter-event";
import { projectMatterLog } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { projectMatterEvents } from "./matter-events";
import { indexFileOf } from "./matter-index";
import { readMatterById, readOpenMatters } from "./matter-index-reads";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvent, appendMatterEvents } from "./matter-writer";

const logFile = (): string =>
  join(
    tmpdir(),
    `life-matter-writer-${crypto.randomUUID()}`,
    "matter-log.jsonl"
  );
const AT = "2026-12-01T09:00:00Z";
const RAW = "msg:whatsapp|w1";
const HEX = 16;
const ID_DIGITS = 12;
const SUFFIX_LENGTH = 1200;
const hexOf = (n: number): string => n.toString(HEX).padStart(ID_DIGITS, "0");
const idOf = (n: number): string => `matter_${hexOf(n)}`;
const mevOf = (n: number): string => `mev_${hexOf(n)}`;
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
  });

describe("matter writer", () => {
  it("matter-writer-busy-refuses: another process holding the index past the wait refuses every draft as busy, nothing written", async () => {
    const locks = await import("../../core/lock");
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
});

describe("matter writer parity", () => {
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
    ];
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
          id: mevOf(i + 1),
        })
      ),
      () => undefined,
      NO_DELETIONS
    );
    const refusedWhole = new Set(whole.refused);
    expect(written).toStrictEqual(
      drafts.map((_, i) => !refusedWhole.has(mevOf(i + 1)))
    );
    expect(readOpenMatters(NO_DELETIONS, file)).toStrictEqual(
      whole.matters.filter((m) => m.lifecycle === "open")
    );
  });
});

describe("matter index under the writer", () => {
  it("matter-index-grows-in-batches: a long missing suffix grows in slices and reads as a rebuild does", () => {
    const file = logFile();
    appendMatterEvents([opened(idOf(1))], { d: NO_DELETIONS, file });
    const suffix = Array.from({ length: SUFFIX_LENGTH }, (_, i) =>
      MatterEvent.parse({
        ...opened(idOf(i + 2)),
        id: mevOf(i + 2),
      })
    );
    appendJsonl(file, MatterEvent, suffix);
    const grown = readOpenMatters(NO_DELETIONS, file).map((m) => m.id);
    expect(grown).toHaveLength(SUFFIX_LENGTH + 1);
    const byId = (x: string, y: string): number => x.localeCompare(y);
    expect(grown.toSorted(byId)).toStrictEqual(
      projectMatterLog(NO_DELETIONS, () => undefined, file)
        .matters.map((m) => m.id)
        .toSorted(byId)
    );
  });
  it("matter-noop-owner-event-accepted & matter-noop-life-event-refused: Life's look that changes nothing is refused, his same word is kept", () => {
    const file = logFile();
    const id = idOf(1);
    const look = (
      by: MatterEventDraft["by"]
    ): ReturnType<typeof appendMatterEvent> =>
      appendMatterEvent(
        {
          at: AT,
          by,
          kind: "revised",
          matterId: id,
          nextLook: "2026-12-09T09:00:00Z",
          refs: [{ at: AT, ref: RAW }],
        },
        { d: NO_DELETIONS, file }
      );
    appendMatterEvent(opened(id), { d: NO_DELETIONS, file });
    expect("event" in look("code")).toBe(true);
    expect(look("code")).toStrictEqual({ refused: "not_accepted" });
    expect("event" in look("owner")).toBe(true);
  });
});

describe("matter index locks", () => {
  /** A log holding one matter, its index caught up by one read. */
  const readOnce = (): { file: string; id: string; index: string } => {
    const file = logFile();
    const id = idOf(1);
    appendMatterEvent(opened(id), { d: NO_DELETIONS, file });
    readOpenMatters(NO_DELETIONS, file);
    return { file, id, index: indexFileOf(file) };
  };

  it("matter-index-log-vanished-under-lock: a log lost while acquiring the lock never permits a stale indexed lookup", async () => {
    const fileLocks = await import("../../core/lock");
    const { file, id, index } = readOnce();
    const db = new Database(index);
    db.run("update matters set matter_json = 'bad json'");
    db.close();
    const original = fileLocks.withSyncLock;
    const lock = spyOn(fileLocks, "withSyncLock").mockImplementation(
      <T>(path: string, run: () => T, every?: number, timeout?: number): T =>
        original(
          path,
          () => {
            rmSync(file);
            return run();
          },
          every,
          timeout
        )
    );
    try {
      expect(readMatterById(id, NO_DELETIONS, file)).toBeNull();
    } finally {
      lock.mockRestore();
    }
  });

  it("matter-index-typed-lock-timeout & matter-index-busy-reads-snapshot: a lock timeout answers from the last snapshot by its type, never its message", async () => {
    const { file, id, index } = readOnce();
    // Behind its log by a line being written: a read that needs the lock.
    appendFileSync(file, "{");
    const locks = await import("../../core/lock");
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("unrelated timeout wording");
    });
    try {
      expect(readMatterById(id, NO_DELETIONS, file)?.id).toBe(id);
      const message = `lock held past the wait: ${index}.lock`;
      lock.mockImplementation(() => {
        throw new Error(message);
      });
      expect(() => readMatterById(id, NO_DELETIONS, file)).toThrow(message);
    } finally {
      lock.mockRestore();
    }
  });
});
