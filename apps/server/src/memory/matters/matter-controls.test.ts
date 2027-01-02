import { afterEach, describe, expect, it, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readLaterUntil } from "../owner-requests/defer-owner-request";
import { nextLookOfMatter } from "./matter-attention";
import {
  endMatterSteps,
  endStepsOnRecords,
  recordMatterControl,
  restoreMatter,
} from "./matter-controls";
import {
  hasChangedSinceShown,
  readMatterDeliveries,
  sourceVersionsOfMatter,
} from "./matter-delivery";
import { stepOfRef } from "./matter-events";
import { readMatterById, readMatterWithEvents } from "./matter-index-reads";
import { appendMatterEvent } from "./matter-writer";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});
const ID = "matter_00000000cc01";
const AT = "2026-12-01T09:00:00Z";
const REF: { at: string; ref: string } = {
  at: AT,
  ref: "msg:gmail|controls-primary",
};
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "life-controls-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      goal: "Repair the roof",
      kind: "opened",
      matterId: ID,
      origin: "ask",
      people: [],
      primary: REF,
      projects: [],
    },
    { file }
  );
  return { file };
}

describe("matter-control-busy-refused", () => {
  it("his Done on a matter whose index another process holds is refused as busy, never a silent no-op", async () => {
    const opts = setup();
    const locks = await import("../../core/lock");
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    try {
      expect(() => recordMatterControl(ID, { kind: "handled" }, opts)).toThrow(
        expect.objectContaining({ kind: "not_done" })
      );
    } finally {
      lock.mockRestore();
    }
    expect(readMatterById(ID, undefined, opts.file)?.closed).toBeUndefined();
  });
});

test("later-baseline-unchanged: primary first, null deadline, identical source versions and no gate change after putting off", () => {
  const opts = setup();
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      kind: "revised",
      materialChange: "condition_changed",
      matterId: ID,
      refs: [{ at: AT, ref: "msg:gmail|another" }],
    },
    { ...opts }
  );
  const before = readMatterById(ID, undefined, opts.file);
  if (!before) {
    throw new Error("expected matter");
  }
  const expectedVersions = sourceVersionsOfMatter(before);
  const result = recordMatterControl(
    ID,
    { kind: "defer" },
    { ...opts, now: new Date("2026-12-02T10:00:00Z") }
  );
  if (!result) {
    throw new Error("expected defer");
  }
  const mark = readMatterDeliveries(opts.file)?.[ID];
  expect(mark?.deadline).toBeNull();
  expect(mark?.versions).toBe(expectedVersions);
  expect(hasChangedSinceShown({ ...result.now, delivered: mark })).toBe(false);
  expect(nextLookOfMatter(result.now)).toBeUndefined();
});

test("reopen-rejects-completed-and-pending-refs: Life's close refs and pending refs are rejected, owner close refs are not", () => {
  for (const kind of ["closed", "closing"] as const) {
    for (const by of ["code", "owner"] as const) {
      const opts = setup();
      const proof = { at: "2026-12-02T09:00:00Z", ref: "msg:gmail|completion" };
      appendMatterEvent(
        kind === "closed"
          ? {
              at: proof.at,
              by,
              ending: "done",
              kind,
              matterId: ID,
              refs: [proof],
            }
          : {
              at: proof.at,
              by,
              kind,
              matterId: ID,
              refs: [proof],
            },
        { ...opts }
      );
      const reopened = recordMatterControl(
        ID,
        { kind: "reopen" },
        { ...opts, now: new Date("2026-12-03T09:00:00Z") }
      );
      expect(reopened?.now.rejectedClosures ?? []).toStrictEqual(
        kind === "closed" && by === "owner" ? [] : [proof.ref]
      );
    }
  }
});

test("step-owner-ref-only: controls use one owning-ref lookup; selected endings leave other actionable steps open", () => {
  const opts = setup();
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      kind: "step",
      matterId: ID,
      owes: "owner",
      refs: [REF, { at: AT, ref: "msg:gmail|second" }],
      stepKind: "promise",
      text: "First step",
    },
    { ...opts }
  );
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      kind: "step",
      matterId: ID,
      owes: "owner",
      refs: [{ at: AT, ref: "msg:gmail|third" }],
      stepKind: "promise",
      text: "Second step",
    },
    { ...opts }
  );
  const before = readMatterById(ID, undefined, opts.file);
  if (!before) {
    throw new Error("expected matter");
  }
  const step = before.steps[0]?.id ?? "";
  expect(stepOfRef(before, "msg:gmail|second")).toBeUndefined();
  expect(stepOfRef(before, step)?.id).toBe(step);
  const ended = endMatterSteps(ID, ["msg:gmail|second", step], false, opts);
  expect(ended?.now.steps[0]?.ending).toBe("done");
  expect(ended?.now.steps[1]?.ending).toBeUndefined();
  expect(ended?.now.lifecycle).toBe("open");
  const count = readMatterWithEvents(ID, undefined, opts.file)?.events.length;
  expect(count).toBe(4);
  expect(recordMatterControl(ID, { kind: "reopen" }, opts)?.isWritten).toBe(
    false
  );
  expect(readMatterById(ID, undefined, opts.file)?.steps[0]?.ending).toBe(
    "done"
  );
  expect(readMatterWithEvents(ID, undefined, opts.file)?.events).toHaveLength(
    count ?? 0
  );
  endMatterSteps(ID, [step, "msg:gmail|third"], false, opts);
  const full = recordMatterControl(ID, { kind: "reopen" }, opts);
  expect(full?.now.steps.every((s) => !s.ending)).toBe(true);
  expect(
    readMatterWithEvents(ID, undefined, opts.file)
      ?.events.slice(-2)
      .every(
        (e) =>
          e.kind === "step_reopened" &&
          (typeof e.undoes !== "string" || e.undoes === "")
      )
  ).toBe(true);
});

test("missing, unavailable and merged control identities write nothing", () => {
  const opts = setup();
  const missing = "matter_00000000ccff";
  expect(recordMatterControl(missing, { kind: "take" }, opts)).toBeUndefined();
  expect(
    recordMatterControl(
      ID,
      { kind: "take" },
      { file: join(dirs[0] ?? "", "missing.jsonl") }
    )
  ).toBeUndefined();
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      goal: "Repair another roof",
      kind: "opened",
      matterId: missing,
      origin: "ask",
      people: [],
      primary: REF,
      projects: [],
    },
    opts
  );
  appendMatterEvent(
    { at: AT, by: "owner", into: missing, kind: "merged_into", matterId: ID },
    opts
  );
  expect(recordMatterControl(ID, { kind: "take" }, opts)).toBeUndefined();
});

test("reopen rejects his rule id but not the evidence refs of his own close", () => {
  const opts = setup();
  const instruction = "ins_00000000cc01";
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      ending: "dropped",
      kind: "closed",
      matterId: ID,
      refs: [REF, { at: AT, ref: instruction }],
    },
    opts
  );
  const reopened = recordMatterControl(ID, { kind: "reopen" }, opts);
  expect(reopened?.now.rejectedClosures).toStrictEqual([instruction]);
  expect(reopened?.now.rejectedClosures).not.toContain(REF.ref);
});

// Regression case: step-owner-ref-only. A carried step cites its raising line after its own record.
test("step-owner-ref-only: endings and Undo match the owning step, never a sibling's raising evidence", () => {
  const opts = setup();
  const own = { at: AT, ref: "obs_00000000cc01" };
  for (const refs of [[own, REF], [REF]]) {
    appendMatterEvent(
      {
        at: AT,
        by: "owner",
        kind: "step",
        matterId: ID,
        owes: "owner",
        refs,
        stepKind: "promise",
        text: "A step",
      },
      opts
    );
  }
  const ended = endMatterSteps(ID, [REF.ref], false, opts);
  expect(ended?.now.steps.map((s) => s.ending)).toStrictEqual([
    undefined,
    "done",
  ]);
  const anchor = ended?.eventId ?? "";
  expect(
    restoreMatter(ID, anchor, [REF.ref], opts)?.steps.every((s) => !s.ending)
  ).toBe(true);
  endStepsOnRecords([{ at: AT, dropped: false, ref: REF.ref }], {
    ...opts,
    by: "owner",
  });
  const now = readMatterById(ID, undefined, opts.file);
  expect(now?.steps.map((s) => s.ending)).toStrictEqual([undefined, "done"]);
});

test("later-watch-fallback: the Later reader uses the same watch deadline as the writer", async () => {
  const opts = setup();
  const now = readMatterById(ID, undefined, opts.file);
  if (!now) {
    throw new Error("missing matter");
  }
  const until = "2026-12-02T09:00:00Z";
  const index = await import("./matter-index-reads");
  const read = spyOn(index, "readOpenMatters").mockReturnValue([
    {
      ...now,
      deferredAt: AT,
      watch: { ends: false, expects: "reply", since: AT, triggers: [], until },
    },
  ]);
  try {
    expect(readLaterUntil(new Date(AT))(`move:${ID}`)).toBe(until);
  } finally {
    read.mockRestore();
  }
});

// Regression case: every-ending-writes-step-ended, matter-log-closes-when-steps-retire
test("every-ending-writes-step-ended & matter-log-closes-when-steps-retire: ending the last step writes step_ended with proofRef and fold-closes immediately", () => {
  const opts = setup();
  const stepRef = { at: AT, ref: "obs_00000000ee01" };
  appendMatterEvent(
    {
      at: AT,
      by: "owner",
      kind: "step",
      matterId: ID,
      owes: "owner",
      refs: [stepRef],
      stepKind: "to_do",
      text: "Pay the electricity bill",
    },
    opts
  );
  appendMatterEvent(
    {
      at: AT,
      by: "model",
      kind: "watch",
      matterId: ID,
      watch: {
        ends: false,
        expects: "Receipt",
        triggers: [{ person: "person:p-one" }],
      },
    },
    opts
  );
  // Supersession ending cites the replacing observation's unit as proofRef, so fold-close closes the matter and drops its watch.
  const closed = endStepsOnRecords(
    [
      {
        at: "2026-12-02T10:00:00Z",
        dropped: false,
        proofRef: "unit_00000000ee02",
        ref: stepRef.ref,
      },
    ],
    { ...opts, by: "code" }
  );
  expect(closed).toStrictEqual([ID]);
  const now = readMatterById(ID, undefined, opts.file);
  expect(now?.lifecycle).toBe("closed");
  expect(now?.watch).toBeUndefined();
});
describe("code endings (finding 11c)", () => {
  it("matter-step-ending-derived-proof-counts: a code ending resting only on a derived record is drafted and the fold refuses it; a raw proof ends the step", () => {
    const opts = setup();
    const stepRef = { at: AT, ref: "obs_00000000ee11" };
    appendMatterEvent(
      {
        at: AT,
        by: "owner",
        kind: "step",
        matterId: ID,
        owes: "owner",
        refs: [stepRef],
        stepKind: "to_do",
        text: "Book the plumber",
      },
      opts
    );
    const at = "2026-12-02T10:00:00Z";
    const bytes = (): number => Bun.file(opts.file).size;
    const before = bytes();
    expect(
      endStepsOnRecords([{ at, dropped: false, ref: stepRef.ref }], {
        ...opts,
        by: "code",
      })
    ).toStrictEqual([]);
    expect(bytes()).toBe(before);
    expect(
      endStepsOnRecords(
        [
          {
            at,
            dropped: false,
            proofRef: "unit_00000000ee12",
            ref: stepRef.ref,
          },
        ],
        { ...opts, by: "code" }
      )
    ).toStrictEqual([ID]);
    expect(readMatterById(ID, undefined, opts.file)?.steps[0]?.ending).toBe(
      "done"
    );
  });
});
