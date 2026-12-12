import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { ASK_TOLD, DECISION_ANSWERED } from "../../events/events";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import { readCorrections } from "../../memory/corrections/corrections";
import {
  automaticAssignmentBlockOf,
  readMattersForAutomaticAssignment,
} from "../../memory/matters/matter-list";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as checks from "../../memory/owner-requests/owner-request-model";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as findRefs from "../../memory/reads/find-refs";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { readAgentTurnContext } from "../assignments/agent-packet";
import {
  endAssignment,
  openAssignment,
  register,
} from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import {
  askDecision,
  withdrawOpenDecisions,
} from "../owner-requests/owner-request-asks";
import { queue, recordHandedWork } from "../store/agent-service-writes";
import {
  asgOf,
  decisionFields as fields,
  markAllHanded,
  matterView,
  on,
  pastFirstDecision,
  seeding,
  setup,
  toDo,
  withBook,
  withMatters,
} from "../test-support/test-desk";
import {
  assignNextMatters,
  closeOverdueAutomaticAssignments,
} from "./assign-next-matters";
import {
  MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS,
  NO_REQUEST_OR_WAIT_OUTCOME,
} from "./automatic-matter-assignment";
import {
  endAgentsOnOverMatters,
  MATTER_DONE_OUTCOME,
} from "./close-over-matter-assignments";
import { wakeDue } from "./wake-due";

// The hand-out's step of the tick, over a fake runtime and a made-up book of matters.

const was = settings().desk;
/** The decisions his inbox hides (a card on a matter that closed): every other open one is shown. */
let hidden = new Set<string>();
let inbox: ReturnType<typeof spyOn>;
beforeEach(() => {
  setSettings({
    desk: { defaultRuntime: "claude", runtimes: {} },
  });
  hidden = new Set();
  // His inbox, made up: the open decisions it shows, as the desk asked them.
  inbox = spyOn(checks, "readRequestsForOwner").mockImplementation(async () =>
    agentQuestionsNow()
      .filter((d) => d.state === "open" && !hidden.has(d.id))
      .map(
        (d) =>
          ({
            about: [],
            asker: d.asker,
            cardVersion: "0000000000000000",
            deadline: d.deadline,
            group: "agent question",
            kind: "agent question",
            matter: null,
            pushId: "",
            ref: d.id,
          }) as never
      )
  );
});
afterEach(() => {
  inbox.mockRestore();
  setSettings({ desk: was ?? null });
  setSystemTime();
  rmSync(DECISIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

const AT = "2026-11-18T09:00:00.000Z";
const matterOf = (id: string, at = AT) => ({
  id,
  nextStep: { kind: "do" as const, text: "Do it" } as never,
  projects: [],
  steps: [{ at, ref: `obs_${id.slice(4)}1` }],
});
/** The gates' facts when every matter passes them. */
const OPEN = {
  decisions: [],
  dismissed: new Set<string>(),
  isHis: () => true,
  isParked: () => false,
};
let MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
const book = () => {
  const reads = { n: 0 };
  return {
    read: () => {
      reads.n += 1;
      return Promise.resolve({ facts: OPEN, matters: MATTERS });
    },
    reads,
  };
};
/** The worker of the last desk made (`deskOf`): it takes every made-up matter (none has a project). */
let worker = "";
/** A test desk with one worker, its own listening waiting a month, so only matters wake it. */
const deskOf = (t = setup()) => {
  t.desk.runtimes = { claude: t.fake.runtime };
  worker = register(t.desk, {
    brief: "Test: a worker",
    folder: t.dir,
    runtime: "claude",
  });
  seeding(t.desk.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [iso(clock().getTime() + 30 * DAY), worker]
  );
  return t.desk;
};
/** The assignments the desk opened itself (the hand-out), oldest first. */
const handedOf = (desk: ReturnType<typeof deskOf>) =>
  desk.db
    .query<{ agent_id: string; id: string }, []>(
      "select id, agent_id from assignment where opened_by = 'desk' order by rowid"
    )
    .all();
/** Assignment `id`'s row: what the door's tools take. */
const byId = (desk: ReturnType<typeof deskOf>, id: string) => {
  const s = assignmentOf(desk.db, id);
  if (!s) {
    throw new Error(`no assignment ${id}`);
  }
  return s;
};
const countOf = (desk: ReturnType<typeof deskOf>, table: string) =>
  desk.db.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()
    ?.n;

test("a look gives the top matters to the agent that takes them, as assignments the desk opened, and none again within 10 minutes", async () => {
  const desk = deskOf();
  const { read, reads } = book();
  const ids = await assignNextMatters(desk, read);
  expect(handedOf(desk)).toEqual(ids.map((id) => ({ agent_id: worker, id })));
  expect(ids.map((id) => byId(desk, id).matter_id)).toEqual(["mat_a", "mat_b"]);
  expect(
    ids.map((id) =>
      desk.db
        .query<{ agent_id: string; lease: string }, [string]>(
          "select agent_id, lease from matter_work where matter_id = ?"
        )
        .get(byId(desk, id).matter_id ?? "")
    )
  ).toEqual([
    { agent_id: worker, lease: "idle" },
    { agent_id: worker, lease: "idle" },
  ]);
  setSystemTime(new Date(clock().getTime() + 9 * MIN));
  expect(await assignNextMatters(desk, read)).toEqual([]);
  expect(reads.n).toBe(1);
});

// Regression (the agents and matters plan, PR 3): the hand-out only assigns. And the work in flight is its one bound
// (his yes of 3 Dec 2026: no pace of cards or of his day): `MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS` at work, a look with no room reads no book.
test("ten matters: a look opens MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS, no agent row and no session; a full look reads nothing; a card frees a slot", async () => {
  const desk = deskOf();
  const agents = countOf(desk, "agent");
  MATTERS = Array.from({ length: 10 }, (_, i) => matterOf(`mat_${i}`));
  try {
    const { read, reads } = book();
    const first = await assignNextMatters(desk, read);
    expect(first).toHaveLength(MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS);
    expect(countOf(desk, "agent")).toBe(agents);
    expect(countOf(desk, "session")).toBe(0);
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(desk, read)).toEqual([]);
    expect(reads.n).toBe(1);
    // A card asked: that one is done working, so the next look takes one more, however many cards wait for him.
    await ask(desk, first[0] ?? "");
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(desk, read)).toHaveLength(1);
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
  expect(handedOf(desk)).toHaveLength(MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS + 1);
});

test("with no agent that takes matters nothing is handed out, no book is read, and the look still counts", async () => {
  const desk = deskOf();
  seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
    worker,
  ]);
  const { read, reads } = book();
  expect(await assignNextMatters(desk, read)).toEqual([]);
  expect(reads.n).toBe(0);
  seeding(desk.db).run("update agent set status = 'active' where id = ?", [
    worker,
  ]);
  setSystemTime(new Date(clock().getTime() + 9 * MIN));
  expect(await assignNextMatters(desk, read)).toEqual([]);
  setSystemTime(new Date(clock().getTime() + 2 * MIN));
  expect(await assignNextMatters(desk, read)).toHaveLength(2);
});

/** The made-up matters as the book holds them. */
const views = () =>
  MATTERS.map((m) =>
    matterView(
      m.id,
      m.steps.map((x) => x.ref)
    )
  );
const ask = (desk: ReturnType<typeof deskOf>, id: string) =>
  withMatters(views(), () =>
    askDecision(desk, byId(desk, id), {
      ...fields("yes"),
      context: "A made-up reason to ask.",
      deadline: iso(clock().getTime() + DAY),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Test: send this?",
      title: "a test",
    })
  );
// Finding 3 of the action pipeline review (20 Nov 2026): a hand-out that ended held its matter 7 days, then the same
// matter, unchanged, was handed out again and he was asked the same thing twice.
test("a matter whose hand-out ended is not handed out again a week later without a new step, and is after one", async () => {
  const desk = deskOf();
  const [first = ""] = await assignNextMatters(desk, book().read);
  await endAssignment(desk, byId(desk, first), "nothing left for me");
  expect(agentOf(desk.db, worker)?.status).toBe("active");
  MATTERS = [matterOf("mat_a")];
  try {
    setSystemTime(new Date(clock().getTime() + 8 * DAY));
    expect(await assignNextMatters(desk, book().read)).toEqual([]);
    MATTERS = [matterOf("mat_a", clock().toISOString())];
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(desk, book().read)).toHaveLength(1);
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
});

test("a handed-out agent's packet says Life handed it the matter, a plain agent's that he gave it; neither asks a plan card", async () => {
  const desk = deskOf();
  const [handed] = await assignNextMatters(desk, book().read);
  const plain = register(desk, {
    brief: "Test brief",
    runtime: "claude",
  });
  const one = await readAgentTurnContext(desk, byId(desk, handed ?? ""), false);
  const two = await readAgentTurnContext(desk, on(desk, plain), false);
  expect(one).toContain("Life handed you this matter");
  // Every card of a handed-out agent lets him drop the matter: it closes in Life on his pick.
  expect(one).toContain(
    'Such a card also offers Drop it, marked `ends: "matter"`'
  );
  expect(two).toContain("Test gave you this.");
  expect(two).not.toContain("Life handed you this matter");
  for (const packet of [one, two]) {
    expect(packet).not.toContain("Start the plan");
  }
  expect(byId(desk, handed ?? "").opened_by).toBe("desk");
});

/** The matters the hand-out may start an agent on (no gate, no hold: `automaticAssignmentBlockOf`), as the real read gives them. */
const readToDo = async () => {
  const { facts, matters } = await readMattersForAutomaticAssignment();
  return {
    facts,
    matters: matters.filter(
      (m) =>
        automaticAssignmentBlockOf(m, {
          ...facts,
          agentFor: () => "agt_000000000001",
          isHeld: () => undefined,
        }) === null
    ),
  };
};

/** The events queued for assignment `id`. */
const queued = (desk: ReturnType<typeof deskOf>, id: string) =>
  desk.db
    .query<{ name: string }, [string]>(
      "select name from event where assignment_id = ?"
    )
    .all(id)
    .map((r) => r.name);

// Regression, 20 Nov 2026: he answered "Done" on a handed-out agent's card about what only he could do; nothing closed
// in Life, so the matter stayed at the top of his ranking and the hand-out would start an agent on it again. His answer
// may wake the agent for one turn; closing its assignment on its matter is `endAgentsOnOverMatters`' alone
// (`matterEndOutcomeOf`): closed matters end any assignment, closing ones only desk-opened; missing matters close
// with MATTER_MISSING_OUTCOME only with a usable, nonempty index. Merged ids follow their target; the standing agent stays.
test("Done on an `ends: matter` card closes the matter: off the matters to do; its assignment is closed by endAgentsOnOverMatters, its agent stays", async () => {
  const desk = deskOf();
  const step = "obs_00000000f001";
  const matterId = "matter_00000000f001";
  // The made-up step a card links opens nothing here: whether its links open is `find-refs.test.ts`'s.
  const refs = spyOn(findRefs, "decisionRefsProblemOf").mockResolvedValue(
    undefined
  );
  await withBook(
    [toDo(step, "I'll pay the plumber")],
    { id: matterId, steps: [step] },
    async () => {
      expect((await readToDo()).matters.map((m) => m.id)).toEqual([matterId]);
      const [handed = ""] = await assignNextMatters(desk, readToDo);
      await wakeDue(desk);
      // The desk reads his answers from here on.
      pollAnswers(desk);
      const { id } = await askDecision(desk, byId(desk, handed), {
        ...fields("done"),
        context: `[The transfer](life:${step}) went out.`,
        deadline: iso(clock().getTime() + DAY),
        onSilence: null,
        options: [
          { ends: "matter", id: "done", label: "Done" },
          { id: "later", label: "Not now" },
        ],
        question: "Did you pay the plumber?",
        subject: matterId,
        title: "Pay the plumber",
      });
      await answerWithResult(
        id,
        { cardVersion: "0000000000000000", options: ["done"] },
        {
          reader: { clientId: "test", kind: "app" as const },
          report: () => undefined,
        }
      );
      expect(readCorrections()).toMatchObject([
        { kind: "outdated", observations: [step] },
      ]);
      expect((await readToDo()).matters).toEqual([]);
      setSystemTime(new Date(clock().getTime() + 1000));
      pollAnswers(desk);
      expect(queued(desk, handed)).toEqual([DECISION_ANSWERED]);
      await endAgentsOnOverMatters(desk);
      expect(byId(desk, handed).outcome).toBe(MATTER_DONE_OUTCOME);
      expect(agentOf(desk.db, worker)?.status).toBe("active");
    }
  ).finally(() => refs.mockRestore());
});

// Regression, 20 Nov 2026 (the debt verdict on PR 1): until the door checks a card's subject and the fold moves matters,
// a card stays with its asker: one agent's card on a step another agent holds fills the asker's slot, not the holder's,
// and his answer wakes the asker.
test("a card on a step another agent holds stays with its asker: its slot, and his answer", async () => {
  const desk = deskOf();
  const [mine, theirs] = ["obs_00000000f041", "obs_00000000f042"];
  await withBook(
    [toDo(mine, "I'll call the roofer"), toDo(theirs, "I'll send the quote")],
    { id: "matter_00000000f041", steps: [mine, theirs] },
    async () => {
      const asker = register(desk, {
        brief: "Test brief",
        matter: mine,
        runtime: "claude",
      });
      const holder = register(desk, {
        brief: "Test brief",
        matter: theirs,
        runtime: "claude",
      });
      await pastFirstDecision(desk, on(desk, asker));
      await pastFirstDecision(desk, on(desk, holder));
      pollAnswers(desk);
      const card = (agent: string, title: string) =>
        askDecision(desk, on(desk, agent), {
          ...fields("yes"),
          context: "A made-up reason to ask.",
          deadline: iso(clock().getTime() + DAY),
          onSilence: null,
          options: [
            { id: "yes", label: "Yes" },
            { id: "later", label: "Not now" },
          ],
          question: "Send the quote?",
          subject: theirs,
          title,
        });
      const { id } = await card(asker, "Send the quote");
      await expect(card(asker, "Send it again")).rejects.toThrow(
        `${asker} already asks ${id}`
      );
      const { id: own } = await card(holder, "The holder's own");
      await answerWithResult(
        id,
        { cardVersion: "0000000000000000", options: ["yes"] },
        {
          reader: { clientId: "test", kind: "app" as const },
          report: () => undefined,
        }
      );
      setSystemTime(new Date(clock().getTime() + 1000));
      pollAnswers(desk);
      // His plan's answer is each one's first; the card's answer is the asker's second, never the holder's.
      expect(queued(desk, asgOf(desk, asker))).toEqual([
        DECISION_ANSWERED,
        DECISION_ANSWERED,
      ]);
      expect(queued(desk, asgOf(desk, holder))).toEqual([DECISION_ANSWERED]);
      await withdrawOpenDecisions(
        desk.db,
        on(desk, holder),
        `test over ${own}`
      );
    }
  );
});

test("an agent's `ends: step` card answered Done wakes it and never ends it", async () => {
  const desk = deskOf();
  const step = "obs_00000000f031";
  await withBook(
    [toDo(step, "I'll send the invoice")],
    { id: "matter_00000000f031", projects: ["test-bakery"], steps: [step] },
    async () => {
      seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
        worker,
      ]);
      const agent = register(desk, {
        brief: "Test brief: the bakery",
        runtime: "claude",
      });
      await pastFirstDecision(desk, on(desk, agent));
      pollAnswers(desk);
      const { id } = await askDecision(desk, on(desk, agent), {
        ...fields("done"),
        context: "A made-up reason to ask.",
        deadline: iso(clock().getTime() + DAY),
        onSilence: null,
        options: [
          { ends: "step", id: "done", label: "Done" },
          { id: "later", label: "Not now" },
        ],
        question: "Did you send the invoice?",
        subject: step,
        title: "Send the invoice",
      });
      await answerWithResult(
        id,
        { cardVersion: "0000000000000000", options: ["done"] },
        {
          reader: { clientId: "test", kind: "app" as const },
          report: () => undefined,
        }
      );
      setSystemTime(new Date(clock().getTime() + 1000));
      pollAnswers(desk);
      await endAgentsOnOverMatters(desk);
      await wakeDue(desk);
      expect(agentOf(desk.db, agent)?.status).toBe("active");
      expect(
        desk.db
          .query<{ cause: string }, [string]>(
            "select cause from turn where agent_id = ? order by id desc limit 1"
          )
          .get(agent)
      ).toEqual({ cause: "answer" });
    }
  );
});

// Finding 5 of the action pipeline review (20 Nov 2026): a closed matter's assignment is closed; an open matter's
// assignment stays open; their standing agent stays active.
test("an assignment on a closed matter is closed; one on an open matter stays open; their agent stays", async () => {
  const desk = deskOf();
  const [closed, open] = ["matter_00000000f021", "matter_00000000f022"];
  const now = clock().toISOString();
  for (const matterId of [closed, open]) {
    appendMatterEvent({
      at: now,
      by: "owner",
      goal: `Handle ${matterId}`,
      kind: "opened",
      matterId,
      origin: "ask",
      people: [],
      primary: { at: now, ref: `msg:whatsapp|${matterId}` },
      projects: [],
    });
  }
  const startOn = (matter: string) =>
    openAssignment(desk, worker, { matter, openedBy: "desk" });
  const ended = startOn(closed);
  const stays = startOn(open);
  appendMatterEvent({
    at: iso(clock().getTime() + 1000),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: closed,
    refs: [],
  });
  await endAgentsOnOverMatters(desk);
  expect(byId(desk, ended).outcome).toBe(MATTER_DONE_OUTCOME);
  expect(byId(desk, stays).closed_at).toBeNull();
  expect(agentOf(desk.db, worker)?.status).toBe("active");
});

// The give-back: a handed-out assignment that asked no card in time is closed; its agent stays.

/** Hand-out `id`'s first turn, begun now: its assignment's id. */
const begin = async (desk: ReturnType<typeof deskOf>, id: string) => {
  // A session already open is shown its matter's record, read from the book.
  await withMatters(views(), () => wakeDue(desk));
  seeding(desk.db).run("update turn set begun_at = ? where assignment_id = ?", [
    clock().toISOString(),
    id,
  ]);
  return id;
};

test("a card asked in time keeps the assignment; none at 2 hours closes it with its outcome and stops its run; the agent stays", async () => {
  const t = setup();
  const desk = deskOf(t);
  const [first = "", second = ""] = await assignNextMatters(desk, book().read);
  const asked = await begin(desk, first);
  await ask(desk, asked);
  // Its turn ends with a wait set (none set, it would be reminded): the agent takes one turn at a time.
  seeding(desk.db).run(
    "update turn set outcome = 'waited' where agent_id = ? and ended_at is null",
    [worker]
  );
  await t.end(worker);
  setSystemTime(new Date(clock().getTime() + 11 * MIN));
  const silent = await begin(desk, second);
  // Its first turn began on the agent's session.
  expect(countOf(desk, `turn where assignment_id = '${silent}'`)).toBe(1);
  setSystemTime(new Date(clock().getTime() + 2 * HOUR));
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, asked).closed_at).toBeNull();
  expect(byId(desk, silent).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
  const a = agentOf(desk.db, worker);
  expect(a?.status).toBe("active");
  expect(t.fake.stopped).toEqual([a?.session ?? ""]);
  await withdrawOpenDecisions(desk.db, byId(desk, asked), "test over");
});

test("an agent he started himself is never ended for asking no card", async () => {
  const desk = deskOf();
  const id = register(desk, { brief: "Test brief", runtime: "claude" });
  await wakeDue(desk);
  seeding(desk.db).run("update turn set begun_at = ? where agent_id = ?", [
    clock().toISOString(),
    id,
  ]);
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  await closeOverdueAutomaticAssignments(desk);
  expect(agentOf(desk.db, id)?.status).toBe("active");
});

test("a hand-out whose first turn never began is not picked again", async () => {
  const desk = deskOf();
  const { read } = book();
  MATTERS = [matterOf("mat_a")];
  const [first = ""] = await assignNextMatters(desk, read);
  seeding(desk.db).run(
    "update assignment set closed_at = ?, why_not_started = 'test' where id = ?",
    [clock().toISOString(), first]
  );
  MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  setSystemTime(new Date(clock().getTime() + 11 * MIN));
  const [second = "", ...more] = await assignNextMatters(desk, read);
  expect(more).toEqual([]);
  expect(byId(desk, first).matter_id).toBe("mat_a");
  expect(byId(desk, second).matter_id).toBe("mat_b");
});

// Regression (c1-reply-owed-default-agent, #2443): with its first worker ended and a stopped one left stopped,
// reply-owed matters still hand out to the default registered agent with a live matter_work lease.
test("c1-reply-owed-default-agent: reply-owed matters hand out to the default registered agent while a stopped agent stays stopped", async () => {
  const desk = deskOf();
  seeding(desk.db).run("update agent set status = 'ended' where id = ?", [
    worker,
  ]);
  const stoppedLegacy = register(desk, { brief: "Legacy", runtime: "claude" });
  seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
    stoppedLegacy,
  ]);
  const defaultAgent = register(desk, {
    brief: "Default registered agent",
    name: "Default",
    runtime: "claude",
  });
  MATTERS = [
    {
      ...matterOf("mat_reply_owed"),
      // Reply-owed matter (no project): routes to the default registered agent.
      projects: [],
    },
  ];
  try {
    const ids = await assignNextMatters(desk, book().read);
    expect(ids).toHaveLength(1);
    expect(byId(desk, ids[0] ?? "")).toMatchObject({
      agent_id: defaultAgent,
      matter_id: "mat_reply_owed",
    });
    expect(
      desk.db
        .query<{ agent_id: string; lease: string }, [string]>(
          "select agent_id, lease from matter_work where matter_id = ?"
        )
        .get("mat_reply_owed")
    ).toEqual({ agent_id: defaultAgent, lease: "idle" });
    expect(agentOf(desk.db, stoppedLegacy)?.status).toBe("stopped");
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
});

test("the 2 hours run from the first turn's beginning, not the agent's creation", async () => {
  const desk = deskOf();
  const [id = ""] = await assignNextMatters(desk, book().read);
  setSystemTime(new Date(clock().getTime() + HOUR));
  await wakeDue(desk);
  seeding(desk.db).run("update turn set begun_at = ? where assignment_id = ?", [
    clock().toISOString(),
    id,
  ]);
  setSystemTime(new Date(clock().getTime() + HOUR + 30 * MIN));
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).closed_at).toBeNull();
  setSystemTime(new Date(clock().getTime() + 31 * MIN));
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
  expect(agentOf(desk.db, worker)?.status).toBe("active");
});

test("regression case timed-close-swallows-his-words: no tick close while his words wait, handed or not; it closes once a turn read them", async () => {
  const desk = deskOf();
  const [id = ""] = await assignNextMatters(desk, book().read);
  await begin(desk, id);
  // His words told this worker (`forward_owner_ask_to_agent`): queued, then handed to its open turn.
  queue(desk.db, ASK_TOLD, [
    { assignment: id, eventId: "ask_1", payload: { ask: "ask_1" } },
  ]);
  markAllHanded(desk, id);
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).closed_at).toBeNull();
  // A turn read them and ended; then the main session handed it more work, not queued yet.
  seeding(desk.db).run(
    "update event set consumed_at = ?1 where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  seeding(desk.db).run(
    "update turn set ended_at = ?1, outcome = 'waited' where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  setSystemTime(new Date(clock().getTime() + MIN));
  recordHandedWork(desk.db, 1, id, "research", clock().toISOString());
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).closed_at).toBeNull();
  // A turn after it ended: nothing of his waits, so the close goes.
  setSystemTime(new Date(clock().getTime() + MIN));
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?1, ?2, 'answer', ?3, ?3, 'waited')",
    [worker, id, clock().toISOString()]
  );
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
});

test("a worker whose retries are spent holds no close for his words: the close goes", async () => {
  const desk = deskOf();
  const [id = ""] = await assignNextMatters(desk, book().read);
  await begin(desk, id);
  queue(desk.db, ASK_TOLD, [
    { assignment: id, eventId: "ask_2", payload: { ask: "ask_2" } },
  ]);
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  // Its turn failed, then every retry failed too.
  seeding(desk.db).run(
    "update turn set ended_at = ?1, outcome = 'failed' where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  for (let i = 0; i < 3; i += 1) {
    seeding(desk.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?1, ?2, 'retry', ?3, ?3, 'failed')",
      [worker, id, clock().toISOString()]
    );
  }
  await closeOverdueAutomaticAssignments(desk);
  expect(byId(desk, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
});
