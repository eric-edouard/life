import { expect, test } from "bun:test";
import type { Episode } from "../records/episode";
import { type LinkBatch, LinkBatch as LinkBatchSchema } from "../records/link";
import type { Observation } from "../records/observation";
import { endingsOf } from "./endings";
import {
  isLater,
  isOutOfReach,
  keptLinks,
  LINKS_PROMPT,
  nightOf,
  splitSteps,
  subjectWorkOf,
} from "./links";
import { DIRECTIONS_PROMPT, isDirectionDue } from "./matter-direction-due";
import { laterRecordsOf, laterShownOf } from "./matter-later-records";
import {
  type MatterRecords,
  type MatterStepNow,
  matterBookOf,
} from "./matter-read";

const matter = { id: "matter_0000000000a1", name: "The contract with Ann" };
const step = (n: number, at: string, quote: string, type = "promise") => ({
  at,
  day: at.slice(0, 10),
  id: `obs_${String(n).padStart(12, "0")}`,
  quote,
  said_by: "me",
  text: quote,
  type,
});
const promise = step(
  1,
  "2026-10-01T10:00:00.000Z",
  "I'll send you the contract"
);
const sent = step(
  2,
  "2026-10-03T09:00:00.000Z",
  "Contract sent this morning, check your mail",
  "idea"
);
const unrelated = step(
  3,
  "2026-10-04T09:00:00.000Z",
  "See you at the gym on Friday",
  "idea"
);
// The day's call, an episode as `matterOf` makes it a step of the matter (same shape as any other).
const placed = {
  matters: [
    {
      areas: [],
      id: matter.id,
      name: matter.name,
      projects: [],
      steps: [{ ref: "unit_000000000009" }, { ref: promise.id }],
    },
  ],
  offered: new Set<string>(),
};
const original = {
  ...promise,
  date: promise.day,
  importance: 3,
  speaker: "person:me",
  subjects: [],
  type: "promise",
  unit: "unit_000000000001",
} as unknown as Observation;
const records: MatterRecords = {
  current: new Set(),
  directions: [],
  episodeOf: new Map([
    [
      "unit_000000000009",
      {
        day: "2026-10-02",
        id: "ep_0123456789ab",
        people: [],
        start: "2026-10-02",
        title: "Call with Ann",
        units: ["unit_000000000009"],
        what: "Ann confirmed the contract arrived and is signed",
      } as unknown as Episode,
    ],
  ]),
  icons: [],
  important: [],
  isMailer: () => false,
  ledger: [],
  linkEndings: new Map(),
  observations: [original],
  projects: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [],
};
const callStep = matterBookOf(placed, records, "2026-10-10")[0]?.steps.find(
  (x) => x.kind === "episode"
);
const call = {
  at: callStep?.at ?? "",
  day: callStep?.day ?? "",
  id: callStep?.ref ?? "",
  quote: callStep?.quote ?? "",
  text: callStep?.text ?? "",
  type: "episode",
};
const link = (earlier: string, later: string, quote: string) => ({
  earlier,
  later,
  quote,
  relation: "ends" as const,
});
const batch = (
  open: { id: string }[],
  offered: { id: string }[],
  links: LinkBatch["links"] = [],
  prompt = LINKS_PROMPT
): LinkBatch => ({
  at: "2026-10-05T22:00:00.000Z",
  links,
  madeBy: { engine: "claude", model: "m", prompt, run: "r" },
  offered: offered.map((o) => o.id),
  open: open.map((o) => o.id),
  schemaVersion: 1,
  subject: matter.id,
});

test("a link is kept only when both ends were shown, the later one is later, and its words are found in its own quote", () => {
  const shown = { later: [sent, unrelated], open: [promise] };
  expect(
    keptLinks(
      {
        links: [
          link(promise.id, sent.id, "contract sent this morning"),
          // Words the later observation never held.
          link(promise.id, unrelated.id, "he sent the contract"),
          // An end that was not shown.
          link("obs_00000000dead", sent.id, "Contract sent this morning"),
          // The wrong way round: nothing ends before it was said.
          link(sent.id, promise.id, "I'll send you the contract"),
        ],
      },
      shown
    )
  ).toEqual([link(promise.id, sent.id, "Contract sent this morning")]);
  expect(
    keptLinks(
      { links: [link(promise.id, sent.id, "Contract sent this morning")] },
      { later: [{ ...sent, at: promise.at }], open: [promise] }
    )
  ).toEqual([]);
  expect(keptLinks({}, shown)).toEqual([]);
});

test("a pair is judged once: a later observation is due until a batch holds it with that open thing", () => {
  const work = subjectWorkOf(matter, [promise], [unrelated, sent], []);
  // Newest first; an observation from before the open thing is never due for it.
  expect(work?.chunks).toEqual([[unrelated, sent]]);
  expect(work?.open).toEqual([promise]);
  expect(
    subjectWorkOf(
      matter,
      [promise],
      [
        sent,
        { ...sent, at: "2026-09-01T00:00:00.000Z", id: "obs_000000000009" },
      ],
      [batch([promise], [sent])]
    )
  ).toBeNull();
  // A promise made after that batch was never judged against the same later observations.
  const second = step(4, "2026-10-02T10:00:00.000Z", "and the invoice too");
  const again = subjectWorkOf(
    matter,
    [promise, second],
    [sent, unrelated],
    [batch([promise], [sent, unrelated])]
  );
  expect(again?.open).toEqual([second]);
  expect(again?.chunks).toEqual([[unrelated, sent]]);
});

test("what ends a thing is its first link whose two ends are both current", () => {
  const first = link(promise.id, unrelated.id, "x");
  const then = link(promise.id, sent.id, "y");
  const batches = [
    batch([promise], [unrelated], [first]),
    batch([promise], [sent], [then]),
  ];
  const times = new Map([
    [sent.id, sent.at],
    [unrelated.id, unrelated.at],
  ]);
  const ends = (missing?: string) =>
    endingsOf(batches, (id) => id !== missing, times).linkEndings;
  expect(ends().get(promise.id)?.later).toBe(unrelated.id);
  expect(ends(unrelated.id).get(promise.id)?.later).toBe(sent.id);
  expect(ends(promise.id).size).toBe(0);
});

test("a night takes the newest due work first and caps each person, so a long backlog neither starves nor is starved", () => {
  const chunk = (at: string) => [step(7, at, "q")];
  const big = {
    chunks: Array.from({ length: 150 }, () =>
      chunk("2026-01-01T00:00:00.000Z")
    ),
    name: "Big",
    open: [promise],
    subject: "matter_0000000000b1",
  };
  const fresh = {
    chunks: [chunk("2026-10-01T00:00:00.000Z")],
    name: matter.name,
    open: [promise],
    subject: matter.id,
  };
  // The reply from today comes before the backlog, which takes what the night has left of its share.
  expect(
    nightOf([big, fresh]).map((w) => [w.subject, w.chunks.length])
  ).toEqual([
    [matter.id, 1],
    ["matter_0000000000b1", 10],
  ]);
  // Past the night's cap the fresh matter still has its call, the backlogs share the rest.
  const backlogs = Array.from({ length: 12 }, (_, i) => ({
    ...big,
    subject: `matter_00000000b${String(i).padStart(3, "0")}`,
  }));
  const night = nightOf([...backlogs, fresh]);
  expect(night[0]?.subject).toBe(matter.id);
  expect(night.reduce((n, w) => n + w.chunks.length, 0)).toBe(100);
  // A matter whose open steps need more calls a chunk than its share still gets one chunk a night.
  const many = {
    chunks: [
      chunk("2026-01-01T00:00:00.000Z"),
      chunk("2026-01-02T00:00:00.000Z"),
    ],
    name: "Many",
    open: Array.from({ length: 450 }, () => promise),
    subject: "matter_0000000000b2",
  };
  expect(nightOf([many]).map((w) => w.chunks.length)).toEqual([1]);
});

test("the call's episode ends the promise, a record never shown is never linked, and a step that repeats the promise ends nothing", () => {
  // An episode is a later step like any other; its id is kept as the link's later end.
  const expected = link(promise.id, call.id, "contract arrived and is signed");
  expect(
    keptLinks(
      { links: [expected] },
      { later: [call, unrelated], open: [promise] }
    )
  ).toEqual([expected]);
  // A step of another matter was never shown in this call: no link can tie to it.
  expect(
    keptLinks(
      { links: [link(promise.id, "obs_00000000beef", "Contract sent")] },
      { later: [sent], open: [promise] }
    )
  ).toEqual([]);
  // The repeat of the promise is another open step, so it is never offered as an ending.
  const at = (ref: string, kind: MatterStepNow["kind"], day: string) =>
    ({
      at: `${day}T10:00:00.000Z`,
      day,
      kind,
      quote: "q",
      ref,
      text: "t",
    }) as MatterStepNow;
  const steps = [
    at(promise.id, "promise", "2026-10-01"),
    at("obs_000000000005", "promise", "2026-10-02"),
    at(call.id, "episode", "2026-10-02"),
    at(sent.id, "idea", "2026-10-03"),
    {
      ...at(unrelated.id, "promise", unrelated.day),
      ending: { at: unrelated.at, by: "link" as const, quote: "complete" },
    },
  ];
  const byId = new Map(
    [promise.id, "obs_000000000005", sent.id, unrelated.id].map((id) => [
      id,
      { modality: undefined },
    ])
  );
  const split = splitSteps(steps, byId);
  expect(split.open.map((s) => s.ref)).toEqual([
    promise.id,
    "obs_000000000005",
  ]);
  expect(split.later.map((s) => s.ref)).toEqual([
    call.id,
    sent.id,
    unrelated.id,
  ]);
});

test("a batch that offered an episode is a valid line", () => {
  expect(() => LinkBatchSchema.parse(batch([promise], [call]))).not.toThrow();
});

test("an episode ends a step from its day on; any other record only once said after it", () => {
  const sameDayCall = { ...promise, id: "ep_0000000000c1", type: "episode" };
  expect(isLater(promise, sameDayCall)).toBe(true);
  expect(
    isLater(promise, { ...promise, id: "obs_000000000009", type: "idea" })
  ).toBe(false);
  expect(isLater(promise, sent)).toBe(true);
});

test("a matter's later records: its people's unplaced notes since its oldest open step, however late, never one another matter holds (case links-2-late-answer)", () => {
  const open = [{ day: "2026-09-02" }];
  const note = (id: string, date: string, more: Partial<Observation> = {}) =>
    ({
      at: `${date}T10:00:00.000Z`,
      date,
      id,
      speaker: "person:sam",
      subjects: [],
      type: "event",
      ...more,
    }) as Observation;
  const notes = [
    note("obs_boxes", "2026-09-05", {
      speaker: "unknown:shop",
      subjects: ["person:sam-old"],
    }),
    note("obs_rent_nov", "2026-09-06"),
    note("obs_late", "2026-11-13"),
    note("obs_before", "2026-09-01"),
    note("obs_other", "2026-09-04", { speaker: "person:lea" }),
    note("obs_again", "2026-09-04", { type: "promise" }),
    note("obs_plan", "2026-09-04", { modality: "plan" }),
  ];
  const kept = laterRecordsOf(
    open,
    new Set(["person:sam"]),
    notes,
    (id) => id === "obs_rent_nov",
    (ref) => (ref === "person:sam-old" ? "person:sam" : ref)
  );
  // Read through refOf; the November rent is another matter's; an answer two months on still counts (a wait is
  // answered when it is); before the step, another person, a promise again and a plan are no endings.
  expect(kept.map((o) => o.id)).toEqual(["obs_boxes", "obs_late"]);
});

test("a pair is judged once per prompt: a new prompt asks a still-open step again (case links-1-made-unneeded)", () => {
  const judgedBefore = batch([promise], [sent], [], "memory-links.v4");
  expect(
    subjectWorkOf(matter, [promise], [sent], [judgedBefore])?.chunks
  ).toEqual([[sent]]);
  expect(
    subjectWorkOf(matter, [promise], [sent], [batch([promise], [sent])])
  ).toBeNull();
});

// His report of 19 Nov 2026: a court case stayed "stuck" on "find a lawyer" weeks after the lawyer came on site. It
// was full (40 steps), so the matters step put the meeting in other matters, and the links step never shows a matter
// another matter's records: nothing could end its open steps. A full matter reads its people's records wherever held.
test("another matter's record is out of a matter's reach, unless that matter is full and its story goes on elsewhere", () => {
  const held = new Set(["obs_meeting"]);
  const stepsOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ref: `obs_${i}` }));
  const matterOf = (steps: number, areas = ["home"]) => ({
    areas,
    steps: stepsOf(steps) as MatterStepNow[],
  });
  expect(isOutOfReach(matterOf(12), held, "obs_meeting")).toBe(true);
  expect(isOutOfReach(matterOf(12), held, "obs_unplaced")).toBe(false);
  expect(isOutOfReach(matterOf(40), held, "obs_meeting")).toBe(false);
  // Its own steps stay out: they are already its later steps.
  expect(isOutOfReach(matterOf(40), new Set(["obs_0"]), "obs_0")).toBe(true);
  expect(
    isOutOfReach(matterOf(3, ["a", "b", "c", "d"]), held, "obs_meeting")
  ).toBe(false);
});

// 19 Nov 2026 audit: a dated plan stayed open after its event was recorded in another matter. The matter's direction
// cites the record that shows it over; that record is then within reach and the links step can end the plan with it.
test("a dated plan whose event is recorded in another matter ends once the matter's direction cites that record (stale-3-plan-past-its-event)", () => {
  const plan = step(
    7,
    "2026-10-01T10:00:00.000Z",
    "Meeting with the notary on 5 Nov"
  );
  const met = {
    ...step(
      8,
      "2026-11-05T15:00:00.000Z",
      "We signed at the notary today",
      "event"
    ),
    modality: "fact",
  };
  const held = new Set([met.id]);
  const m = { areas: ["home"], steps: [{ ref: plan.id }] as MatterStepNow[] };
  const reach = (endingRecords?: string[]) =>
    laterRecordsOf(
      [{ ...plan, kind: "promise" }] as unknown as MatterStepNow[],
      new Set(["person:sam"]),
      [
        { ...met, date: "2026-11-05", speaker: "person:sam", subjects: [] },
      ] as never,
      (id) => isOutOfReach({ ...m, endingRecords }, held, id),
      (r) => r
    ).map((o) => o.id);
  expect(reach()).toEqual([]);
  expect(reach([met.id])).toEqual([met.id]);
  // Other records of the other matter stay out of reach.
  expect(reach(["obs_other"])).toEqual([]);
  // Judged, the plan ends on the event's own words.
  const expected = link(plan.id, met.id, "signed at the notary");
  expect(
    keptLinks({ links: [expected] }, { later: [met], open: [plan] })
  ).toEqual([expected]);
});

test("moves use evidence chronology even when judged out of order, and a later end supersedes the move", () => {
  const move = {
    earlier: promise.id,
    later: sent.id,
    quote: sent.quote,
    relation: "moved" as const,
    when: "2026-10-08",
  };
  const end = link(promise.id, unrelated.id, unrelated.quote);
  const times = new Map([
    [sent.id, sent.at],
    [unrelated.id, unrelated.at],
  ]);
  const batches = [
    batch([promise], [unrelated], [end]),
    batch([promise], [sent], [move]),
  ];
  const folded = endingsOf(batches, () => true, times);
  expect(folded.linkEndings.get(promise.id)?.later).toBe(unrelated.id);
  // A step re-read under a new id can be moved after the old reading appeared complete.
  const successor = step(11, promise.at, promise.quote);
  const laterMove = { ...move, earlier: successor.id, later: unrelated.id };
  const originallyEnded = { ...end, later: sent.id };
  const reread = endingsOf(
    [
      batch([promise], [sent], [originallyEnded], "memory-links.v4"),
      batch([successor], [unrelated], [laterMove]),
    ],
    () => true,
    times,
    new Map(),
    new Set(),
    new Map([[promise.id, [successor.id]]])
  );
  expect(reread.linkEndings.has(successor.id)).toBe(false);
  expect(reread.moves.get(successor.id)?.later).toBe(unrelated.id);
  const moved = endingsOf(
    [batch([promise], [sent], [move])],
    () => true,
    times
  );
  expect(moved.linkEndings.size).toBe(0);
  expect(moved.moves.get(promise.id)?.when).toBe("2026-10-08");
  expect(
    endingsOf(
      batches,
      () => true,
      times,
      new Map([[promise.id, "2026-10-05T00:00:00.000Z"]])
    ).linkEndings.size
  ).toBe(0);
});

test("only open steps are re-judged after v4, and planned evidence can move a dated meeting", () => {
  const planned = {
    ...sent,
    modality: "plan",
    quote: "Our 1pm meeting with Iona has moved to 8 October",
  };
  const moved = {
    ...link(promise.id, sent.id, planned.quote),
    relation: "moved" as const,
    when: "2026-10-08",
  };
  const shown = { later: [planned], open: [promise] };
  expect(keptLinks({ links: [moved] }, shown)).toEqual([moved]);
  expect(keptLinks({ links: [{ ...moved, relation: "ends" }] }, shown)).toEqual(
    []
  );
});

const meeting = {
  ...original,
  quote: "Meet Iona at one",
  subjects: ["person:iona"],
  text: "Meet Iona at one",
  when: promise.day,
};
const task = (i: number, text: string) => ({
  ...meeting,
  at: sent.at,
  date: sent.day,
  id: step(i + 8, sent.at, text).id,
  quote: `She said: ${text} after the meeting.`,
  text,
  type: "to_do" as const,
  unit: "unit_000000000009",
});
const earlierTask = task(0, "Send the minutes");
const laterTask = task(1, "Request the figures");
const tasks = [earlierTask, laterTask];
const followupLink = {
  earlier: meeting.id,
  followups: tasks.map((t) => t.text),
  later: call.id,
  quote: "We met. Send the minutes. Request the figures.",
  relation: "ended_with_followups" as const,
};
const evidence = { ...followupLink, at: call.at };
const retireTasks = (...selected: typeof tasks) =>
  new Map(
    selected.map((t) => [
      t.id,
      { at: t === laterTask ? unrelated.at : sent.at, why: "outdated" },
    ])
  );
const meetingLine = {
  ...matter,
  areas: [],
  name: "Meeting with Iona",
  projects: [],
  steps: [{ ref: meeting.id }],
};
const today = "2026-10-20";
const direction = {
  at: unrelated.at,
  by: "life" as const,
  goal: "Finish the review",
  laterShown: [call.id],
  prompt: DIRECTIONS_PROMPT,
  steps: [meeting.id],
};
const arrival = {
  ...meeting,
  at: sent.at,
  date: sent.day,
  id: sent.id,
  subjects: [],
  text: "The minutes were sent and the figures requested.",
  type: "news" as const,
};
const meetingEndings = (
  changes: Partial<{ relation: "ends"; judgedAt: string }> = {}
) => new Map([[meeting.id, { ...evidence, ...changes }]]);
const move = (judgedAt?: string) =>
  new Map([[meeting.id, { at: call.at, judgedAt, when: "2026-10-25" }]]);
const meetingView = (
  extra: Partial<MatterRecords> = {},
  ownTasks: typeof tasks | null = []
) => {
  const line = {
    ...meetingLine,
    steps: [
      ...meetingLine.steps,
      ...(ownTasks ?? []).map((t) => ({ ref: t.id })),
    ],
  };
  const other = {
    ...meetingLine,
    id: "matter_0000000000b1",
    name: "Follow-up work",
    steps: tasks
      .filter((t) => !ownTasks?.includes(t))
      .map((t) => ({ ref: t.id })),
  };
  const book = matterBookOf(
    {
      matters: ownTasks === null ? [] : [line, other],
      offered: new Set(tasks.map((t) => t.id)),
    },
    {
      ...records,
      linkEndings: meetingEndings(),
      observations: [meeting, ...tasks],
      ...extra,
    },
    today
  );
  const view = book.find(
    (m) => m.id === (ownTasks === null ? meeting.id : matter.id)
  );
  if (!view) {
    throw new Error("missing meeting");
  }
  return view;
};

test("a meeting without follow-ups can stay open, move or end", () => {
  expect(meetingView({ linkEndings: new Map() }).open).toBe(true);
  expect(
    meetingView({
      linkEndings: new Map(),
      moves: move(),
    }).openSteps[0]?.when
  ).toBe("2026-10-25");
  expect(
    meetingView({
      linkEndings: meetingEndings({ relation: "ends" }),
    }).open
  ).toBe(false);
});

test("follow-up evidence names only tasks quoted in the meeting's evidence", () => {
  const shown = {
    later: [{ ...call, quote: followupLink.quote }],
    open: [promise],
  };
  expect(keptLinks({ links: [followupLink] }, shown)).toEqual([followupLink]);
  for (const followups of [
    ["Send the minutes", "Book a flight"],
    ["Send the minutes", "Send the minutes"],
  ]) {
    expect(
      keptLinks({ links: [{ ...followupLink, followups }] }, shown)[0]
    ).not.toHaveProperty("followups");
  }
});

test("the meeting stays open until every quoted task ends, even with tasks elsewhere or only partly placed", () => {
  expect(
    meetingView({
      retired: new Map([[meeting.id, { at: sent.at, why: "outdated" }]]),
    })
  ).toMatchObject({
    followupEvidence: [{ earlier: meeting.id, ref: call.id }],
    open: true,
    openSteps: [],
  });
  expect(
    meetingView({
      observations: [meeting, earlierTask],
      retired: retireTasks(earlierTask),
    })
  ).toMatchObject({ open: true });
  expect(meetingView({}, tasks).openSteps.map((s) => s.ref)).toEqual(
    tasks.map((t) => t.id)
  );
  for (const ownTasks of [tasks, [earlierTask], [], null]) {
    expect(
      meetingView({ retired: retireTasks(earlierTask) }, ownTasks).open
    ).toBe(true);
    expect(
      meetingView({ retired: retireTasks(...tasks) }, ownTasks)
    ).toMatchObject({
      followupEnd: { at: unrelated.at },
      open: false,
      status: "done",
    });
  }
});

test("the meeting needs distinct task observations and retains uncertainty from an earlier task", () => {
  const retired = retireTasks(...tasks);
  const combined = {
    ...earlierTask,
    quote: tasks.map((t) => t.text).join(" and "),
  };
  expect(
    meetingView({ observations: [meeting, combined], retired }, null).open
  ).toBe(true);
  const earlierEnd = { ...evidence, at: sent.at, relation: "ends" as const };
  const mixed: MatterRecords["linkEndings"] = new Map([
    ...meetingEndings(),
    [earlierTask.id, earlierEnd],
  ]);
  expect(
    meetingView({ linkEndings: mixed, retired: retireTasks(laterTask) }, null)
  ).toMatchObject({
    followupEnd: { at: unrelated.at },
    open: false,
    status: "probably_done",
  });
});

test("settled meeting follow-ups preserve an unrelated promise’s provisional ending", () => {
  const other = task(7, "Get a quote");
  const linkEndings = meetingEndings();
  linkEndings.set(other.id, { ...evidence, at: sent.at, relation: "ends" });
  const settled = meetingView(
    {
      linkEndings,
      observations: [meeting, ...tasks, other],
      retired: retireTasks(...tasks),
    },
    [other]
  );
  expect(settled.status).toBe("probably_done");
});

test("an owner's later report is shown even for a named matter; resolution uses its evidence date", () => {
  const lone = meetingView({ directions: [direction] }, null);
  const due = (observations: Observation[], laterShown = [call.id]) =>
    isDirectionDue(
      lone,
      { ...direction, laterShown },
      () => laterShownOf(lone, observations, (r) => r).map((o) => o.id),
      today
    );
  expect(
    laterShownOf(meetingView(), [arrival], (r) => r).map((o) => o.id)
  ).toEqual([call.id, arrival.id]);
  expect(due([])).toBe(false);
  expect(due([arrival])).toBe(true);
  expect(due([arrival], [call.id, arrival.id])).toBe(false);
  expect(
    meetingView({
      directions: [{ ...direction, endingRecords: [arrival.id] }],
      observations: [meeting, arrival],
    })
  ).toMatchObject({ followupEnd: { at: arrival.at }, open: false });
});

test("late-discovered moves and follow-ups invalidate a direction written after the evidence", () => {
  const judgedAt = "2026-10-06T01:00:00Z";
  for (const extra of [
    { linkEndings: meetingEndings({ judgedAt }) },
    {
      linkEndings: new Map(),
      moves: move(judgedAt),
    },
  ]) {
    expect(
      isDirectionDue(
        meetingView({ ...extra, directions: [direction] }),
        direction,
        () => [call.id],
        today
      )
    ).toBe(true);
  }
});
