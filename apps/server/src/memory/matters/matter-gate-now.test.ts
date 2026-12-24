import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import type { MatterNow } from "../../records/matter-event";
import { MatterEvent } from "../../records/matter-event";
import { inputs } from "../../test-data/owner-requests-test-inputs";
import { NO_DELETIONS } from "../corrections/deletions";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import {
  agentRequestOf,
  requestInstructionsOf,
} from "../owner-requests/owner-request-problems";
import { MATTER_LOG } from "../store/memory-paths";
import { appendOwnerInstruction } from "./apply-instruction";
import { INSTRUCTIONS } from "./instructions";
import { recordMatterControl } from "./matter-controls";
import type { GateMatter } from "./matter-delivery";
import {
  deliveriesFileOf,
  matterGateOf,
  readGateMatters,
  readMatterDeliveries,
  recordShownWithoutAgents,
  recordMatterDelivered,
  shouldInterrupt,
  sourceVersionsOfMatter,
} from "./matter-delivery";
import { readHiddenClosures, readMatterById } from "./matter-index-reads";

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
function setup(initMarks = true) {
  const dir = mkdtempSync(join(tmpdir(), "life-gate-now-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  if (initMarks) {
    writeJson(deliveriesFileOf(file), {});
  }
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
    const m = readMatterById(id, NO_DELETIONS, file);
    if (!m) {
      throw new Error("missing fixture matter");
    }
    return m;
  };
  return { add, current, dir, file, open };
}

// Re-homed cases: attention-hidden-close-pings-again, attention-private-mark-stored.
test("matter-gate-hidden-closure-indexed: attention-hidden-close-pings-again, attention-private-mark-stored, busy fallback and caller people resolution", () => {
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
  const closures = readHiddenClosures(d, s.file);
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
    expect(readHiddenClosures(d, s.file, `${s.file}.sqlite`, 0)).toEqual(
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
  expect(readHiddenClosures(NO_DELETIONS, s.file)).toEqual([]);
  expect(readHiddenClosures(d, s.file)).toEqual(closures);
  expect(
    readHiddenClosures({ ...d, refs: new Set([...d.refs, A]) }, s.file)
  ).toEqual([]);
});

test("gate-reads-matter-now: defaults, lifecycle, controls and interruption are independent of version history", () => {
  const s = setup();
  s.open(A);
  writeFileSync(join(s.dir, "matter-versions.jsonl"), "poisoned\n");
  const m: GateMatter = { ...s.current(), delivered: undefined };
  expect(shouldInterrupt(m, new Date(NOW))).toBe(true);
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
    requestsForOwnerOf(
      inputs([], { deleted, heldMatter: [matter], matters: [] })
    ).find((d) => d.group === "ending");
  expect(ending(m)).toMatchObject({ ref: A, title: "Repair" });
  expect(ending(m)?.since?.text).toBe("Repair");
  expect(ending(m)?.at).toBe(CLOSE);
  expect(ending(m, new Set([A]))).toBeUndefined();
  expect(ending({ ...m, lifecycle: "open" })).toBeUndefined();
  expect(ending({ ...m, closingRefs: [] })).toBeUndefined();
});

// Regression case: delivery-mark-outside-memory (#2881, PR 1): marking delivered writes derived state, never the log.
test("delivery-mark-outside-memory: recording delivery leaves matter-log.jsonl untouched and prunes closed marks", () => {
  const s = setup();
  s.open(A);
  const before = readFileSync(s.file, "utf8");
  expect(recordShownWithoutAgents(new Date(NOW), s.file)).toBe(1);
  expect(readFileSync(s.file, "utf8")).toBe(before);
  expect(readMatterDeliveries(s.file)?.[A]).toEqual({
    at: NOW,
    deadline: null,
    versions: sourceVersionsOfMatter(s.current(A)),
  });
  expect(recordShownWithoutAgents(new Date(NOW), s.file)).toBe(0);
  // A closed matter's mark goes with the next write: a reopen would count it as none anyway.
  s.add({ at: CLOSE, ending: "done", kind: "closed", matterId: A, refs: [] });
  s.open(B);
  recordMatterDelivered([s.current(B)], NOW, s.file);
  expect(Object.keys(readMatterDeliveries(s.file) ?? {})).toEqual([B]);
});

// Regression case: missing-marks-file-baselines-now (#2881, PR 1): wiping derived/ never re-pushes open matters en masse.
test("missing-marks-file-baselines-now: missing marks file baselines open matters at now, then new opens push normally", () => {
  const s = setup(false);
  s.open(A);
  s.open(B);
  expect(readMatterDeliveries(s.file)).toBeUndefined();
  const gated = readGateMatters(NO_DELETIONS, undefined, s.file, {
    now: new Date(NOW),
  });
  expect(gated.every((m) => !shouldInterrupt(m, new Date(NOW)))).toBe(true);
  expect(recordShownWithoutAgents(new Date(NOW), s.file)).toBe(0);
  expect(Object.keys(readMatterDeliveries(s.file) ?? {}).toSorted()).toEqual([
    A,
    B,
  ]);
  // A new matter opened after the baseline has no mark and pushes once.
  s.open(C, { at: NOW });
  expect(recordShownWithoutAgents(new Date(NOW), s.file)).toBe(1);
  expect(recordShownWithoutAgents(new Date(NOW), s.file)).toBe(0);
});

// Regression case: snooze-and-later-consumed-by-mark (#2881, PR 1): the gate spends his snooze and Later against marks.
test("snooze-and-later-consumed-by-mark: a snoozed or Later matter re-pushes once and only once after its time", () => {
  const s = setup();
  const at = (h: number) => new Date(Date.parse(AT) + h * 3_600_000);
  const pushes = (when: Date) => recordShownWithoutAgents(when, s.file);
  s.open(A);
  s.open(B);
  expect(pushes(at(1))).toBe(2);
  // His snooze until hour 5: nothing before it, one push after it, then nothing.
  s.add({
    action: "snooze",
    at: at(2).toISOString(),
    kind: "control",
    matterId: A,
    until: at(5).toISOString(),
  });
  expect(pushes(at(3))).toBe(0);
  expect(pushes(at(6))).toBe(1);
  expect(pushes(at(7))).toBe(0);
  // His Later: its baseline mark hides it until new evidence, which pushes once, then nothing.
  expect(
    recordMatterControl(B, { kind: "defer" }, { file: s.file, now: at(8) })
      ?.isWritten
  ).toBe(true);
  expect(readMatterDeliveries(s.file)?.[B]?.at).toBe(at(8).toISOString());
  expect(pushes(at(9))).toBe(0);
  s.add({
    at: at(10).toISOString(),
    by: "code",
    kind: "revised",
    materialChange: "new_option",
    matterId: B,
    refs: [
      { at: at(10).toISOString(), channel: "gmail", ref: "msg:gmail|new" },
    ],
  });
  expect(pushes(at(11))).toBe(1);
  expect(pushes(at(12))).toBe(0);
  expect(s.current(B).deferredAt).toBe(at(8).toISOString());
  // His reopen: a mark older than it counts as none, so it is shown afresh once.
  s.add({
    at: at(13).toISOString(),
    ending: "done",
    kind: "closed",
    matterId: A,
    refs: [],
  });
  s.add({ at: at(14).toISOString(), kind: "reopened", matterId: A, refs: [] });
  expect(pushes(at(15))).toBe(1);
  expect(pushes(at(16))).toBe(0);
});

test("matter-gate-source-hash-stable: indexed card scopes and repeat refusal preserve primary-first source bytes", () => {
  const s = setup();
  s.open(A);
  copyFileSync(s.file, MATTER_LOG);
  try {
    appendOwnerInstruction({
      effect: "quiet",
      said: "Keep this quiet",
      scope: "person:old",
      text: "Keep this quiet",
    });
    expect(
      requestInstructionsOf({ matter: A }).some(
        (i) => i.effect.kind === "quiet"
      )
    ).toBe(true);
    const ask = {
      ask: "Decide it",
      options: [
        { id: "go", label: "Go" },
        { id: "drop", label: "Drop" },
      ],
      push: "none",
      recommended: "go",
      subject: "msg:gmail|question",
    };
    const sourceVersions = sourceVersionsOfMatter(s.current());
    const earlier = [
      {
        ...ask,
        answer: {
          at: AT,
          id: "ans_drop",
          kind: "answered" as const,
          options: ["drop"],
          schemaVersion: 3 as const,
          via: "session" as const,
        },
        at: AT,
        matter: A,
        options: [{ icon: "drop", id: "drop", label: "Drop" }],
        sourceVersions,
      },
    ] as Parameters<typeof agentRequestOf>[1];
    const result = agentRequestOf(ask, earlier, { matter: A });
    expect(result.sourceVersions).toBe(sourceVersions);
    // His Drop holds while the stamped sources are unchanged (his silence alone would refuse nothing).
    expect(result.problem).toContain("he dropped a card on this matter");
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
  expect(readGateMatters(d, undefined, s.file).map((m) => m.id)).toEqual([B]);
  expect(readGateMatters(d, undefined, s.file).map((m) => m.id)).toEqual([B]);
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
      JSON.stringify({ ...counts, events: 7303 })
    );
  } finally {
    db.close();
  }
});
