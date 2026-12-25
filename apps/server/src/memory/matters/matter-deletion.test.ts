import { afterEach, expect, test as it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { RawRef } from "../../records/matter-event";
import { MatterEvent } from "../../records/matter-event";
import { deletionsOf, NO_DELETIONS, refKeyOf } from "../corrections/deletions";
import { copyMatchOf } from "../delete-from-memory";
import { CORRECTIONS } from "../store/memory-paths";
import type { OwnerInstruction } from "./instructions";
import { matterOpsOf } from "./matter-controls";
import {
  eventRefsOf,
  isEventDeleted,
  matterEventsReachedOf,
  projectMatterEvents,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";
import { indexFileOf } from "./matter-index";
import { readUnmergedMatters } from "./matter-index-reads";
import { applyRuleToOpenMatters } from "./rule-matches";

const AT = "2026-12-01T10:00:00Z";
const ID = "matter_0000000000b1";
const KEPT = "msg:gmail|m-quote";
const GONE = "msg:whatsapp|w-plan";
const GONE_STEP = "obs_0000000000b2";
const CLOSE = "msg:whatsapp|w-done";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function storedMatter(primary: RawRef = { at: AT, ref: KEPT }) {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-deletion-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const index = indexFileOf(file);
  let n = 0;
  const write = (event: Record<string, unknown>) => {
    n += 1;
    const e = MatterEvent.parse({
      at: AT,
      by: "owner",
      id: `mev_${n.toString(16).padStart(12, "0")}`,
      matterId: ID,
      ...event,
    });
    appendJsonl(file, MatterEvent, [e]);
    return e;
  };
  write({
    goal: "Fix the roof",
    kind: "opened",
    origin: "ask",
    people: [],
    primary,
    projects: [],
  });
  const kept = { at: AT, ref: KEPT };
  const gone = {
    at: AT,
    channel: "whatsapp",
    quote: "we could start on Monday",
    ref: "w-plan",
  };
  write({ kind: "revised", refs: [kept, gone], title: "Fix the roof" });
  write({
    kind: "step",
    owes: "owner",
    refs: [kept],
    text: "Approve the quote",
  });
  write({
    kind: "step",
    owes: "owner",
    refs: [{ at: AT, ref: GONE_STEP }, gone],
    text: "Confirm the start",
  });
  const read = (d = NO_DELETIONS) => readUnmergedMatters(d, file, index)[0];
  const deletion = (refs: string[], words: string[] = []) => {
    const goneRefs = new Set(refs.map(refKeyOf));
    const events = matterEventsReachedOf(
      (r) => goneRefs.has(refKeyOf(r)),
      copyMatchOf(words, []),
      file
    ).map((e) => e.id);
    return deletionsOf([
      Correction.parse({
        at: "2026-12-02T09:00:00Z",
        kind: "deleted",
        refs: [...refs, ...events],
        said: "remove this",
        schemaVersion: 1,
        withSources: false,
      }),
    ]);
  };
  const close = () =>
    write({
      ending: "done",
      kind: "closed",
      refs: [
        {
          at: AT,
          channel: "whatsapp",
          quote: "All done, roof fixed",
          ref: "w-done",
        },
      ],
    });
  return { close, deletion, file, index, read, write };
}

it("case deleted-source-drops-own-step: unaffected events read on without the deleted source and step", () => {
  const s = storedMatter();
  const m = s.read(s.deletion([GONE, GONE_STEP]));
  expect(m?.id).toBe(ID);
  expect(m?.sources).toBeUndefined();
  expect(m?.primary.ref).toBe(KEPT);
  expect(m?.steps.map((x) => x.refs[0]?.ref)).toEqual([KEPT]);
});

it("case old-deletion-stays-hidden: old deleted refs still hide an opening; old version fields parse without runtime state", () => {
  const s = storedMatter();
  const line = Correction.parse({
    at: AT,
    keptMatterVersions: [{ dropped: [GONE], key: `matter:${ID}:1` }],
    kind: "deleted",
    refs: [KEPT],
    said: "remove",
    schemaVersion: 1,
    shown: [`matter:${ID}:1`],
    withSources: false,
  });
  expect(line.kind === "deleted" && line.keptMatterVersions).toHaveLength(1);
  const d = deletionsOf([line]);
  expect("keptMatterVersions" in d).toBe(false);
  expect(s.read(d)).toBeUndefined();
});

it("case title-holds-deleted-words-hidden: the event holding deleted words is hidden", () => {
  const s = storedMatter();
  s.write({
    kind: "revised",
    refs: [{ at: AT, ref: KEPT }],
    title: "Start the roof on Monday",
  });
  expect(s.read(s.deletion([], ["the roof on Monday"]))?.title).toBe(
    "Fix the roof"
  );
});

it("case deleted-closing-source-reopens: a close resting on deleted evidence goes", () => {
  const s = storedMatter();
  s.close();
  expect(s.read()?.lifecycle).toBe("closed");
  expect(s.read(s.deletion([CLOSE]))?.lifecycle).toBe("open");
});

it("case deleted-primary-by-channel-hidden; matter-deletion-qualified-ref: a qualified deletion hides a bare cited primary", () => {
  const s = storedMatter({ at: AT, channel: "whatsapp", ref: "w-plan" });
  expect(s.read(s.deletion([GONE]))).toBeUndefined();
});

it("case wait-holds-deleted-words-hidden: only the watch holding deleted words goes", () => {
  const s = storedMatter();
  s.write({
    kind: "watch",
    watch: {
      expects: "the roofer to confirm Monday's start",
      triggers: [{ text_matches: "confirmed" }],
    },
  });
  expect(s.read()?.watch).toBeDefined();
  expect(
    s.read(s.deletion([], ["confirm Monday's start"]))?.watch
  ).toBeUndefined();
});

it("case deleted-closing-source-by-channel-reopens: qualified evidence takes the close", () => {
  const s = storedMatter();
  s.close();
  const d = deletionsOf([
    Correction.parse({
      at: AT,
      kind: "deleted",
      refs: [CLOSE],
      said: "remove",
      schemaVersion: 1,
      withSources: false,
    }),
  ]);
  expect(s.read(d)?.lifecycle).toBe("open");
});

it("case wait-match-holds-deleted-words-hidden: matching trigger words takes its watch event", () => {
  const s = storedMatter();
  s.write({
    kind: "watch",
    watch: {
      expects: "the roofer to confirm",
      triggers: [{ text_matches: "start on Monday" }],
    },
  });
  expect(s.read(s.deletion([], ["start on Monday"]))?.watch).toBeUndefined();
});

it("case deleted-rejected-closure-dropped; matter-deletion-rejected-closure: references in a rejected-closure pin are deleted", () => {
  const s = storedMatter();
  s.close();
  s.write({ kind: "reopened", refs: [] });
  const pin = s.write({
    action: "reject_close",
    kind: "control",
    rejectedRefs: [CLOSE],
  });
  expect(s.read()?.rejectedClosures).toEqual([CLOSE]);
  const d = s.deletion([CLOSE]);
  expect(eventRefsOf(pin)).toContain(CLOSE);
  expect(isEventDeleted(pin, d)).toBe(false);
  expect(s.read(d)?.lifecycle).toBe("open");
  expect(s.read(d)?.rejectedClosures ?? []).toEqual([]);
});

it("matter-deletion-cited-quotes: opening primary and every citing-event quote are matched", () => {
  const s = storedMatter({
    at: AT,
    quote: "a secret opening quote",
    ref: KEPT,
  });
  const quoted = s.write({
    ending: "done",
    kind: "closed",
    refs: [{ at: AT, quote: "a secret closing quote", ref: CLOSE }],
  });
  expect(
    matterEventsReachedOf(
      () => false,
      copyMatchOf(["secret closing quote"], []),
      s.file
    ).map((e) => e.id)
  ).toEqual([quoted.id]);
  expect(s.read(s.deletion([], ["secret opening quote"]))).toBeUndefined();
  expect(s.read(s.deletion([], ["secret closing quote"]))?.lifecycle).toBe(
    "open"
  );
});

it("matter-deletion-preserves-later-rejections: deleting an older closure ref preserves the later rejected rule in the fold and warm index", async () => {
  const s = storedMatter();
  const line: OwnerInstruction = {
    at: AT,
    id: "ins_0000000000b3",
    said: "Ignore roof jobs",
    schemaVersion: 2,
    scope: "roof jobs",
    text: "Ignore roof jobs",
  };
  s.write({ action: "reject_close", kind: "control", rejectedRefs: [CLOSE] });
  const pin = s.write({
    action: "reject_close",
    kind: "control",
    rejectedRefs: [CLOSE, line.id],
  });
  expect(s.read()?.rejectedClosures).toEqual([CLOSE, line.id]);
  const correction = Correction.parse({
    at: AT,
    kind: "deleted",
    refs: [CLOSE],
    said: "remove this",
    schemaVersion: 1,
    withSources: false,
  });
  const d = deletionsOf([correction]);
  expect(
    matterEventsReachedOf(
      (r) => r === CLOSE,
      () => false,
      s.file
    ).map((e) => e.id)
  ).not.toContain(pin.id);
  expect(
    projectMatterEvents(readMatterLog(s.file), recordInstantsNow(), d)
      .matters[0]?.rejectedClosures
  ).toEqual([line.id]);
  expect(s.read(d)?.rejectedClosures).toEqual([line.id]);
  appendJsonl(CORRECTIONS, Correction, [correction]);
  try {
    expect(
      await applyRuleToOpenMatters(line, {
        ...matterOpsOf(undefined, s.file),
        match: (_rule, matters) => {
          expect(matters).toEqual([]);
          return Promise.resolve([...matters]);
        },
        refOf: (ref) => ref,
      })
    ).toEqual([]);
    expect(s.read(d)?.lifecycle).toBe("open");
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});
