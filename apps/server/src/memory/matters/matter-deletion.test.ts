import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/files";
import {
  Matter,
  MatterResolve,
  MatterUpsert,
} from "../../records/matter-version";
import type { Correction } from "../../records/observation";
import { copyMatchOf } from "../delete-from-memory";
import { deletionsOf, NO_DELETIONS, refKeyOf } from "../deletions";
import { applyResolve, applyUpsert } from "./matter-state";
import {
  keptMatterVersionsOf,
  matterShownLayers,
  readMatters,
} from "./matter-store";

// A deleted source drops only its own step and evidence (owner's ruling, prompts audit): the matter reads on without
// them, unless its own words hold the deleted words; deletions before this rule keep hiding what they reached.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const AT = "2026-12-01T10:00:00Z";
const KEPT = "msg:gmail|m-quote";
const GONE = "msg:whatsapp|w-plan";
const GONE_STEP = "obs_0000000000b2";
const CLOSE = "msg:whatsapp|w-done";

/** One matter on two messages, a step on each, in a file of its own. */
function storedMatter(title: string, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-deletion-"));
  dirs.push(dir);
  const file = join(dir, "matter-versions.jsonl");
  const made = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Get the roof fixed before the rains",
      impact: "high",
      matterKey: "roof-repair",
      people: ["person:p-roofer"],
      primary: KEPT,
      sources: [
        { at: AT, quote: "Quote attached: roof repair", sourceRef: KEPT },
        { at: AT, quote: "we could start on Monday", sourceRef: GONE },
      ],
      steps: [
        { kind: "to_do", ref: "obs_0000000000b1" },
        { kind: "to_do", ref: GONE_STEP },
      ],
      title,
      ...extra,
    }),
    { at: AT, policyHash: "abcdef0123456789" }
  );
  if (!made.ok) {
    throw new Error("expected a matter");
  }
  appendJsonl(file, Matter, [made.matter]);
  return { file, matter: made.matter };
}

/** `storedMatter`, then Life's close of it on `close` alone. */
function closedOnGone(
  title: string,
  close: { channel?: string; sourceRef: string } = { sourceRef: CLOSE }
) {
  const stored = storedMatter(title);
  const closed = applyResolve(
    stored.matter,
    MatterResolve.parse({
      ending: "done",
      id: stored.matter.id,
      sources: [
        {
          at: "2026-12-01T11:00:00Z",
          quote: "All done, roof fixed",
          ...close,
        },
      ],
    }),
    {
      at: "2026-12-01T12:00:00Z",
      policyHash: "abcdef0123456789",
      readInRun: new Map([
        [close.sourceRef, { text: "All done, roof fixed." }],
      ]),
    }
  );
  if (!closed.ok) {
    throw new Error(`expected a close: ${closed.reason}`);
  }
  appendJsonl(stored.file, Matter, [closed.matter]);
  return stored;
}

/** The deletion line of `GONE` and its fact, as the door writes it: the versions it keeps decided on `words`. */
function deletionOf(
  file: string,
  words: string[],
  decided: boolean,
  refs = [GONE, GONE_STEP]
) {
  const gone = new Set(refs.map(refKeyOf));
  const isReached = (ref: string) => gone.has(refKeyOf(ref));
  const reached = matterShownLayers(file)
    .filter((l) => l.units.some(isReached))
    .map((l) => l.id);
  const kept = decided
    ? keptMatterVersionsOf(
        reached,
        copyMatchOf(words, []),
        isReached,
        NO_DELETIONS,
        file
      )
    : [];
  const keptKeys = new Set(kept.map((k) => k.key));
  const line: Correction = {
    at: "2026-12-02T09:00:00Z",
    cuts: [],
    ...(kept.length > 0 && { keptMatterVersions: kept }),
    kind: "deleted",
    oldHashes: [],
    refs,
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: reached.filter((k) => !keptKeys.has(k)),
    withSources: false,
  };
  return deletionsOf([line]);
}

test("case deleted-source-drops-own-step: a matter reads on without the deleted source and its step", () => {
  const { file, matter } = storedMatter("Fix the roof");
  const d = deletionOf(file, ["we could start on Monday"], true);
  const [read] = readMatters(d, undefined, file);
  expect(read?.id).toBe(matter.id);
  expect(read?.title).toBe("Fix the roof");
  expect(read?.sources.map((s) => s.sourceRef)).toEqual([KEPT]);
  expect(read?.steps.map((s) => s.ref)).toEqual(["obs_0000000000b1"]);
  expect(read?.primarySource).toBe(KEPT);
});

test("case old-deletion-stays-hidden: a deletion before the rule (no kept versions) hides the matter whole", () => {
  const { file } = storedMatter("Fix the roof");
  expect(
    readMatters(
      deletionOf(file, ["we could start on Monday"], false),
      undefined,
      file
    )
  ).toEqual([]);
});

test("case title-holds-deleted-words-hidden: a matter whose own words hold the deleted words stays hidden whole", () => {
  const { file } = storedMatter("Start the roof on Monday");
  const d = deletionOf(file, ["the roof on Monday"], true);
  expect(readMatters(d, undefined, file)).toEqual([]);
});

test("case deleted-closing-source-reopens: a close resting on a source that goes is hidden; the version before reads", () => {
  const { file, matter } = closedOnGone("Fix the roof");
  const [read] = readMatters(
    deletionOf(file, ["All done, roof fixed"], true, [CLOSE]),
    undefined,
    file
  );
  expect(read?.id).toBe(matter.id);
  expect(read?.state).toBe(matter.state);
  expect(read?.closingRefs).toBeUndefined();
  expect(read?.rev).toBe(matter.rev);
});

test("case deleted-primary-by-channel-hidden: a primary source named by its channel and id goes with its matter", () => {
  const { file } = storedMatter("Fix the roof", {
    primary: "w-plan",
    sources: [
      {
        at: AT,
        channel: "whatsapp",
        quote: "we could start",
        sourceRef: "w-plan",
      },
      { at: AT, quote: "Quote attached: roof repair", sourceRef: KEPT },
    ],
  });
  expect(
    readMatters(
      deletionOf(file, ["we could start on Monday"], true),
      undefined,
      file
    )
  ).toEqual([]);
});

test("case wait-holds-deleted-words-hidden: a matter whose wait expects the deleted words stays hidden whole", () => {
  const { file } = storedMatter("Fix the roof", {
    wait: {
      events: [{ person: "person:p-roofer" }],
      expects: "the roofer to confirm Monday's start",
    },
  });
  expect(
    readMatters(
      deletionOf(file, ["confirm Monday's start"], true),
      undefined,
      file
    )
  ).toEqual([]);
});

test("case deleted-closing-source-by-channel-reopens: a close on a source named by its channel and id is hidden when that message goes", () => {
  const { file, matter } = closedOnGone("Fix the roof", {
    channel: "whatsapp",
    sourceRef: "w-done",
  });
  const [read] = readMatters(
    deletionOf(file, ["All done, roof fixed"], true, [CLOSE]),
    undefined,
    file
  );
  expect(read?.rev).toBe(matter.rev);
  expect(read?.closingRefs).toBeUndefined();
});

test("case wait-match-holds-deleted-words-hidden: a matter whose wait matches on the deleted words stays hidden whole", () => {
  const { file } = storedMatter("Fix the roof", {
    wait: {
      events: [{ person: "person:p-roofer", text_matches: "start on Monday" }],
      expects: "the roofer to confirm",
    },
  });
  expect(
    readMatters(deletionOf(file, ["start on Monday"], true), undefined, file)
  ).toEqual([]);
});

test("case deleted-rejected-closure-dropped: his reopen reads on, the refusal of a closure that goes goes with it", () => {
  const { file, matter } = closedOnGone("Fix the roof", {
    channel: "whatsapp",
    sourceRef: "w-done",
  });
  const [closed] = readMatters(NO_DELETIONS, undefined, file);
  if (!closed) {
    throw new Error("expected the closed matter");
  }
  // His reopen as its version was stored: open again, its closure refused.
  const { closedAt: _c, closingRefs, ...open } = closed;
  appendJsonl(file, Matter, [
    {
      ...open,
      at: "2026-12-01T13:00:00Z",
      rejectedClosures: closingRefs,
      rev: closed.rev + 1,
      state: "open",
      steps: closed.steps.map(({ ending: _e, ...st }) => st),
    },
  ]);
  const [read] = readMatters(
    deletionOf(file, ["All done, roof fixed"], true, [CLOSE]),
    undefined,
    file
  );
  expect(read?.id).toBe(matter.id);
  expect(read?.rev).toBe(closed.rev + 1);
  expect(read?.state).toBe("open");
  expect(read?.rejectedClosures ?? []).toEqual([]);
  expect(read?.sources.map((s) => s.sourceRef)).not.toContain("w-done");
});
