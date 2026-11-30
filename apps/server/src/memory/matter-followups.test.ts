import { expect, test } from "bun:test";
import type { Episode } from "../records/episode";
import type { Observation } from "../records/observation";
import { keptLinks } from "./links";
import { DIRECTIONS_PROMPT, isDirectionDue } from "./matter-direction-due";
import { matterEndOf } from "./matter-end";
import { laterShownOf } from "./matter-later-records";
import { type MatterRecords, matterBookOf } from "./matter-read";
import type { StepObservation } from "./matter-records";

const matter = { id: "matter_0000000000a1", name: "Meeting with Iona" };
const step = (n: number, at: string, quote: string, type = "promise") => ({
  at,
  day: at.slice(0, 10),
  id: `obs_${String(n).padStart(12, "0")}`,
  quote,
  said_by: "me",
  text: quote,
  type,
});
const promise = step(1, "2026-10-01T10:00:00.000Z", "Meet Iona at one");
const sent = step(2, "2026-10-03T09:00:00.000Z", "Meeting follow-up", "idea");
const unrelated = step(3, "2026-10-04T09:00:00.000Z", "Other work", "idea");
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
        title: "Call with Iona",
        units: ["unit_000000000009"],
        what: "We met. Send the minutes. Request the figures.",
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
const meeting = {
  ...original,
  subjects: ["person:iona"],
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
const retireTasks = (...selected: typeof tasks): MatterRecords["retired"] =>
  new Map(
    selected.map((t) => [
      t.id,
      { at: t === laterTask ? unrelated.at : sent.at, why: "outdated" },
    ])
  );
const meetingLine = {
  ...matter,
  areas: [],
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
  ownTasks: StepObservation[] | null = []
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

test("episode follow-ups retain the original speaker’s ownership on a meeting with nobody named", () => {
  for (const [speaker, own] of [
    ["person:me", true],
    ["unknown:sender", false],
  ] as const) {
    const view = meetingView({
      observations: [{ ...meeting, speaker, subjects: [] }],
    });
    expect(view).toMatchObject({
      hasOwnOpenStep: own,
      open: true,
      openSteps: [],
      with: own ? [] : [speaker],
    });
  }
});

test("follow-up evidence names only tasks quoted in the meeting's evidence", () => {
  const shown = {
    later: [call],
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
      status: "probably_done",
    });
  }
});

test("a quoted task's replacement must end before its meeting ends", () => {
  const replacement = {
    ...task(5, "Send the corrected minutes"),
    unit: "unit_000000000010",
  };
  const retired = new Map([
    ...retireTasks(laterTask),
    [
      earlierTask.id,
      { at: replacement.at, replacedBy: replacement.id, why: "updated" },
    ],
  ]);
  const rec = {
    current: new Set([
      meeting.id,
      call.id,
      ...tasks.map((t) => t.id),
      replacement.id,
    ]),
    observations: [meeting, ...tasks, replacement],
    retired,
  };
  expect(meetingView(rec).open).toBe(true);
  retired.set(replacement.id, { at: unrelated.at, why: "done" });
  expect(meetingView(rec)).toMatchObject({
    followupEnd: { at: unrelated.at },
    open: false,
    status: "probably_done",
  });
});

test("confirmed meeting with cross-matter tasks inherits the last task's Drop", () => {
  const retired = new Map([
    ...retireTasks(earlierTask),
    [meeting.id, { at: call.at, why: "confirmed" }],
    [
      laterTask.id,
      { at: unrelated.at, dropped: true as const, why: "dropped" },
    ],
  ]);
  const closed = meetingView({ retired });
  expect(closed.status).toBe("done");
  expect(matterEndOf(closed)).toEqual({ at: unrelated.at, outcome: "dropped" });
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

test("two meetings resolving out of order and a later direction use the latest actual completion", () => {
  const second = {
    ...meeting,
    at: call.at,
    date: call.day,
    id: step(20, meeting.at, meeting.quote).id,
  };
  const invoice = { ...task(21, "Send invoice"), unit: "unit_000000000010" };
  const report = {
    ...arrival,
    id: step(22, arrival.at, arrival.quote).id,
    quote: "We met. Send invoice.",
    unit: invoice.unit,
  };
  const linkEndings = meetingEndings();
  linkEndings.set(second.id, {
    ...evidence,
    at: report.at,
    earlier: second.id,
    followups: [invoice.text],
    later: report.id,
    quote: report.quote,
  });
  const remaining = task(23, "Review the invoice");
  const late = {
    ...arrival,
    at: "2026-10-08T09:00:00.000Z",
    date: "2026-10-08",
  };
  const early = { ...arrival, at: "2026-10-03T12:00:00.000Z" };
  const read = (
    ordinary: StepObservation[] = [],
    resolution?: StepObservation,
    invoiceDone = true
  ) => {
    const retired = new Map(retireTasks(...tasks));
    if (invoiceDone) {
      retired.set(invoice.id, { at: early.at, why: "done" });
    }
    const held = [second, ...ordinary];
    const observations = [
      meeting,
      ...tasks,
      second,
      invoice,
      report,
      ...ordinary,
      ...(resolution ? [resolution] : []),
    ];
    const directions = resolution
      ? [
          {
            ...direction,
            at: "2026-10-09T09:00:00.000Z",
            endingRecords: [resolution.id],
            steps: [meeting.id, ...held.map((o) => o.id)],
          },
        ]
      : [];
    return matterEndOf(
      meetingView({ directions, linkEndings, observations, retired }, held)
    );
  };
  // The first meeting's tasks finish last, despite the second meeting happening later.
  expect(read()).toEqual({ at: unrelated.at, outcome: "probably_done" });
  expect(read([remaining], late)).toEqual({
    at: late.at,
    outcome: "probably_done",
  });
  expect(read([], early, false)).toEqual({
    at: unrelated.at,
    outcome: "probably_done",
  });
});
