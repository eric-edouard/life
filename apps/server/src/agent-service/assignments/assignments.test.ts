import { afterEach, expect, test as it, setSystemTime, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentOf,
  assignmentOf,
  assignmentOfOwnerRequest,
  currentAssignmentOf,
  handedCountOf,
  handedSteps,
  openTurn,
  queuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { gitOut } from "../../core/git";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings, settings } from "../../core/settings";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import type { EventFilter } from "../../records/registered-agent";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import { pollAnswers } from "../owner-requests/answer-poll";
import {
  pendingOwnerRequestsOf,
  submitAgentRequest,
  withdrawOpenRequests,
} from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  writeWait,
} from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  asgOf,
  flush,
  markHanded,
  matterView,
  on,
  pastFirstRequest,
  seeding,
  setup,
  started,
  withMatters,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "../wakes/agent-service-polls";
import { agentWakesOf, routeOf } from "../wakes/event-queue";
import { steerRunningTurns } from "../wakes/steer-running-turns";
import { wakeDue } from "../wakes/wake-due";
import {
  openAssignment,
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
  writeSubject,
} from "./assignment-writes";

// Assignments of one agent keep apart (agents and matters, PR 1): a turn consumes only its own assignment's events, and
// nothing from before an assignment was opened is new to it.

afterEach(() => {
  setSystemTime();
  rmSync(OWNER_REQUESTS, { force: true });
});

it("a turn on one assignment never consumes another's events", async () => {
  const { agentService, end, waiting } = setup();
  const id = await waiting();
  const first = asgOf(agentService, id);
  const second = openAssignment(agentService, id, {
    matter: "obs_test_b",
    openedBy: "owner",
  });
  for (const [assignment, eventId] of [
    [first, "e1"],
    [second, "e2"],
  ] as const) {
    seeding(agentService.db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'message.received', '{}', ?)",
      [assignment, eventId, clock().toISOString()]
    );
  }
  advance(HOUR);
  await wakeDue(agentService);
  // The agent's one turn runs on one of the two; it ends with its set_assignment_wake_conditions.
  const ran = agentService.db
    .query<{ assignment_id: string }, []>(
      "select assignment_id from turn order by id desc limit 1"
    )
    .get()?.assignment_id;
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await end(id);
  const [mine, other] = ran === first ? ["e1", "e2"] : ["e2", "e1"];
  const row = (eventId: string) =>
    agentService.db
      .query<{ consumed_at: string | null; handed: number }, [string]>(
        `select ${handedCountOf("event")} as handed, consumed_at from event where event_id = ?`
      )
      .get(eventId);
  expect(row(mine)?.consumed_at).not.toBeNull();
  expect(row(other)).toEqual({ consumed_at: null, handed: 0 });
});

it("an event from before an assignment was opened never wakes it", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  const mine = currentAssignmentOf(agentService.db, id);
  const event = (eventId: string, at: string) => ({
    at,
    eventId,
    matchable: { channel: "whatsapp", chat: "Test Ana", fromMe: false },
    payload: {},
  });
  const people = await readPeople();
  const wakes = (e: ReturnType<typeof event>) =>
    agentWakesOf(agentService.db, mine ? [mine] : [], people, [e]);
  // `waiting` opened the assignment now, T0: an event a minute older was heard before it.
  expect(wakes(event("before", ahead(-MIN)))).toEqual([]);
  expect(wakes(event("after", ahead(MIN)))).toEqual([
    { assignment: mine?.id ?? "", eventId: "after", payload: {} },
  ]);
});

// A turn names one matter; an event goes to one assignment per agent (agents and matters, PR 2). Made-up agents,
// matters, chats and notes; a second assignment on one agent is opened by hand.

const MATTERS = [
  matterView("mat_a", ["obs_a1", "obs_a2"]),
  matterView("mat_b", ["obs_b1"]),
];

const THREE_HOURS = 3 * HOUR;
const ONE_SECOND = 1000;

/** A second assignment of agent `id`, on matter `mat_<x>`, waiting for `events` until `until`, with its notes. */
function onMatter(
  agentService: AgentService,
  id: string,
  x: string,
  opts: { events?: EventFilter[]; until: number }
) {
  const s = openAssignment(agentService, id, {
    matter: `mat_${x}`,
    openedBy: "owner",
  });
  writeWait(
    agentService.db,
    s,
    { events: opts.events ?? [], reason: "r", until: ahead(opts.until) },
    false
  );
  const row = assignmentOf(agentService.db, s);
  if (row) {
    replaceMatterWorkNotes(agentService, row, `Notes of matter ${x}`);
  }
  return s;
}

it("routeOf: one wake per event and agent; a matter's wait before the agent's own, then the first opened; another agent keeps its own", () => {
  const holders = new Map([
    ["own", { agent: "a", isOwn: true, openedAt: "1" }],
    ["m1", { agent: "a", isOwn: false, openedAt: "2" }],
    ["m2", { agent: "a", isOwn: false, openedAt: "3" }],
    ["b", { agent: "b", isOwn: true, openedAt: "1" }],
  ]);
  const wake = (assignment: string, eventId = "e") => ({ assignment, eventId });
  const route = (...wakes: ReturnType<typeof wake>[]) =>
    routeOf(wakes, holders).map((w) => `${w.eventId}:${w.assignment}`);
  expect(route(wake("own"), wake("m2"), wake("m1"))).toEqual(["e:m1"]);
  expect(route(wake("own"))).toEqual(["e:own"]);
  expect(route(wake("m1"), wake("b"), wake("m2", "f"))).toEqual([
    "e:m1",
    "e:b",
    "f:m2",
  ]);
});

// Regression: an event two waits of one agent want is one wake, for its matter; another agent listening is woken too.
it("a message two waits of one agent match is queued once, for its matter; a second agent waiting for it is woken too", async () => {
  const { agentService, waiting, write } = setup();
  agentService.embedder = null;
  const id = await waiting();
  const other = await waiting();
  const matter = onMatter(agentService, id, "a", {
    events: [ANA],
    until: HOUR,
  });
  await withMatters(MATTERS, async () => {
    await pollMessages(agentService, readPeopleOnce());
    advance(MIN);
    const m = write();
    await pollMessages(agentService, readPeopleOnce());
    const queuedFor = (eventId: string) =>
      agentService.db
        .query<{ assignment_id: string }, [string]>(
          "select assignment_id from event where event_id = ? order by assignment_id"
        )
        .all(eventId)
        .map((r) => r.assignment_id);
    expect(queuedFor(m)).toEqual(
      [matter, asgOf(agentService, other)].toSorted()
    );
  });
});

// A resumed deadline needs a prior turn on this matter, separate from the agent's own session.
async function startMatter(
  t: ReturnType<typeof setup>,
  id: string,
  assignment: string,
  matter: string,
  until: number
) {
  const { agentService, fake } = t;
  writeWait(
    agentService.db,
    assignment,
    { events: [], reason: "r", until: ahead(-MIN) },
    false
  );
  await withMatters([matterView(matter, [])], () => wakeDue(agentService));
  await flush();
  expect(openTurn(agentService.db, id)?.assignment_id).toBe(assignment);
  expect(fake.said.at(-1)?.ref).not.toBe(fake.said[0]?.ref);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [],
    reason: "r",
    until: ahead(until),
  });
  await t.end(id);
  return fake.said.at(-1)?.ref;
}

// Regression: one agent's assignments wake on their own deadlines, one at a time, each wake naming its matter.
it("an assignment whose deadline passes gets a deadline turn naming its matter, with its record and its notes only, while the agent's other assignment waits; then the other", async () => {
  const t = setup();
  const { agentService, end, fake, waiting } = t;
  const id = await waiting(3 * HOUR);
  const a = onMatter(agentService, id, "a", { until: HOUR });
  const sessionA = await startMatter(t, id, a, "mat_a", HOUR);
  const b = onMatter(agentService, id, "b", { until: HOUR + 30 * MIN });
  const sessionB = await startMatter(t, id, b, "mat_b", HOUR + 30 * MIN);
  expect(fake.said.at(-1)?.message).toContain("Matter mat_b (mat_b)");
  expect(sessionB).not.toBe(sessionA);
  const before = fake.said.length;
  await withMatters(MATTERS, async () => {
    advance(2 * HOUR);
    await wakeDue(agentService);
    const turns = () =>
      agentService.db
        .query<{ assignment_id: string; cause: string }, []>(
          "select assignment_id, cause from turn order by id"
        )
        .all();
    // One turn at a time: b is due too; a's running turn is told so, and b's own turn comes once a's ends.
    expect(turns().slice(before)).toEqual([
      { assignment_id: a, cause: "deadline" },
    ]);
    await flush();
    await steerRunningTurns(agentService);
    expect(fake.steered.at(-1)?.text).toContain(
      `Assignment ${b} (matter mat_b): `
    );
    expect(fake.said.at(-1)?.ref).toBe(sessionA);
    const wake = fake.said.at(-1)?.message ?? "";
    expect(wake).toContain("Woken by the agent service: deadline.");
    expect(wake).toContain('"id":"mat_a"');
    expect(wake).toContain("Next step of mat_a");
    expect(wake).not.toContain("mat_b");
    expect(wake).not.toContain("sweep what happened");
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [],
      reason: "r",
      until: ahead(DAY),
    });
    await end(id);
    await wakeDue(agentService);
    expect(turns().slice(before + 1)).toEqual([
      { assignment_id: b, cause: "deadline" },
    ]);
    expect(fake.said.at(-1)?.ref).toBe(sessionB);
    expect(fake.said.at(-1)?.message).toContain('"id":"mat_b"');
    expect(fake.said.at(-1)?.message).not.toContain("mat_a");
  });
});

it("a matter's card takes its matter as subject (stored as its newest step), refuses another matter's, and his answer is queued for that assignment", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  const a = onMatter(agentService, id, "a", { until: HOUR });
  const row = assignmentOf(agentService.db, a);
  if (!row) {
    throw new Error("no assignment");
  }
  const card = (subject?: string) => ({
    ask: "Decide it",
    context: "A made-up reason to ask.",
    deadline: ahead(DAY),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: order it?",
    push: "none" as const,
    recommended: "yes",
    title: "a test",
    ...(typeof subject === "string" && subject !== "" ? { subject } : {}),
  });
  await pastFirstRequest(agentService, row);
  await withMatters(MATTERS, async () => {
    await expect(
      submitAgentRequest(agentService, row, card("obs_b1"))
    ).rejects.toThrow("is not on a matter you hold");
    const { id: asked } = await submitAgentRequest(agentService, row, card());
    const d = agentQuestionsNow().find((x) => x.id === asked);
    expect(d?.subject).toBe("obs_a2");
    expect(assignmentOfOwnerRequest(agentService.db, d ?? { id: asked })).toBe(
      a
    );
    // The agent's own assignment has no card yet: its own first card is its own.
    expect(
      pendingOwnerRequestsOf(agentService.db, on(agentService, id))
    ).toEqual([]);
    await withdrawOpenRequests(agentService.db, row, "test over");
  });
});

it("after a turn the agent service commits the agent's home and the assignment's folder in his agents repo", async () => {
  const repo = mkdtempSync(join(tmpdir(), "life-agents-"));
  gitOut(repo, ["init", "-q"]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  mkdirSync(join(repo, "worker"));
  writeFileSync(join(repo, "worker", "AGENTS.md"), "Test rules");
  writeFileSync(join(repo, "elsewhere.md"), "not the agent service's");
  const was = settings().agentService;
  setSettings({ agentService: { agentsRepo: repo } });
  try {
    const { agentService, end } = setup();
    const id = register(agentService, {
      brief: "Test brief",
      folder: join(repo, "worker"),
      runtime: "fake",
    });
    await wakeDue(agentService);
    replaceMatterWorkNotes(agentService, on(agentService, id), "Test notes");
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [],
      reason: "r",
      until: ahead(HOUR),
    });
    await end(id);
    expect(gitOut(repo, ["log", "--format=%s"])).toBe(
      `agent service: ${id}'s turn on ${asgOf(agentService, id)}`
    );
    expect(
      gitOut(repo, ["show", "--name-only", "--format="]).split("\n").toSorted()
    ).toEqual(["worker/AGENTS.md"]);
  } finally {
    setSettings({ agentService: was ?? null });
  }
});

// The verdict's rework on PR 2: ownership is enforced where a card or a turn's outcome is written. Made-up agent,
// matters and cards; `own` is the agent's own assignment, `onA` its assignment on a made-up matter.

const yesNo = (subject?: string) => ({
  ask: "Decide it",
  context: "A made-up reason to ask.",
  deadline: ahead(DAY),
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  question: "Test: order it?",
  push: "none" as const,
  recommended: "yes",
  title: "a test",
  ...(typeof subject === "string" && subject !== "" ? { subject } : {}),
});

async function twoAssignments() {
  const t = setup();
  const id = await t.waiting(THREE_HOURS);
  const a = onMatter(t.agentService, id, "a", { until: HOUR });
  const row = (s: string) => {
    const r = assignmentOf(t.agentService.db, s);
    if (!r) {
      throw new Error(`no ${s}`);
    }
    return r;
  };
  const own = () => row(asgOf(t.agentService, id));
  const planIds = [
    await pastFirstRequest(t.agentService, own()),
    await pastFirstRequest(t.agentService, row(a)),
  ];
  return { ...t, id, onA: () => row(a), own, planIds };
}

// Full-power turns can withdraw an unedited card from another assignment of the same agent; other agents' and owner-edited cards stay refused.
it("a full-power turn can withdraw an unedited card of its agent's other assignment, never another agent's or an owner-edited card", async () => {
  const { agentService, onA, own, waiting } = await twoAssignments();
  const otherId = await waiting(THREE_HOURS);
  const other = assignmentOf(agentService.db, asgOf(agentService, otherId));
  if (!other) {
    throw new Error("no other assignment");
  }
  await withMatters(MATTERS, async () => {
    const { id: card } = await submitAgentRequest(agentService, onA(), yesNo());
    await expect(
      submitAgentRequest(agentService, other, { why: "test", withdraw: card })
    ).rejects.toThrow("is not a card of this agent");
    expect(agentQuestionsNow().find((d) => d.id === card)?.state).toBe("open");

    await submitAgentRequest(agentService, own(), {
      why: "obsolete",
      withdraw: card,
    });
    expect(agentQuestionsNow().find((d) => d.id === card)?.state).toBe(
      "withdrawn"
    );

    const { id: edited } = await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: onA().agent_id,
        ask: "Send it",
        context: "A made-up draft.",
        deadline: ahead(DAY),
        draft: {
          channel: "whatsapp",
          styleDigest: "none",
          text: "Original agent draft",
          to: "Test Ana",
        },
        onSilence: "wait",
        options: [
          { id: "send", label: "Send", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        push: "none",
        question: "Send this?",
        title: "Synthetic draft",
      },
      clock(),
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "120363@g.us",
          styleDigest: "none",
          text: "Original agent draft",
          to: "Test Ana",
        }),
      {
        assignment: onA().id,
        claim: (_subject, _matter, _id, _replacing, write) =>
          write({ assignment: onA().id }),
      }
    );
    await editDraftByHand(
      edited,
      { bubbles: [{ i: 0, text: "Owner edit" }] },
      clock()
    );
    await expect(
      submitAgentRequest(agentService, own(), { why: "test", withdraw: edited })
    ).rejects.toThrow("own edits or a pending change request");
    expect(agentQuestionsNow().find((d) => d.id === edited)?.state).toBe(
      "open"
    );
    await withdrawOpenRequests(agentService.db, onA(), "test over");
  });
});

// Regression: a card's owner was worked out from anchors, so a step its agent's other assignment was handed later took
// the card over: its answer and routing. The agent service keeps which assignment asked it.
it("a card stays its asking assignment's when its subject is later anchored on the agent's other one; his answer wakes the asker", async () => {
  const t = await twoAssignments();
  const { agentService, onA, planIds } = t;
  const b = assignmentOf(
    agentService.db,
    onMatter(agentService, t.id, "b", { until: HOUR })
  );
  if (!b) {
    throw new Error("no assignment on b");
  }
  const own = () => b;
  planIds.push(await pastFirstRequest(agentService, b));
  await withMatters(MATTERS, async () => {
    await pollAnswers(agentService);
    const { id: card } = await submitAgentRequest(
      agentService,
      own(),
      yesNo("obs_b1")
    );
    seeding(agentService.db).run(
      "insert into anchor (assignment_id, step, added_at) values (?, 'obs_b1', ?)",
      [onA().id, clock().toISOString()]
    );
    advance(ONE_SECOND);
    await answerSubmittedRequest(card, ["yes"]);
    advance(ONE_SECOND);
    await pollAnswers(agentService);
    const answered = (s: string) =>
      queuedEvents(agentService.db, s)
        .map((e) => e.event_id)
        .filter((e) => !planIds.some((p) => e === `${p}.answered`));
    expect(answered(own().id)).toEqual([`${card}.answered`]);
    expect(answered(onA().id)).toEqual([]);
    // onA asked only its plan: the card stays the asker's.
    const saved = agentQuestionsNow().find((d) => d.id === card);
    expect(
      saved ? assignmentOfOwnerRequest(agentService.db, saved) : undefined
    ).toBe(b.id);
  });
});

// Regression: closing one assignment marked its agent's running turn on another as finished.
it("closing one assignment during a turn on another leaves that turn and its events as they were", async () => {
  const { agentService, end, id, onA, own } = await twoAssignments();
  advance(3 * HOUR + MIN);
  seeding(agentService.db).run("delete from turn where assignment_id = ?", [
    onA().id,
  ]);
  const ownEvent = "test-own-event";
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'message.received', '{}', ?)",
    [own().id, ownEvent, clock().toISOString()]
  );
  markHanded(agentService, own().id, ownEvent);
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at) values (?, ?, ?, 'event', ?, ?)",
    [
      id,
      own().id,
      agentOf(agentService.db, id)?.session ?? null,
      clock().toISOString(),
      clock().toISOString(),
    ]
  );
  await closeAssignment(agentService, onA().id, "test: its matter is done");
  expect(openTurn(agentService.db, id)?.outcome).toBeNull();
  await end(id);
  // Reminded, not ended: its handed event is still its own to act on.
  expect(openTurn(agentService.db, id)?.reminded_at).not.toBeNull();
  expect(
    agentService.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where event_id = ?"
      )
      .get(ownEvent)?.consumed_at
  ).toBeNull();
});

// Regression: "new since your last turn" went by a step's instant, so a step learned late about an earlier hour was
// never shown, and a failed turn moved the cut.
it("a wake lists the matter's steps the assignment was never shown: one learned late shows; a failed turn shows them again", async () => {
  const { agentService, end, fake, id, onA, own } = await twoAssignments();
  // Its own assignment waits beyond the test.
  writeWait(
    agentService.db,
    own().id,
    { events: [], reason: "r", until: ahead(7 * DAY) },
    false
  );
  const views = (steps: string[]) => [
    matterView("mat_a", steps, "2026-11-01T08:00:00.000Z"),
  ];
  const wakeOnA = async (steps: string[]) => {
    advance(2 * HOUR);
    writeWait(
      agentService.db,
      onA().id,
      { events: [], reason: "r", until: ahead(-MIN) },
      false
    );
    await withMatters(views(steps), () => wakeDue(agentService));
    return fake.said.at(-1)?.message ?? "";
  };
  expect(await wakeOnA(["obs_a1", "obs_a2"])).toContain("obs_a2 (to_do)");
  await end(id, true);
  // Failed: handed again.
  expect(await wakeOnA(["obs_a1", "obs_a2"])).toContain("obs_a2 (to_do)");
  await setAssignmentWakeConditions(agentService, onA(), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await end(id);
  const after = await wakeOnA(["obs_a1", "obs_a2", "obs_a3"]);
  expect(after).not.toContain("obs_a2 (to_do)");
  // A step Life learned since, about an hour before every turn, is new to it.
  expect(after).toContain("obs_a3 (to_do)");
});

/** Wakes assignment `s` on its deadline, the book holding `views`, its agent's own waiting beyond: the wake's text. */
async function deadlineWake(
  t: Awaited<ReturnType<typeof twoAssignments>>,
  views: ReturnType<typeof matterView>[]
) {
  advance(2 * HOUR);
  writeWait(
    t.agentService.db,
    t.own().id,
    { events: [], reason: "r", until: ahead(7 * DAY) },
    false
  );
  writeWait(
    t.agentService.db,
    t.onA().id,
    { events: [], reason: "r", until: ahead(-MIN) },
    false
  );
  await withMatters(views, () => wakeDue(t.agentService));
  return t.fake.said.at(-1)?.message ?? "";
}

// Regression: a resumed wake showed 8 steps and counted every step of the matter as shown.
it("a resumed wake shows the newest 8 of 12 new steps; the other 4 are listed next time", async () => {
  const t = await twoAssignments();
  const session = await startMatter(t, t.id, t.onA().id, "mat_a", HOUR);
  const refs = Array.from({ length: 12 }, (_, i) => `obs_a${i + 1}`);
  const first = await deadlineWake(t, [matterView("mat_a", refs)]);
  expect(t.fake.said.at(-1)?.ref).toBe(session);
  expect(first).toContain("obs_a12 (to_do)");
  expect(first).toContain("obs_a5 (to_do)");
  expect(first).not.toContain("obs_a4 (to_do)");
  expect(first).toContain("(and 4 older, listed next time");
  await setAssignmentWakeConditions(t.agentService, t.onA(), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await t.end(t.id);
  const next = await deadlineWake(t, [matterView("mat_a", refs)]);
  for (const ref of ["obs_a1", "obs_a4"]) {
    expect(next).toContain(`${ref} (to_do)`);
  }
  expect(next).not.toContain("obs_a5 (to_do)");
});

// Regression: a turn ending after his re-point put back what it was shown of the old subject.
it("a turn ending after a re-point keeps nothing of the old subject: its matter and what it was shown are the new one's", async () => {
  const t = await twoAssignments();
  await deadlineWake(t, MATTERS);
  writeSubject(t.agentService, t.id, t.onA().id, "mat_b");
  await setAssignmentWakeConditions(t.agentService, t.onA(), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await t.end(t.id);
  expect(t.onA().matter_id).toBe("mat_b");
  expect([...handedSteps(t.agentService.db, t.onA().id)]).toEqual([]);
  const next = await deadlineWake(t, MATTERS);
  expect(next).toContain("obs_b1 (to_do)");
  expect(next).not.toContain("mat_a");
});

// Regression (21 Nov 2026): a card on a step its agent's other assignment holds was refused; it is filed under that one.
it("a card on a step another assignment of its agent is anchored on is filed under that assignment", async () => {
  const { agentService, onA, own } = await twoAssignments();
  await withMatters(MATTERS, async () => {
    const { id: card } = await submitAgentRequest(
      agentService,
      own(),
      yesNo("obs_a1")
    );
    const saved = agentQuestionsNow().find((d) => d.id === card);
    expect(
      saved ? assignmentOfOwnerRequest(agentService.db, saved) : null
    ).toBe(onA().id);
    expect(pendingOwnerRequestsOf(agentService.db, own())).toEqual([]);
    await withdrawOpenRequests(agentService.db, onA(), "test over");
  });
});

// Regression: a fresh turn read its matter twice, once for what it was shown and once for its packet.
it("a fresh turn counts as shown exactly the steps its packet held, though the matter grew between reads", async () => {
  const t = setup();
  const matters = await import("../../memory/matters/matters");
  let reads = 0;
  const book = spyOn(matters, "readMatterBook").mockImplementation(() => {
    reads += 1;
    const refs = Array.from({ length: reads }, (_, i) => `obs_f${i + 1}`);
    return Promise.resolve([matterView("mat_f", refs)]);
  });
  try {
    const id = await started(t.agentService, "obs_f1");
    const packet = t.fake.said.at(-1)?.message ?? "";
    await setAssignmentWakeConditions(t.agentService, on(t.agentService, id), {
      events: [],
      reason: "r",
      until: ahead(HOUR),
    });
    await t.end(id);
    expect(
      [...handedSteps(t.agentService.db, asgOf(t.agentService, id))].sort()
    ).toEqual([...new Set(packet.match(/obs_f\d+/g))].sort());
  } finally {
    book.mockRestore();
  }
});

// Regression: WAL with synchronous normal can lose a commit on a crash of the Mac, so a card's owner row written before
// the card could vanish while the card stays.
it("the agent service's store syncs every commit to disk", () => {
  const db = openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-sync-")), "d.sqlite")
  );
  expect(db.query("pragma synchronous").get()).toEqual({ synchronous: 2 });
  db.close();
});

// Regression (life#764): a card whose write failed took back its owner row later, after an await, and the agent service stopping
// between its commit and the card left an owner with no card. Owner and card are now one transaction: a failed write
// takes back only its own rows, at once.
it("a card whose write fails leaves no card, and the next ask on that step holds it", async () => {
  const { agentService, onA } = await twoAssignments();
  const files = await import("../../core/jsonl");
  const write = spyOn(files, "appendJsonl").mockImplementationOnce(() => {
    throw new Error("test: disk full");
  });
  try {
    await withMatters(MATTERS, async () => {
      await expect(
        submitAgentRequest(agentService, onA(), yesNo("obs_a2"))
      ).rejects.toThrow("test: disk full");
      const { id: card } = await submitAgentRequest(
        agentService,
        onA(),
        yesNo("obs_a2")
      );
      const saved = agentQuestionsNow().find((d) => d.id === card);
      expect(
        saved ? assignmentOfOwnerRequest(agentService.db, saved) : null
      ).toBe(onA().id);
    });
  } finally {
    write.mockRestore();
  }
});

// Catch-up review of PR 841: a card on a step of an assignment's matter found the smaller matter sharing that step, so
// it was refused or filed elsewhere. A subject on a matter the agent holds is that matter.
it("a card on a step its assignment's matter shares with a smaller matter is filed there, on that matter", async () => {
  const { agentService, onA } = await twoAssignments();
  const matters = [...MATTERS, matterView("mat_small", ["obs_a2"])];
  await withMatters(matters, async () => {
    const { id: card } = await submitAgentRequest(
      agentService,
      onA(),
      yesNo("obs_a2")
    );
    const saved = agentQuestionsNow().find((d) => d.id === card);
    expect(
      saved ? assignmentOfOwnerRequest(agentService.db, saved) : null
    ).toBe(onA().id);
    expect(saved?.matter).toBe("mat_a");
  });
});

// Regression: a closed assignment kept its anchors, so it refused its agent's other assignment a step it can never ask on.
it("a step goes to its sibling assignment while that one is open, and is free once it closes", async () => {
  const { agentService, onA, own } = await twoAssignments();
  // The worker takes a matter under no project: once A closes, its own assignment.
  await withMatters(MATTERS, async () => {
    const { id: first } = await submitAgentRequest(
      agentService,
      own(),
      yesNo("obs_a1")
    );
    const saved = agentQuestionsNow().find((d) => d.id === first);
    expect(
      saved ? assignmentOfOwnerRequest(agentService.db, saved) : null
    ).toBe(onA().id);
    // Its line names the assignment it is filed under, not the one that asked.
    expect(saved?.assignment).toBe(onA().id);
    await closeAssignment(agentService, onA().id, "test: its matter is done");
    const { id: card } = await submitAgentRequest(
      agentService,
      own(),
      yesNo("obs_a1")
    );
    expect(
      pendingOwnerRequestsOf(agentService.db, own()).map((d) => d.id)
    ).toEqual([card]);
  });
});

// Regression (28 Nov 2026): the tax card was withdrawn so a bill's could be asked, both on the agent's own assignment.
// Cards never wait on each other, on one matter or across matters (the owner's decision of 19 Dec 2026).
it("independent cards on one assignment are all asked; a newer card on the same matter takes a lapsed one's place", async () => {
  const { agentService, onA, own } = await twoAssignments();
  await withMatters(MATTERS, async () => {
    const tax = await submitAgentRequest(agentService, own(), {
      ...yesNo(),
      title: "tax details",
    });
    const bill = await submitAgentRequest(agentService, own(), {
      ...yesNo(),
      title: "bill",
    });
    expect(
      pendingOwnerRequestsOf(agentService.db, own())
        .map((d) => d.id)
        .sort()
    ).toEqual([tax.id, bill.id].sort());
    const first = await submitAgentRequest(agentService, onA(), {
      ...yesNo(),
      deadline: ahead(HOUR),
    });
    // Past its deadline, a newer card on its matter takes its place.
    setSystemTime(new Date(clock().getTime() + 2 * HOUR));
    try {
      const next = await submitAgentRequest(agentService, onA(), {
        ...yesNo(),
        changed: ["deadline"],
      });
      // Still his until the new card reaches him (card-past-deadline): then it takes its place.
      const delivered = agentQuestionsNow(
        new Date(clock().getTime() + 15 * MIN)
      );
      expect(
        pendingOwnerRequestsOf(agentService.db, onA(), delivered).map(
          (d) => d.id
        )
      ).toEqual([next.id]);
      expect(delivered.find((d) => d.id === first.id)).toMatchObject({
        state: "lapsed",
        supersededBy: next.id,
      });
    } finally {
      setSystemTime();
    }
  });
});
