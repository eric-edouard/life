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
  submitAgentRequest,
  withdrawOpenRequests,
} from "../owner-requests/owner-request-asks";
import { queue, recordHandedWork } from "../store/agent-service-writes";
import {
  asgOf,
  ownerRequestFields as fields,
  markAllHanded,
  matterView,
  on,
  pastFirstRequest,
  seeding,
  setup,
  toDo,
  withBook,
  withMatters,
} from "../test-support/test-agent-service";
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
  // His inbox, made up: the open requests it shows, as the agent service asked them.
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
/** The worker of the last agent service made (`agentServiceOf`): it takes every made-up matter (none has a project). */
let worker = "";
/** A test agent service with one worker, its own listening waiting a month, so only matters wake it. */
const agentServiceOf = (t = setup()) => {
  t.agentService.runtimes = { claude: t.fake.runtime };
  worker = register(t.agentService, {
    brief: "Test: a worker",
    folder: t.dir,
    runtime: "claude",
  });
  seeding(t.agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [iso(clock().getTime() + 30 * DAY), worker]
  );
  return t.agentService;
};
/** The assignments the agent service opened itself (the hand-out), oldest first. */
const handedOf = (agentService: ReturnType<typeof agentServiceOf>) =>
  agentService.db
    .query<{ agent_id: string; id: string }, []>(
      "select id, agent_id from assignment where opened_by = 'desk' order by rowid"
    )
    .all();
/** Assignment `id`'s row: what the registered agent tools take. */
const byId = (agentService: ReturnType<typeof agentServiceOf>, id: string) => {
  const s = assignmentOf(agentService.db, id);
  if (!s) {
    throw new Error(`no assignment ${id}`);
  }
  return s;
};
const countOf = (
  agentService: ReturnType<typeof agentServiceOf>,
  table: string
) =>
  agentService.db
    .query<{ n: number }, []>(`select count(*) as n from ${table}`)
    .get()?.n;

test("a look gives the top matters to the agent that takes them, as assignments the agent service opened, and none again within 10 minutes", async () => {
  const agentService = agentServiceOf();
  const { read, reads } = book();
  const ids = await assignNextMatters(agentService, read);
  expect(handedOf(agentService)).toEqual(
    ids.map((id) => ({ agent_id: worker, id }))
  );
  expect(ids.map((id) => byId(agentService, id).matter_id)).toEqual([
    "mat_a",
    "mat_b",
  ]);
  expect(
    ids.map((id) =>
      agentService.db
        .query<{ agent_id: string; lease: string }, [string]>(
          "select agent_id, lease from matter_work where matter_id = ?"
        )
        .get(byId(agentService, id).matter_id ?? "")
    )
  ).toEqual([
    { agent_id: worker, lease: "idle" },
    { agent_id: worker, lease: "idle" },
  ]);
  setSystemTime(new Date(clock().getTime() + 9 * MIN));
  expect(await assignNextMatters(agentService, read)).toEqual([]);
  expect(reads.n).toBe(1);
});

// Regression (the agents and matters plan, PR 3): the hand-out only assigns. And the work in flight is its one bound
// (his yes of 3 Dec 2026: no pace of cards or of his day): `MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS` at work, a look with no room reads no book.
test("ten matters: a look opens MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS, no agent row and no session; a full look reads nothing; a card frees a slot", async () => {
  const agentService = agentServiceOf();
  const agents = countOf(agentService, "agent");
  MATTERS = Array.from({ length: 10 }, (_, i) => matterOf(`mat_${i}`));
  try {
    const { read, reads } = book();
    const first = await assignNextMatters(agentService, read);
    expect(first).toHaveLength(MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS);
    expect(countOf(agentService, "agent")).toBe(agents);
    expect(countOf(agentService, "session")).toBe(0);
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(agentService, read)).toEqual([]);
    expect(reads.n).toBe(1);
    // A card asked: that one is done working, so the next look takes one more, however many cards wait for him.
    await ask(agentService, first[0] ?? "");
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(agentService, read)).toHaveLength(1);
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
  expect(handedOf(agentService)).toHaveLength(
    MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS + 1
  );
});

test("with no agent that takes matters nothing is handed out, no book is read, and the look still counts", async () => {
  const agentService = agentServiceOf();
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [worker]
  );
  const { read, reads } = book();
  expect(await assignNextMatters(agentService, read)).toEqual([]);
  expect(reads.n).toBe(0);
  seeding(agentService.db).run(
    "update agent set status = 'active' where id = ?",
    [worker]
  );
  setSystemTime(new Date(clock().getTime() + 9 * MIN));
  expect(await assignNextMatters(agentService, read)).toEqual([]);
  setSystemTime(new Date(clock().getTime() + 2 * MIN));
  expect(await assignNextMatters(agentService, read)).toHaveLength(2);
});

/** The made-up matters as the book holds them. */
const views = () =>
  MATTERS.map((m) =>
    matterView(
      m.id,
      m.steps.map((x) => x.ref)
    )
  );
const ask = (agentService: ReturnType<typeof agentServiceOf>, id: string) =>
  withMatters(views(), () =>
    submitAgentRequest(agentService, byId(agentService, id), {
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
  const agentService = agentServiceOf();
  const [first = ""] = await assignNextMatters(agentService, book().read);
  await endAssignment(
    agentService,
    byId(agentService, first),
    "nothing left for me"
  );
  expect(agentOf(agentService.db, worker)?.status).toBe("active");
  MATTERS = [matterOf("mat_a")];
  try {
    setSystemTime(new Date(clock().getTime() + 8 * DAY));
    expect(await assignNextMatters(agentService, book().read)).toEqual([]);
    MATTERS = [matterOf("mat_a", clock().toISOString())];
    setSystemTime(new Date(clock().getTime() + 11 * MIN));
    expect(await assignNextMatters(agentService, book().read)).toHaveLength(1);
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
});

test("a handed-out agent's packet says Life handed it the matter, a plain agent's that he gave it; neither asks a plan card", async () => {
  const agentService = agentServiceOf();
  const [handed] = await assignNextMatters(agentService, book().read);
  const plain = register(agentService, {
    brief: "Test brief",
    runtime: "claude",
  });
  const one = await readAgentTurnContext(
    agentService,
    byId(agentService, handed ?? ""),
    false
  );
  const two = await readAgentTurnContext(
    agentService,
    on(agentService, plain),
    false
  );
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
  expect(byId(agentService, handed ?? "").opened_by).toBe("desk");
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
const queued = (agentService: ReturnType<typeof agentServiceOf>, id: string) =>
  agentService.db
    .query<{ name: string }, [string]>(
      "select name from event where assignment_id = ?"
    )
    .all(id)
    .map((r) => r.name);

// Regression, 20 Nov 2026: he answered "Done" on a handed-out agent's card about what only he could do; nothing closed
// in Life, so the matter stayed at the top of his ranking and the hand-out would start an agent on it again. His answer
// may wake the agent for one turn; closing its assignment on its matter is `endAgentsOnOverMatters`' alone
// (`matterEndOutcomeOf`): closed matters end any assignment, closing ones only assignments opened by the agent service; missing matters close
// with MATTER_MISSING_OUTCOME only with a usable, nonempty index. Merged ids follow their target; the standing agent stays.
test("Done on an `ends: matter` card closes the matter: off the matters to do; its assignment is closed by endAgentsOnOverMatters, its agent stays", async () => {
  const agentService = agentServiceOf();
  const step = "obs_00000000f001";
  const matterId = "matter_00000000f001";
  // The made-up step a card links opens nothing here: whether its links open is `find-refs.test.ts`'s.
  const refs = spyOn(findRefs, "readRequestRefsProblem").mockResolvedValue(
    undefined
  );
  await withBook(
    [toDo(step, "I'll pay the plumber")],
    { id: matterId, steps: [step] },
    async () => {
      expect((await readToDo()).matters.map((m) => m.id)).toEqual([matterId]);
      const [handed = ""] = await assignNextMatters(agentService, readToDo);
      await wakeDue(agentService);
      // The agent service reads his answers from here on.
      pollAnswers(agentService);
      const { id } = await submitAgentRequest(
        agentService,
        byId(agentService, handed),
        {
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
        }
      );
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
      pollAnswers(agentService);
      expect(queued(agentService, handed)).toEqual([DECISION_ANSWERED]);
      await endAgentsOnOverMatters(agentService);
      expect(byId(agentService, handed).outcome).toBe(MATTER_DONE_OUTCOME);
      expect(agentOf(agentService.db, worker)?.status).toBe("active");
    }
  ).finally(() => refs.mockRestore());
});

// Regression, 20 Nov 2026 (the debt verdict on PR 1): until the agent tool server checks a card's subject and the fold moves matters,
// a card stays with its asker: one agent's card on a step another agent holds fills the asker's slot, not the holder's,
// and his answer wakes the asker.
test("a card on a step another agent holds stays with its asker: its slot, and his answer", async () => {
  const agentService = agentServiceOf();
  const [mine, theirs] = ["obs_00000000f041", "obs_00000000f042"];
  await withBook(
    [toDo(mine, "I'll call the roofer"), toDo(theirs, "I'll send the quote")],
    { id: "matter_00000000f041", steps: [mine, theirs] },
    async () => {
      const asker = register(agentService, {
        brief: "Test brief",
        matter: mine,
        runtime: "claude",
      });
      const holder = register(agentService, {
        brief: "Test brief",
        matter: theirs,
        runtime: "claude",
      });
      await pastFirstRequest(agentService, on(agentService, asker));
      await pastFirstRequest(agentService, on(agentService, holder));
      pollAnswers(agentService);
      const card = (agent: string, title: string) =>
        submitAgentRequest(agentService, on(agentService, agent), {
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
      pollAnswers(agentService);
      // His plan's answer is each one's first; the card's answer is the asker's second, never the holder's.
      expect(queued(agentService, asgOf(agentService, asker))).toEqual([
        DECISION_ANSWERED,
        DECISION_ANSWERED,
      ]);
      expect(queued(agentService, asgOf(agentService, holder))).toEqual([
        DECISION_ANSWERED,
      ]);
      await withdrawOpenRequests(
        agentService.db,
        on(agentService, holder),
        `test over ${own}`
      );
    }
  );
});

test("an agent's `ends: step` card answered Done wakes it and never ends it", async () => {
  const agentService = agentServiceOf();
  const step = "obs_00000000f031";
  await withBook(
    [toDo(step, "I'll send the invoice")],
    { id: "matter_00000000f031", projects: ["test-bakery"], steps: [step] },
    async () => {
      seeding(agentService.db).run(
        "update agent set status = 'stopped' where id = ?",
        [worker]
      );
      const agent = register(agentService, {
        brief: "Test brief: the bakery",
        runtime: "claude",
      });
      await pastFirstRequest(agentService, on(agentService, agent));
      pollAnswers(agentService);
      const { id } = await submitAgentRequest(
        agentService,
        on(agentService, agent),
        {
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
        }
      );
      await answerWithResult(
        id,
        { cardVersion: "0000000000000000", options: ["done"] },
        {
          reader: { clientId: "test", kind: "app" as const },
          report: () => undefined,
        }
      );
      setSystemTime(new Date(clock().getTime() + 1000));
      pollAnswers(agentService);
      await endAgentsOnOverMatters(agentService);
      await wakeDue(agentService);
      expect(agentOf(agentService.db, agent)?.status).toBe("active");
      expect(
        agentService.db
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
  const agentService = agentServiceOf();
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
    openAssignment(agentService, worker, { matter, openedBy: "desk" });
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
  await endAgentsOnOverMatters(agentService);
  expect(byId(agentService, ended).outcome).toBe(MATTER_DONE_OUTCOME);
  expect(byId(agentService, stays).closed_at).toBeNull();
  expect(agentOf(agentService.db, worker)?.status).toBe("active");
});

// The give-back: a handed-out assignment that asked no card in time is closed; its agent stays.

/** Hand-out `id`'s first turn, begun now: its assignment's id. */
const begin = async (
  agentService: ReturnType<typeof agentServiceOf>,
  id: string
) => {
  // A session already open is shown its matter's record, read from the book.
  await withMatters(views(), () => wakeDue(agentService));
  seeding(agentService.db).run(
    "update turn set begun_at = ? where assignment_id = ?",
    [clock().toISOString(), id]
  );
  return id;
};

test("a card asked in time keeps the assignment; none at 2 hours closes it with its outcome and stops its run; the agent stays", async () => {
  const t = setup();
  const agentService = agentServiceOf(t);
  const [first = "", second = ""] = await assignNextMatters(
    agentService,
    book().read
  );
  const asked = await begin(agentService, first);
  await ask(agentService, asked);
  // Its turn ends with a wait set (none set, it would be reminded): the agent takes one turn at a time.
  seeding(agentService.db).run(
    "update turn set outcome = 'waited' where agent_id = ? and ended_at is null",
    [worker]
  );
  await t.end(worker);
  setSystemTime(new Date(clock().getTime() + 11 * MIN));
  const silent = await begin(agentService, second);
  // Its first turn began on the agent's session.
  expect(countOf(agentService, `turn where assignment_id = '${silent}'`)).toBe(
    1
  );
  setSystemTime(new Date(clock().getTime() + 2 * HOUR));
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, asked).closed_at).toBeNull();
  expect(byId(agentService, silent).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
  const a = agentOf(agentService.db, worker);
  expect(a?.status).toBe("active");
  expect(t.fake.stopped).toEqual([a?.session ?? ""]);
  await withdrawOpenRequests(
    agentService.db,
    byId(agentService, asked),
    "test over"
  );
});

test("an agent he started himself is never ended for asking no card", async () => {
  const agentService = agentServiceOf();
  const id = register(agentService, { brief: "Test brief", runtime: "claude" });
  await wakeDue(agentService);
  seeding(agentService.db).run(
    "update turn set begun_at = ? where agent_id = ?",
    [clock().toISOString(), id]
  );
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  await closeOverdueAutomaticAssignments(agentService);
  expect(agentOf(agentService.db, id)?.status).toBe("active");
});

test("a hand-out whose first turn never began is not picked again", async () => {
  const agentService = agentServiceOf();
  const { read } = book();
  MATTERS = [matterOf("mat_a")];
  const [first = ""] = await assignNextMatters(agentService, read);
  seeding(agentService.db).run(
    "update assignment set closed_at = ?, why_not_started = 'test' where id = ?",
    [clock().toISOString(), first]
  );
  MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  setSystemTime(new Date(clock().getTime() + 11 * MIN));
  const [second = "", ...more] = await assignNextMatters(agentService, read);
  expect(more).toEqual([]);
  expect(byId(agentService, first).matter_id).toBe("mat_a");
  expect(byId(agentService, second).matter_id).toBe("mat_b");
});

// Regression (c1-reply-owed-default-agent, #2443): with its first worker ended and a stopped one left stopped,
// reply-owed matters still hand out to the default registered agent with a live matter_work lease.
test("c1-reply-owed-default-agent: reply-owed matters hand out to the default registered agent while a stopped agent stays stopped", async () => {
  const agentService = agentServiceOf();
  seeding(agentService.db).run(
    "update agent set status = 'ended' where id = ?",
    [worker]
  );
  const stoppedLegacy = register(agentService, {
    brief: "Legacy",
    runtime: "claude",
  });
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [stoppedLegacy]
  );
  const defaultAgent = register(agentService, {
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
    const ids = await assignNextMatters(agentService, book().read);
    expect(ids).toHaveLength(1);
    expect(byId(agentService, ids[0] ?? "")).toMatchObject({
      agent_id: defaultAgent,
      matter_id: "mat_reply_owed",
    });
    expect(
      agentService.db
        .query<{ agent_id: string; lease: string }, [string]>(
          "select agent_id, lease from matter_work where matter_id = ?"
        )
        .get("mat_reply_owed")
    ).toEqual({ agent_id: defaultAgent, lease: "idle" });
    expect(agentOf(agentService.db, stoppedLegacy)?.status).toBe("stopped");
  } finally {
    MATTERS = [matterOf("mat_a"), matterOf("mat_b")];
  }
});

test("the 2 hours run from the first turn's beginning, not the agent's creation", async () => {
  const agentService = agentServiceOf();
  const [id = ""] = await assignNextMatters(agentService, book().read);
  setSystemTime(new Date(clock().getTime() + HOUR));
  await wakeDue(agentService);
  seeding(agentService.db).run(
    "update turn set begun_at = ? where assignment_id = ?",
    [clock().toISOString(), id]
  );
  setSystemTime(new Date(clock().getTime() + HOUR + 30 * MIN));
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).closed_at).toBeNull();
  setSystemTime(new Date(clock().getTime() + 31 * MIN));
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
  expect(agentOf(agentService.db, worker)?.status).toBe("active");
});

test("regression case timed-close-swallows-his-words: no tick close while his words wait, handed or not; it closes once a turn read them", async () => {
  const agentService = agentServiceOf();
  const [id = ""] = await assignNextMatters(agentService, book().read);
  await begin(agentService, id);
  // His words told this worker (`forward_owner_ask_to_agent`): queued, then handed to its open turn.
  queue(agentService.db, ASK_TOLD, [
    { assignment: id, eventId: "ask_1", payload: { ask: "ask_1" } },
  ]);
  markAllHanded(agentService, id);
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).closed_at).toBeNull();
  // A turn read them and ended; then the main session handed it more work, not queued yet.
  seeding(agentService.db).run(
    "update event set consumed_at = ?1 where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  seeding(agentService.db).run(
    "update turn set ended_at = ?1, outcome = 'waited' where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  setSystemTime(new Date(clock().getTime() + MIN));
  recordHandedWork(agentService.db, 1, id, "research", clock().toISOString());
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).closed_at).toBeNull();
  // A turn after it ended: nothing of his waits, so the close goes.
  setSystemTime(new Date(clock().getTime() + MIN));
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?1, ?2, 'answer', ?3, ?3, 'waited')",
    [worker, id, clock().toISOString()]
  );
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
});

test("a worker whose retries are spent holds no close for his words: the close goes", async () => {
  const agentService = agentServiceOf();
  const [id = ""] = await assignNextMatters(agentService, book().read);
  await begin(agentService, id);
  queue(agentService.db, ASK_TOLD, [
    { assignment: id, eventId: "ask_2", payload: { ask: "ask_2" } },
  ]);
  setSystemTime(new Date(clock().getTime() + 3 * HOUR));
  // Its turn failed, then every retry failed too.
  seeding(agentService.db).run(
    "update turn set ended_at = ?1, outcome = 'failed' where assignment_id = ?2",
    [clock().toISOString(), id]
  );
  for (let i = 0; i < 3; i += 1) {
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?1, ?2, 'retry', ?3, ?3, 'failed')",
      [worker, id, clock().toISOString()]
    );
  }
  await closeOverdueAutomaticAssignments(agentService);
  expect(byId(agentService, id).outcome).toBe(NO_REQUEST_OR_WAIT_OUTCOME);
});
