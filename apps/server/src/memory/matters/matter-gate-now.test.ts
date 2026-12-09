import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { MatterEvent, type MatterNow } from "../../records/matter-event";
import { inputs } from "../../test-data/decisions-test-inputs";
import { snapshotOfFixture } from "../../test-data/test-matters";
import {
  agentDecisionOf,
  decisionInstructionsOf,
} from "../decisions/decision-problems";
import { decisionsOf } from "../decisions/decisions";
import { NO_DELETIONS } from "../deletions";
import { INSTRUCTIONS, recordInstruction } from "../instructions";
import { MATTER_LOG } from "../memory-files";
import {
  appendMatterNotified,
  matterGateOf,
  readGateMatters,
  shouldInterrupt,
} from "./matter-delivery";
import { readMatterLog } from "./matter-events";
import { matterSubjectOf, subjectOfMatter } from "./matter-filter";
import {
  readHiddenClosuresIndexed,
  readMatterByIdIndexed,
} from "./matter-index";
import { markOffered } from "./matter-snapshot-attention";
import { sourceVersionsOf, sourceVersionsOfMatter } from "./matter-state";
import { appendMatter, markOfferedForInbox } from "./matter-store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});
const A = "matter_000000000a01";
const B = "matter_000000000b01";
const C = "matter_000000000c01";
const AT = "2026-12-01T10:00:00.000Z";
const CLOSE = "2026-12-02T10:00:00.000Z";
const NOW = "2026-12-03T10:00:00.000Z";
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "life-gate-now-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  let n = 0;
  const add = (draft: object) => {
    n += 1;
    return appendJsonl(file, MatterEvent, [
      MatterEvent.parse({
        at: AT,
        by: "owner",
        id: `mev_${n.toString(16).padStart(12, "0")}`,
        ...draft,
      }),
    ]);
  };
  const open = (id: string, extra: object = {}) =>
    add({
      delivery: "offer",
      evidence: "strong",
      goal: "Answer the repair shop",
      impact: "medium",
      kind: "opened",
      materialChange: "none",
      matterId: id,
      origin: "ask",
      people: ["person:old"],
      primary: { at: AT, channel: "gmail", ref: `msg:gmail|${id}` },
      projects: [],
      title: "Repair",
      ...extra,
    });
  const current = (id = A) => {
    const m = readMatterByIdIndexed(id, NO_DELETIONS, file);
    if (!m) {
      throw new Error("missing fixture matter");
    }
    return m;
  };
  return { add, current, dir, file, open };
}

test("matter-gate-hidden-closure-indexed: genuine deletion, merely merged, merged and deleted, busy fallback and caller people resolution", () => {
  const s = setup();
  s.open(A);
  s.add({
    at: CLOSE,
    ending: "dropped",
    kind: "closed",
    matterId: A,
    refs: [],
  });
  s.open(B, { at: NOW });
  const d = { ...NO_DELETIONS, refs: new Set([`msg:gmail|${A}`]) };
  const closures = readHiddenClosuresIndexed(d, s.file);
  expect(closures).toEqual([
    {
      channels: ["gmail"],
      closedAt: Date.parse(CLOSE),
      id: A,
      people: ["person:old"],
    },
  ]);
  expect(readGateMatters(d, undefined, s.file)[0]?.delivery).toBe("private");
  const lock = takeOwned(`${s.file}.sqlite.lock`);
  expect(lock).not.toBeNull();
  try {
    expect(readHiddenClosuresIndexed(d, s.file, `${s.file}.sqlite`, 0)).toEqual(
      closures
    );
  } finally {
    releasePath(`${s.file}.sqlite.lock`, lock ?? undefined);
  }
  s.open(C, { at: NOW, people: ["person:new"] });
  expect(
    readGateMatters(d, undefined, s.file).find((m) => m.id === C)?.delivery
  ).toBe("offer");
  expect(
    readGateMatters(
      d,
      (p) => (p === "person:old" ? "person:new" : p),
      s.file
    ).find((m) => m.id === C)?.delivery
  ).toBe("private");
  s.add({ at: NOW, into: B, kind: "merged_into", matterId: A });
  expect(readHiddenClosuresIndexed(NO_DELETIONS, s.file)).toEqual([]);
  expect(readHiddenClosuresIndexed(d, s.file)).toEqual(closures);
  expect(
    readHiddenClosuresIndexed({ ...d, refs: new Set([...d.refs, A]) }, s.file)
  ).toEqual([]);
});

test("gate-reads-matter-now: defaults, lifecycle, controls and interruption are independent of version history", () => {
  const s = setup();
  s.open(A);
  writeFileSync(join(s.dir, "matter-versions.jsonl"), "poisoned\n");
  const m = s.current();
  expect(shouldInterrupt(m, new Date(NOW))).toBe(true);
  expect(matterSubjectOf(m)).toEqual(subjectOfMatter(snapshotOfFixture(m)));
  expect(sourceVersionsOfMatter(m)).toBe(
    sourceVersionsOf(snapshotOfFixture(m).sources)
  );
  expect(shouldInterrupt({ ...m, control: "owner" }, new Date(NOW))).toBe(
    false
  );
  expect(shouldInterrupt({ ...m, lifecycle: "closing" }, new Date(NOW))).toBe(
    false
  );
  expect(matterGateOf({ ...m, delivery: undefined }, new Date(NOW))).toBe(
    "quiet"
  );
  expect(
    matterGateOf(
      { ...m, evidence: undefined, origin: "inferred" },
      new Date(NOW)
    )
  ).toBe("quiet");
  expect(
    matterGateOf({ ...m, snoozedUntil: "2026-12-04T10:00:00Z" }, new Date(NOW))
  ).toBe("hidden");
  expect(sourceVersionsOfMatter(m)).toBe(
    sourceVersionsOfMatter({ ...m, sources: [m.primary] })
  );
});

test("ending-check-unchanged-on-matter-now: old closing without ask, missing source uses title/time fallbacks", () => {
  const s = setup();
  s.open(A);
  s.add({
    at: CLOSE,
    kind: "closing",
    matterId: A,
    refs: [
      { at: AT, quote: "not the source quote", ref: "msg:gmail|completion" },
    ],
  });
  const m = s.current();
  const ending = (matter: MatterNow, deleted = new Set<string>()) =>
    decisionsOf(
      inputs([], { deleted, heldMatter: [matter], matters: [] })
    ).find((d) => d.group === "ending");
  expect(ending(m)).toMatchObject({ ref: A, title: "Repair" });
  expect(ending(m)?.since?.text).toBe("Repair");
  expect(ending(m)?.at).toBe(CLOSE);
  expect(ending(m, new Set([A]))).toBeUndefined();
  expect(ending({ ...m, lifecycle: "open" })).toBeUndefined();
  expect(ending({ ...m, closingRefs: [] })).toBeUndefined();
});

test("matter-delivery-notified-bytes-identical: arrival/inbox lines, stale revision and refused inbox count", () => {
  for (const inbox of [false, true]) {
    const s = setup();
    s.open(A, { nextLook: NOW });
    const baseline = join(s.dir, "baseline.jsonl");
    copyFileSync(s.file, baseline);
    const before = readMatterLog(baseline).length;
    const m = s.current();
    expect(
      appendMatter(markOffered(snapshotOfFixture(m), NOW), baseline, "code")
    ).toBeDefined();
    if (inbox) {
      expect(markOfferedForInbox(new Date(NOW), s.file)).toBe(1);
    } else {
      expect(appendMatterNotified(m, NOW, s.file)).toBe(true);
    }
    const withoutId = ({ id: _id, ...e }: MatterEvent) => e;
    const oldLines = readMatterLog(baseline).slice(before);
    const newLines = readMatterLog(s.file).slice(before);
    // The old carry also materializes absent reading defaults in a revised event; the new mark does not.
    expect(oldLines.map((e) => e.kind)).toEqual(["revised", "notified"]);
    expect(newLines.map((e) => e.kind)).toEqual(["notified"]);
    expect(newLines.map(withoutId)).toEqual(
      oldLines.filter((e) => e.kind === "notified").map(withoutId)
    );
    expect(appendMatterNotified(m, NOW, s.file)).toBe(false);
    expect(markOfferedForInbox(new Date(NOW), s.file, [m])).toBe(0);
    expect(shouldInterrupt(s.current(), new Date(NOW))).toBe(false);
  }
});

test("matter-gate-source-hash-stable: indexed card scopes and repeat refusal preserve primary-first source bytes", () => {
  const s = setup();
  s.open(A);
  copyFileSync(s.file, MATTER_LOG);
  try {
    recordInstruction({
      effect: "quiet",
      said: "Keep this quiet",
      scope: "person:old",
      text: "Keep this quiet",
    });
    expect(
      decisionInstructionsOf({ matter: A }).some((i) => i.effect === "quiet")
    ).toBe(true);
    const ask = {
      ask: "Decide it",
      options: [
        { id: "go", label: "Go" },
        { id: "drop", label: "Drop" },
      ],
      recommended: "go",
      subject: "msg:gmail|question",
    };
    const sourceVersions = sourceVersionsOf(
      snapshotOfFixture(s.current()).sources
    );
    const earlier = [
      { ...ask, at: AT, matter: A, sourceVersions, state: "lapsed" },
    ] as Parameters<typeof agentDecisionOf>[1];
    const result = agentDecisionOf(ask, earlier, { matter: A });
    expect(result.sourceVersions).toBe(sourceVersions);
    expect(result.problem).toContain("none of its sources changed");
  } finally {
    rmSync(MATTER_LOG, { force: true });
    rmSync(INSTRUCTIONS, { force: true });
  }
});

test("matter-gate-index-cost: ten years of closed matters leave one warm gate candidate", () => {
  const s = setup();
  s.open(A);
  s.add({
    at: CLOSE,
    ending: "dropped",
    kind: "closed",
    matterId: A,
    refs: [],
  });
  for (let day = 0; day < 3650; day += 1) {
    const id = `matter_${(day + 4096).toString(16).padStart(12, "0")}`;
    const at = new Date(Date.UTC(2016, 0, 1) + day * 86_400_000).toISOString();
    s.open(id, { at });
    s.add({ at, ending: "dropped", kind: "closed", matterId: id, refs: [] });
  }
  s.open(B, { at: NOW });
  const d = { ...NO_DELETIONS, refs: new Set([`msg:gmail|${A}`]) };
  const start = performance.now();
  expect(readGateMatters(d, undefined, s.file).map((m) => m.id)).toEqual([B]);
  const rebuildMs = performance.now() - start;
  const warm = performance.now();
  expect(readGateMatters(d, undefined, s.file).map((m) => m.id)).toEqual([B]);
  const warmMs = performance.now() - warm;
  const db = new Database(`${s.file}.sqlite`, { readonly: true });
  try {
    const counts = db
      .query<{ matters: number; closures: number; bytes: number }, []>(
        "select (select count(*) from matters) as matters, (select count(*) from hidden_closures) as closures, (select sum(length(matter_json)) from matters) as bytes"
      )
      .get();
    expect(counts?.matters).toBe(3651);
    expect(counts?.closures).toBe(1);
    console.info(
      "matter-gate-index-cost",
      JSON.stringify({ ...counts, events: 7303, rebuildMs, warmMs })
    );
  } finally {
    db.close();
  }
});
