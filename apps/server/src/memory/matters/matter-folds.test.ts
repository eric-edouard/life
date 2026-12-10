import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MatterNow } from "../../records/matter-event";
import { MatterUpsert } from "../../records/matter-version";
import { unit } from "../../test-data/record-fixtures";
import { seedMatters } from "../../test-data/test-matters";
import { laterMatterOf, laterUntilOf } from "../decisions/card-later";
import { deletionsOf, NO_DELETIONS } from "../deletions";
import { matterConfirmedUnitIds } from "../extract";
import { CORRECTIONS, MATTER_LOG, recordCorrection } from "../memory-files";
import type { Built } from "../units";
import {
  appendMatterEvent,
  isClosingMatter,
  isOpenMatter,
  projectMatterLog,
} from "./matter-events";
import { isOwnerHoldingOf, readOpenMatterHolders } from "./matter-folds";
import {
  readMatterByIdIndexed,
  readMattersSinceIndexed,
  readMergedInto,
  readOpenMattersIndexed,
} from "./matter-index-reads";
import { applyUpsert } from "./matter-state";
import { readMattersNow } from "./matter-store";

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-folds-"));
  dirs.push(dir);
  return join(dir, "matter-log.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

// A matter merged into another (`merged_into`): what was keyed to its id holds on the matter it went into.

const POLICY = "abcdef0123456789";
const FOLD_AT = "2026-12-04T09:00:00.000Z";

/** A made-up open matter: one source, one step, its own person. */
const matterOf = (
  n: number,
  extra: Partial<typeof MatterUpsert._input> = {}
) => {
  const r = applyUpsert(
    undefined,
    MatterUpsert.parse({
      evidence: "strong",
      goal: `Service ${n} is paid`,
      impact: n === 2 ? "high" : "low",
      matterKey: `service-${n}`,
      people: [`person:p${n}`],
      sources: [{ at: `2026-12-0${n}T08:00:00Z`, sourceRef: `msg:mail|m${n}` }],
      steps: [{ kind: "to_do", ref: `obs_00000000000${n}` }],
      title: `Pay service ${n}`,
      ...extra,
    }),
    { at: `2026-12-0${n}T09:00:00Z`, policyHash: POLICY }
  );
  if (!r.ok) {
    throw new Error("expected a matter");
  }
  return r.matter;
};

const deleted = (refs: string[]) =>
  deletionsOf([
    {
      at: "2026-12-05T00:00:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "remove",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

/** Three matters, the second merged into the first, in the log at `file`. */
function folded(file: string) {
  const [a, b, c] = [matterOf(1), matterOf(2), matterOf(3)];
  seedMatters([a, b, c], file);
  appendMatterEvent(
    {
      at: FOLD_AT,
      by: "code",
      into: a.id,
      kind: "merged_into",
      matterId: b.id,
    },
    { file }
  );
  return { a, b, c };
}

test("a merged matter reads as gone, and its id as the matter it went into", () => {
  const file = tempFile();
  const { a, b, c } = folded(file);
  const live = readMattersNow(NO_DELETIONS, undefined, file);
  expect(live.map((m) => m.id)).toEqual([a.id, c.id]);
  expect(readMergedInto(NO_DELETIONS, file)(b.id)).toBe(a.id);
  expect(readMergedInto(NO_DELETIONS, file)(c.id)).toBe(c.id);
});

test("deleting the survivor hides what went into it", () => {
  const file = tempFile();
  const { a, b } = folded(file);
  const gone = readMattersNow(deleted([a.id]), undefined, file);
  expect(gone.some((m) => m.id === a.id || m.id === b.id)).toBe(false);
});

test("his Later on a matter merged since holds on the matter it went into, even read before the merge in one process", async () => {
  try {
    const [a, b] = [matterOf(1), matterOf(2)];
    await recordCorrection({
      kind: "deferred",
      ref: `move:${b.id}/obs_000000000002`,
      until: "2099-01-01T00:00:00.000Z",
    });
    expect(laterUntilOf(`move:${b.id}/obs_000000000002`)).toBeDefined();
    folded(MATTER_LOG);
    expect(laterUntilOf(`move:${a.id}/obs_000000000002`)).toBeDefined();
  } finally {
    rmSync(CORRECTIONS, { force: true });
    rmSync(MATTER_LOG, { force: true });
  }
});

test("his Later on a new matter check, from before its line named a matter, holds the matter it was folded into", () => {
  const foldedInto = new Map([["matter_aaaaaaaaaaaa", "matter_bbbbbbbbbbbb"]]);
  const matterNow = <T extends string | undefined>(id: T) =>
    (foldedInto.get(id ?? "") ?? id) as T;
  expect(laterMatterOf("matter_aaaaaaaaaaaa", matterNow)).toBe(
    "matter_bbbbbbbbbbbb"
  );
  expect(laterMatterOf("matter_cccccccccccc", matterNow)).toBe(
    "matter_cccccccccccc"
  );
});

test("one-open-rule-everywhere: open, closing, closed and merged matters agree across predicates and index readers", () => {
  const file = tempFile();
  const [openM, closingM, closedM, mergedM] = [
    matterOf(1),
    matterOf(2),
    matterOf(3),
    matterOf(4),
  ];
  seedMatters([openM, closingM, closedM, mergedM], file);
  appendMatterEvent(
    {
      action: "take",
      at: "2026-12-05T09:00:00.000Z",
      by: "owner",
      kind: "control",
      matterId: openM.id,
    },
    { file }
  );
  appendMatterEvent(
    {
      at: "2026-12-05T09:01:00.000Z",
      by: "code",
      kind: "closing",
      matterId: closingM.id,
      refs: [{ at: "2026-12-05T08:50:00.000Z", ref: "msg:mail|m2-close" }],
    },
    { file }
  );
  appendMatterEvent(
    {
      at: "2026-12-05T09:02:00.000Z",
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: closedM.id,
      refs: [],
    },
    { file }
  );
  appendMatterEvent(
    {
      at: "2026-12-05T09:03:00.000Z",
      by: "code",
      into: openM.id,
      kind: "merged_into",
      matterId: mergedM.id,
    },
    { file }
  );

  const byId = (id: string) => readMatterByIdIndexed(id, NO_DELETIONS, file);
  const [openNow, closingNow, closedNow, mergedNow] = [
    byId(openM.id),
    byId(closingM.id),
    byId(closedM.id),
    byId(mergedM.id),
  ];
  expect(openNow && isOpenMatter(openNow)).toBe(true);
  expect(openNow && isClosingMatter(openNow)).toBe(false);
  expect(closingNow && isOpenMatter(closingNow)).toBe(false);
  expect(closingNow && isClosingMatter(closingNow)).toBe(true);
  expect(closedNow && isOpenMatter(closedNow)).toBe(false);
  expect(closedNow && isClosingMatter(closedNow)).toBe(false);
  expect(mergedNow && isOpenMatter(mergedNow)).toBe(false);
  expect(mergedNow && isClosingMatter(mergedNow)).toBe(false);

  const indexed = readOpenMattersIndexed(NO_DELETIONS, file);
  expect(indexed.map((m) => m.id).toSorted()).toEqual(
    [openM.id, closingM.id].toSorted()
  );
  const holders = readOpenMatterHolders(file);
  expect([...holders.keys()]).toEqual([openM.id]);

  const mergedInto = readMergedInto(NO_DELETIONS, file);
  expect(mergedInto(mergedM.id)).toBe(openM.id);
  const isHolding = isOwnerHoldingOf(indexed, mergedInto);
  expect(isHolding(openM.id)).toBe(true);
  expect(isHolding(mergedM.id)).toBe(true);
  expect(isHolding(closingM.id)).toBe(false);
  expect(isHolding(closedM.id)).toBe(false);
});

test("done-matter-still-confirms-units: open, closing, and closed-done matters confirm their units through readMattersSinceIndexed; dropped and merged do not", () => {
  const file = tempFile();
  const index = `${file}.sqlite`;
  const M_OPEN = "matter_0000000000b1";
  const M_CLOSING = "matter_0000000000b2";
  const M_DONE = "matter_0000000000b3";
  const M_DROPPED = "matter_0000000000b4";
  const M_MERGED = "matter_0000000000b5";
  const openAt = "2026-10-15T10:00:00.000Z";
  const closeAt = "2026-10-15T11:00:00.000Z";
  const open = (matterId: string, msgId: string) =>
    appendMatterEvent(
      {
        at: openAt,
        by: "code",
        goal: `Handle ${msgId}`,
        kind: "opened",
        matterId,
        origin: "inferred",
        people: [],
        primary: {
          at: openAt,
          channel: "whatsapp",
          ref: `msg:whatsapp|${msgId}`,
        },
        projects: [],
      },
      { d: NO_DELETIONS, file }
    );
  open(M_OPEN, "m-open");
  open(M_CLOSING, "m-closing");
  open(M_DONE, "m-done");
  open(M_DROPPED, "m-dropped");
  open(M_MERGED, "m-merged");
  appendMatterEvent(
    {
      at: closeAt,
      by: "code",
      kind: "closing",
      matterId: M_CLOSING,
      refs: [{ at: closeAt, ref: "msg:whatsapp|m-closing-end" }],
    },
    { d: NO_DELETIONS, file }
  );
  appendMatterEvent(
    {
      at: closeAt,
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: M_DONE,
      refs: [],
    },
    { d: NO_DELETIONS, file }
  );
  appendMatterEvent(
    {
      at: closeAt,
      by: "owner",
      ending: "dropped",
      kind: "closed",
      matterId: M_DROPPED,
      refs: [],
    },
    { d: NO_DELETIONS, file }
  );
  appendMatterEvent(
    {
      at: closeAt,
      by: "code",
      into: M_OPEN,
      kind: "merged_into",
      matterId: M_MERGED,
    },
    { d: NO_DELETIONS, file }
  );
  const unmerged = readMattersSinceIndexed(
    Date.parse(openAt),
    NO_DELETIONS,
    file,
    index
  );
  expect(unmerged.map((m) => m.id)).toEqual([M_OPEN, M_CLOSING, M_DONE]);
  const builtOf = (id: string, msgId: string): Built => ({
    messages: [
      {
        at: openAt,
        fromMe: false,
        id: msgId,
        sender: "person:sam",
        text: msgId,
      },
    ],
    text: "",
    unit: unit({ date: "2026-10-15", id, source: "whatsapp" }),
  });
  const U_OPEN = "unit_000000000011";
  const U_CLOSING = "unit_000000000012";
  const U_DONE = "unit_000000000013";
  const U_DROPPED = "unit_000000000014";
  const U_MERGED = "unit_000000000015";
  const confirmed = matterConfirmedUnitIds(
    [
      builtOf(U_OPEN, "m-open"),
      builtOf(U_CLOSING, "m-closing"),
      builtOf(U_DONE, "m-done"),
      builtOf(U_DROPPED, "m-dropped"),
      builtOf(U_MERGED, "m-merged"),
    ],
    unmerged
  );
  expect([...confirmed].sort()).toEqual([U_OPEN, U_CLOSING, U_DONE]);
  expect(
    matterConfirmedUnitIds(
      [
        builtOf(U_OPEN, "m-open"),
        builtOf(U_CLOSING, "m-closing"),
        builtOf(U_DONE, "m-done"),
        builtOf(U_DROPPED, "m-dropped"),
        builtOf(U_MERGED, "m-merged"),
      ],
      projectMatterLog(NO_DELETIONS, undefined, file).matters
    )
  ).toEqual(confirmed);
});

test("step-second-ref-confirms-nothing: a unit cited only by a step's second ref is not confirmed, as before the index", () => {
  const at = "2026-10-15T10:00:00Z";
  const chat: Built = {
    messages: [
      { at, fromMe: false, id: "m-second", sender: "person:sam", text: "Ok" },
    ],
    text: "",
    unit: unit({
      date: "2026-10-15",
      id: "unit_000000000009",
      source: "whatsapp",
    }),
  };
  const matter: MatterNow = {
    control: "life",
    goal: "Follow up",
    id: "matter_0000000000c1",
    lastEventAt: at,
    lifecycle: "open",
    origin: "inferred",
    people: [],
    primary: { at, channel: "whatsapp", ref: "msg:whatsapp|m-elsewhere" },
    projects: [],
    revision: 1,
    splitInto: [],
    steps: [
      {
        id: "step_1",
        kind: "to_do",
        owes: "owner",
        refs: [
          { at, ref: "obs_000000000001" },
          { at, ref: "msg:whatsapp|m-second" },
        ],
      },
    ],
  };
  expect([...matterConfirmedUnitIds([chat], [matter])]).toEqual([]);
});

// Regression case: matter-index-extract-window
test("matter-index-extract-window: closed voice and unit sources confirm the same window as a full fold", () => {
  const file = tempFile();
  const at = "2026-12-01T12:15:00Z";
  const voice: Built = {
    messages: [],
    text: "",
    unit: unit({
      date: "2026-12-01",
      end: "2026-12-01T12:30:00Z",
      id: "unit_0000000000c1",
      source: "voice",
      start: "2026-12-01T12:00:00Z",
    }),
  };
  const note: Built = {
    messages: [],
    text: "",
    unit: unit({
      date: "2026-12-01",
      end: at,
      id: "unit_0000000000c2",
      source: "notes",
      start: at,
    }),
  };
  const inputs = [voice, note];
  for (const [matterId, channel, ref] of [
    ["matter_0000000000c1", "voice", `recording:3@${at}`],
    ["matter_0000000000c2", "notes", note.unit.id],
  ] as const) {
    appendMatterEvent(
      {
        at,
        by: "owner",
        goal: "Confirm appointment",
        kind: "opened",
        matterId,
        origin: "ask",
        people: [],
        primary: { at, channel, ref },
        projects: [],
      },
      { d: NO_DELETIONS, file }
    );
    appendMatterEvent(
      {
        at: "2026-12-02T00:00:00Z",
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId,
        refs: [],
      },
      { d: NO_DELETIONS, file }
    );
  }
  const bounded = readMattersSinceIndexed(
    Date.parse(voice.unit.start),
    NO_DELETIONS,
    file
  );
  const confirmed = matterConfirmedUnitIds(inputs, bounded);
  expect([...confirmed].sort()).toEqual(inputs.map((b) => b.unit.id));
  expect(confirmed).toEqual(
    matterConfirmedUnitIds(
      inputs,
      projectMatterLog(NO_DELETIONS, undefined, file).matters
    )
  );
});
