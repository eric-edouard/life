import { expect, test } from "bun:test";

import type { Observation } from "../../records/observation";
import { holdOn, inputs } from "../../test-data/owner-requests-test-inputs";
import { HOW_ASKED, requestCountsOf } from "../asks/what-waits";
import { OWNER } from "../identity/read-truth";
import { matterItems } from "../lookups/read-open-items";
import { OWED_BY_HIM } from "../matters/matter-due";
import type { MatterRecords } from "../matters/matter-steps";
import { matterReadingsOf, ownerStepsOf } from "../matters/matter-steps";
import { inheritEndings, succeedsOf } from "../observations/re-read-succession";
import { requestsForOwnerOf } from "./owner-request-model";

// The rule (his words of 27 and 28 Nov 2026): an open step of his on a matter stays asked until there is evidence it
// ended, or his word; only his words, or its being someone else's or his own work elsewhere, move it to its matter's page
// alone. A step no matter holds is only noticed: no card, found when he asks (his ruling of 22 Dec 2026).
// One walk from the records to his matters' pages over every path that once hid one: a re-read, a to-do item in his
// list, a reading of "over" citing nothing, a missed day, a quiet matter, a mailer's notice, a stopped agent, a step
// read as someone else's. Made-up matters.

const TODAY = "2026-11-20";
const pad = (n: number) => String(n).padStart(12, "0");
const step = (n: number, over: Partial<Observation> = {}): Observation => ({
  area: null,
  at: "2026-10-01T09:00:00.000Z",
  confidence: 0.9,
  date: "2026-10-01",
  id: `obs_${pad(n)}`,
  importance: 2,
  madeBy: {
    engine: "claude",
    model: "m",
    prompt: "p",
    run: "r",
    unitHash: "h",
  },
  quote: "I'll sort it",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: `msg-${n}` },
  speaker: OWNER,
  subjects: [OWNER],
  text: `Sort errand ${n}`,
  type: "to_do",
  tz: "UTC",
  unit: `unit_${pad(n)}`,
  validFrom: null,
  validTo: null,
  when: null,
  ...over,
});
const matter = (n: number, refs: string[]) => ({
  areas: [],
  id: `matter_${pad(n)}`,
  name: `Errand ${n}`,
  projects: [],
  steps: refs.map((ref) => ({ ref })),
});

// A re-read: the matter names the first reading; the unit read again gives the same line a new id.
const first = step(1);
const reread = step(2, { source: first.source, text: "Sort errand 1, again" });
const missed = step(3, { when: "2026-11-05" });
const quiet = step(4, { at: "2026-08-01T09:00:00.000Z", date: "2026-08-01" });
const mailer = step(5, { speaker: "unknown:no-reply@shop.test" });
const overNoProof = step(6);
const byStopped = step(7, { type: "promise" });
// A step of his no matter holds, due today: an owner step, never asked however pressing (case owner-step-not-a-matter).
const lone = step(8, { importance: 3, when: TODAY });
const ITEM = "entry_000000000009";

const records: MatterRecords = {
  episodeOf: new Map(),
  isMailer: (r) => r === mailer.speaker,
  ledger: [],
  observations: succeedsOf(
    [reread, missed, quiet, mailer, overNoProof, byStopped, lone],
    [first]
  ),
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [
    {
      at: "2026-09-01T09:00:00.000Z",
      fields: { title: "Renew the bike papers" },
      key: ITEM,
    },
  ],
};

test("every open step of his on a matter is asked, or has a recorded ending; an owner step raises no card and is still read (case owner-step-not-a-matter)", () => {
  const readings = matterReadingsOf(
    [
      matter(1, [first.id]),
      matter(3, [missed.id]),
      matter(4, [quiet.id]),
      matter(5, [mailer.id]),
      matter(6, [overNoProof.id]),
      matter(7, [byStopped.id]),
    ],
    records,
    TODAY
  );
  const book = readings.map((v) => ({ ...v, important: false }));
  const held = new Set(book.flatMap((v) => v.steps.map((s) => s.ref)));
  const ownerSteps = ownerStepsOf(records, held, TODAY);
  const checks = requestsForOwnerOf(
    inputs([], {
      heldByAgents: [
        holdOn(matter(7, [byStopped.id]).id, { status: "stopped" }),
      ],
      matterGateOf: (id) =>
        id === matter(4, [quiet.id]).id ? "hidden" : undefined,
      matters: book,
      ownerSteps,
      today: TODAY,
    })
  );
  expect(
    checks.find((c) => c.subject === quiet.id)?.[HOW_ASKED]?.isMoveHidden
  ).toBe(true);
  const asked = new Set(checks.flatMap((c) => c.ridesOn.matterIds));
  const his = book.flatMap((v) =>
    v.steps
      .filter((s) => OWED_BY_HIM.includes(s.kind) && !s.ending)
      .map((s) => [s.ref, asked.has(v.id)] as const)
  );
  // Each step of his in the book is open and asked, by its matter.
  const byRef = (
    a: readonly [string, boolean],
    b: readonly [string, boolean]
  ) => a[0].localeCompare(b[0]);
  expect(his.toSorted(byRef)).toEqual(
    [reread, missed, quiet, mailer, overNoProof, byStopped]
      .map((o) => [o.id, true] as const)
      .toSorted(byRef)
  );
  // An owner step, due today or an open list item, is in no card and no count; his own steps never wait on him now.
  expect(checks.every((c) => c.matter !== null)).toBe(true);
  expect(
    requestCountsOf(checks, new Date(`${TODAY}T09:00:00Z`), "UTC")
  ).toMatchObject({
    deadlinesToday: 1,
    total: 6,
    waiting: 0,
  });
  // It stays readable, by the reads that list what is open.
  expect(ownerSteps.map((v) => v.id)).toEqual([lone.id, ITEM]);
  expect(matterItems(ownerSteps, (r) => r, TODAY).map((i) => i.id)).toEqual([
    lone.id,
    ITEM,
  ]);
  // A missed day asks with it as the deadline.
  expect(
    checks.find((c) => c.subject === missed.id)?.deadline?.slice(0, 10)
  ).toBe("2026-11-05");
});

test("his word on an earlier reading ends its re-read: a re-read never reopens a step", () => {
  const retired = new Map([
    [first.id, { at: "2026-10-02T09:00:00Z", why: "done" }],
  ]);
  const observations = succeedsOf([reread], [first]);
  inheritEndings(retired, observations);
  const [v] = matterReadingsOf(
    [matter(1, [first.id])],
    { ...records, observations, retired },
    TODAY
  );
  expect(v?.steps.map((s) => [s.ref, s.ending?.by])).toEqual([
    [reread.id, "record"],
  ]);
  expect(v?.lifecycle).toBe("closed");
  // His Reopen of the re-read step, after that word, keeps it open.
  const again = new Map([
    [first.id, { at: "2026-10-02T09:00:00Z", why: "done" }],
  ]);
  inheritEndings(
    again,
    observations,
    new Map([[reread.id, "2026-10-03T09:00:00Z"]])
  );
  expect(again.has(reread.id)).toBe(false);
});

test("a re-read takes over the earlier readings of its line only where it is plain which", () => {
  const line = { channel: "whatsapp", ref: "msg-20" };
  const [todo, promise, news] = [
    step(20, { source: line }),
    step(21, { source: line, type: "promise" }),
    step(22, { source: line, type: "news" }),
  ];
  const [todo2, promise2, newsA, newsB] = [
    step(23, { source: line }),
    step(24, { source: line, type: "promise" }),
    step(25, { source: line, type: "news" }),
    step(26, { source: line, type: "news" }),
  ];
  const other = step(9);
  expect(
    succeedsOf(
      [todo2, promise2, newsA, newsB, other],
      [todo, promise, news]
    ).map((o) => o.succeeds)
  ).toEqual([[todo.id], [promise.id], undefined, undefined, undefined]);
  // The one current fact on a line takes over all of it.
  expect(
    succeedsOf(
      [reread],
      [first, step(27, { source: first.source, type: "news" })]
    )[0]?.succeeds
  ).toHaveLength(2);
});
