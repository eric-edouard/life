import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLaterUntil } from "../decisions/card-later";
import {
  endMatterSteps,
  endStepsOnRecords,
  recordMatterControl,
  restoreMatter,
} from "./matter-controls";
import { hasChangedSinceShown, readMatterDeliveries } from "./matter-delivery";
import { appendMatterEvent, stepOfRef } from "./matter-events";
import {
  readMatterByIdIndexed,
  readMatterWithEventsIndexed,
} from "./matter-index-reads";
import { matterOfNow } from "./matter-legacy";
import {
  nextLookOfMatter,
  recheckOf,
  sourceVersionsOf,
  sourceVersionsOfMatter,
} from "./matter-state";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});
const ID = "matter_00000000cc01";
const AT = "2026-12-01T09:00:00Z";
const REF = { at: AT, ref: "msg:gmail|controls-primary" };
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
  const before = readMatterByIdIndexed(ID, undefined, opts.file);
  if (!before) {
    throw new Error("expected matter");
  }
  expect(sourceVersionsOfMatter(before)).toBe(
    sourceVersionsOf(matterOfNow(before).sources)
  );
  const result = recordMatterControl(
    ID,
    { kind: "defer" },
    { ...opts, now: new Date("2026-12-02T10:00:00Z") }
  );
  if (!result) {
    throw new Error("expected defer");
  }
  const delivered = readMatterDeliveries(opts.file)[ID];
  expect(delivered?.deadline).toBeNull();
  expect(delivered?.versions).toBe(
    sourceVersionsOf(matterOfNow(result.now).sources)
  );
  expect(hasChangedSinceShown({ ...result.now, delivered })).toBe(false);
  expect(nextLookOfMatter(result.now)).toBe(recheckOf(matterOfNow(result.now)));
});

test("reopen-rejects-completed-and-pending-refs: Life's close refs and pending refs are rejected, owner close refs are not", () => {
  for (const kind of ["closed", "closing"] as const) {
    for (const by of ["code", "owner"] as const) {
      const opts = setup();
      const proof = { at: "2026-12-02T09:00:00Z", ref: "msg:gmail|completion" };
      appendMatterEvent(
        {
          at: proof.at,
          by,
          kind,
          matterId: ID,
          refs: [proof],
          ...(kind === "closed" ? { ending: "done" as const } : {}),
        } as Parameters<typeof appendMatterEvent>[0],
        { ...opts }
      );
      const reopened = recordMatterControl(
        ID,
        { kind: "reopen" },
        { ...opts, now: new Date("2026-12-03T09:00:00Z") }
      );
      expect(reopened?.now.rejectedClosures ?? []).toEqual(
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
  const before = readMatterByIdIndexed(ID, undefined, opts.file);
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
  const count = readMatterWithEventsIndexed(ID, undefined, opts.file)?.events
    ?.length;
  expect(count).toBe(4);
  expect(recordMatterControl(ID, { kind: "reopen" }, opts)?.isWritten).toBe(
    false
  );
  expect(
    readMatterByIdIndexed(ID, undefined, opts.file)?.steps[0]?.ending
  ).toBe("done");
  expect(
    readMatterWithEventsIndexed(ID, undefined, opts.file)?.events
  ).toHaveLength(count ?? 0);
  endMatterSteps(ID, [step, "msg:gmail|third"], false, opts);
  const full = recordMatterControl(ID, { kind: "reopen" }, opts);
  expect(full?.now.steps.every((s) => !s.ending)).toBe(true);
  expect(
    readMatterWithEventsIndexed(ID, undefined, opts.file)
      ?.events?.slice(-2)
      .every((e) => e.kind === "step_reopened" && !e.undoes)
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
  expect(reopened?.now.rejectedClosures).toEqual([instruction]);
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
  expect(ended?.now.steps.map((s) => s.ending)).toEqual([undefined, "done"]);
  const anchor = ended?.eventId ?? "";
  expect(
    restoreMatter(ID, anchor, [REF.ref], opts)?.steps.every((s) => !s.ending)
  ).toBe(true);
  endStepsOnRecords([{ at: AT, dropped: false, ref: REF.ref }], {
    ...opts,
    by: "owner",
  });
  const now = readMatterByIdIndexed(ID, undefined, opts.file);
  expect(now?.steps.map((s) => s.ending)).toEqual([undefined, "done"]);
});

test("later-watch-fallback: the Later reader uses the same watch deadline as the writer", async () => {
  const opts = setup();
  const now = readMatterByIdIndexed(ID, undefined, opts.file);
  const until = "2026-12-02T09:00:00Z";
  const index = await import("./matter-index-reads");
  const read = spyOn(index, "readOpenMattersIndexed").mockReturnValue([
    { ...now, deferredAt: AT, watch: { until } } as never,
  ]);
  try {
    expect(readLaterUntil(new Date(AT))(`move:${ID}`)).toBe(until);
  } finally {
    read.mockRestore();
  }
});
