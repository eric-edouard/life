import {
  afterAll,
  beforeAll,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  agentInRole,
  beingFixedOf,
  complaintReceiptOf,
  complaintsAtWork,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../../core/platform";
import { setSettings, settings } from "../../core/settings";
import { agentsNow } from "../../host/agents/agents-now";
import { ask, asksFor } from "../../host/owner-requests/asks";
import { complainThroughAskLife } from "../../host/owner-requests/complaints";
import { COMPLAINTS } from "../../memory/ledger/complaint-record";
import { stageOf } from "../../memory/ledger/complaint-stage";
import { readLedger } from "../../memory/ledger/read-ledger";
import type { SubmittedRequestState } from "../../memory/owner-requests/submitted-request-events";
import { LEDGER } from "../../memory/store/memory-paths";
import { complaintOf, isComplaint } from "../../records/ledger-entry";
import { readAgentTurnContext, rulesOf } from "../assignments/agent-packet";
import { caretakerBriefOf } from "../assignments/role-agents";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import { agentToolConnectionOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  openAgentServiceStore,
} from "../store/agent-service-writes";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as t3Seat from "../t3/t3-seat";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  isSettledAtOnce,
  listAgentTools,
  markAllHanded,
  seeding,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { receiveComplaints } from "./complaint-intake";

// His complaint (his words through Ask Life) to the caretaker's agent tool server: one ask per key, its row in the complaint record,
// its receipt on the caretaker's assignment at the agent service's next tick, `reached` saying which. Made-up cards and words.

const fake = fakeRuntime();
let agentService: AgentService;
let inbox: { mockRestore: () => void } | undefined;
const CARD = {
  confirm: [],
  group: "name",
  misread: { cause: "cause-dre" },
  question: 'Who is "Dre"?',
  ref: "name:dre",
};
const WORDS = "Dre is my cousin Mina, not a stranger";
const ENTRY_ID = /^entry_/;

/** His complaint through Ask Life on card `name:dre`, under ask key `key`, then the agent service's tick its agent tool server woke. */
async function tell(key: string, { report = false } = {}) {
  const told = await complainThroughAskLife(WORDS, "name:dre", report, key);
  await receiveComplaints(agentService);
  return told;
}

/** A made-up caretaker card asked on assignment `assignment`. */
const caretakerCard = (id: string, assignment: string, agent = "agt_x") => ({
  agent,
  assignment,
  context: "I read the card as shown.",
  id,
  question: "Is Dre your cousin?",
  state: "open" as SubmittedRequestState,
});
/** His complaints at work as cards show them, over `cards`. */
const shown = (cards: ReturnType<typeof caretakerCard>[]) =>
  beingFixedOf(agentService.db, cards);
const received = () =>
  agentService.db
    .query<{ assignment_id: string; event_id: string; payload: string }, []>(
      "select assignment_id, event_id, payload from event where name = 'complaint.received' order by rowid"
    )
    .all();

beforeAll(async () => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(LEDGER, { force: true });
  rmSync(COMPLAINTS, { force: true });
  setSettings({ desk: { runtimes: {} } });
  agentService = {
    db: openAgentServiceStore(),
    runtimes: { pi: fake.runtime },
  };
  inbox = spyOn(
    await import("../../host/owner-requests/inbox"),
    "readOpenRequests"
  ).mockResolvedValue([CARD] as never);
});

afterAll(() => {
  inbox?.mockRestore();
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(LEDGER, { force: true });
  rmSync(COMPLAINTS, { force: true });
  setSettings({ desk: null });
});

test("a complaint reaches the caretaker once its ask, its row and its receipt are written; its key's repeat is the first; a new key is a second complaint on the same assignment", async () => {
  const first = await tell("key-1");
  expect(first).toEqual({
    ask: expect.stringMatching(ENTRY_ID),
    reached: "pending_caretaker_receipt",
  });
  expect(await tell("key-1")).toEqual({ ...first, reached: "caretaker" });
  const second = await tell("key-2", { report: true });
  expect(second.ask).not.toBe(first.ask);
  const caretaker = agentInRole(agentService.db, "caretaker");
  expect(caretaker).toMatchObject({
    brief: caretakerBriefOf(),
    status: "active",
  });
  const asg =
    currentAssignmentOf(agentService.db, caretaker?.id ?? "")?.id ?? "";
  expect(received()).toEqual(
    [first.ask, second.ask].map((id) => ({
      assignment_id: asg,
      event_id: id,
      payload: JSON.stringify({ ask: id }),
    }))
  );
  const asks = readLedger().filter(isComplaint);
  expect(asks.map((a) => [a.instruction?.quote, complaintOf(a)])).toEqual(
    [false, true].map((report) => [
      WORDS,
      {
        cause: "cause-dre",
        decision: CARD,
        kind: "name",
        prompt: null,
        ref: "name:dre",
        report,
        stage: "names",
      },
    ])
  );
  expect(
    readFileSync(COMPLAINTS, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
  ).toEqual(
    asks.map((a) => ({
      ask: a.id,
      at: a.at,
      kind: "name",
      prompt: null,
      schemaVersion: 1,
      stage: "names",
    }))
  );
  // Never pulled as an ask, never fed, never listed.
  expect(asksFor(AGENT_SERVICE_ID).asks).toEqual([]);
  // Two complaints on one assignment: neither shows the caretaker's open card, which may be about the other.
  const both = received()[0]?.assignment_id ?? "";
  expect(
    shown([caretakerCard("dec_both", both)]).map((w) => [
      w.ask,
      w.line,
      w.context,
    ])
  ).toEqual([
    [first.ask, null, null],
    [second.ask, null, null],
  ]);
});

test("a stopped caretaker leaves a complaint unreceived, his words kept; it is received once it resumes; one a caretaker received is never received again after it finished, and a new complaint starts a new caretaker", async () => {
  const caretaker = agentInRole(agentService.db, "caretaker")?.id ?? "";
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [caretaker]
  );
  // Named as stopped, with how it resumes: never a promise of a fix that waits on nothing (regression: complaints held
  // unseen behind a caretaker stopped for days).
  // Refused at once.
  const refused = tell("key-3");
  expect(await isSettledAtOnce(refused)).toBe(true);
  await expect(refused).rejects.toThrow(
    `the caretaker (${caretaker}) is stopped, so nothing will fix it until it resumes`
  );
  seeding(agentService.db).run(
    "update agent set status = 'active' where id = ?",
    [caretaker]
  );
  const third = await tell("key-3");
  expect(received().at(-1)?.event_id).toBe(third.ask);
  // It finished, every complaint handed to its turns: its assignment closed, the caretaker ended.
  markAllHanded(agentService);
  const asg = currentAssignmentOf(agentService.db, caretaker)?.id ?? "";
  agentService.db.transaction(() =>
    closeOpenAssignment(agentService.db, asg, { outcome: "all three handled" })
  )();
  expect(complaintsAtWork(agentService.db)).toEqual([]);
  seeding(agentService.db).run("delete from cursor where name = 'complaints'");
  await receiveComplaints(agentService);
  expect(received()).toHaveLength(3);
  expect(await tell("key-3")).toEqual({ ...third, reached: "caretaker" });
  const fourth = await tell("key-4");
  const next = agentInRole(agentService.db, "caretaker");
  expect(next?.id).not.toBe(caretaker);
  // A complaint alone on its assignment shows the caretaker's newest open card there: its question and context.
  const nextAsg =
    currentAssignmentOf(agentService.db, next?.id ?? "")?.id ?? "";
  const card = caretakerCard("dec_open", nextAsg, next?.id);
  const alone = (cards: (typeof card)[]) =>
    shown(cards).map(({ context, line }) => ({
      context,
      line,
    }));
  expect(shown([card])).toEqual([
    {
      ask: fourth.ask,
      context: "I read the card as shown.",
      line: "Is Dre your cousin?",
      since: expect.any(String),
    },
  ]);
  // No open card: the plain line. An answered or withdrawn card never shows.
  const none = [{ context: null, line: null }];
  expect(alone([])).toEqual(none);
  expect(alone([{ ...card, state: "answered" }])).toEqual(none);
  expect(alone([{ ...card, state: "withdrawn" }])).toEqual(none);
  // caretaker-complaints-see-all-cards: every card in or the open ones only, the same answer (it filters to open itself).
  const answered = caretakerCard("dec_answered", nextAsg, next?.id);
  expect(shown([card, { ...answered, state: "answered" }])).toEqual(
    shown([card])
  );
  // A newer card of another open assignment never shows.
  seeding(agentService.db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until) select 'asg_other', agent_id, opened_at, opened_by, notes_path, wait_until from assignment where id = ?",
    [nextAsg]
  );
  const other = {
    ...caretakerCard("dec_other", "asg_other", next?.id),
    context: "Another complaint's card.",
    question: "Is this another card?",
  };
  expect(alone([card, other])).toEqual([
    { context: "I read the card as shown.", line: "Is Dre your cousin?" },
  ]);
  seeding(agentService.db).run("delete from assignment where id = 'asg_other'");
}, 15_000);

/** Calls tool `name` on agent `id`'s agent tool server with `args`, as its session would. */
const agentToolCallOf = (id: string) => async (name: string, args: object) => {
  const res = await agentToolRequestHandler(agentService)(
    new Request(`http://127.0.0.1/mcp/${id}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${agentToolConnectionOf(id).key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const data = (await res.text())
    .split("\n")
    .find((l) => l.startsWith("data:"));
  return JSON.parse(data?.slice(5) ?? "{}").result as {
    content: { text: string }[];
    isError?: boolean;
  };
};

test("the caretaker reads a complaint through its agent tool server only on the assignment that received it, and waits with no plan card first", async () => {
  const id = agentInRole(agentService.db, "caretaker")?.id ?? "";
  const [, , , fourth] = received();
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', ?)",
    [id, fourth?.assignment_id ?? "", clock().toISOString()]
  );
  const call = agentToolCallOf(id);
  const mine = await call("read_complaint", { ask: fourth?.event_id });
  // An agent tool server read is data: its JSON inside the data tag's two lines.
  const [open, ...inside] = (mine.content[0]?.text ?? "").split("\n");
  expect(open).toStartWith('<life-data from="read_complaint"');
  expect(JSON.parse(inside.slice(0, -1).join("\n"))).toMatchObject({
    decision: CARD,
    ref: "name:dre",
    report: false,
    words: WORDS,
  });
  const [first] = received();
  const other = await call("read_complaint", { ask: first?.event_id });
  expect(other.isError).toBe(true);
  expect(other.content[0]?.text).toContain("was received here");
  const wait = await call("set_assignment_wake_conditions", {
    events: [],
    reason: "his next complaint",
    until: new Date(clock().getTime() + 3_600_000).toISOString(),
  });
  expect(wait.isError).toBeFalsy();
  // It fixes Life's memory itself (his ruling of 22 Nov 2026), only on the words of the complaint it holds; the main
  // session's other acts stay refused.
  const recorded = spyOn(
    await import("../../host/matters/correct-matter"),
    "recordHisCorrection"
  ).mockResolvedValue("recorded" as never);
  try {
    const correction = { kind: "wrong", observations: ["obs_000000000001"] };
    const notHis = await call("correct_memory", {
      correction,
      said: "Dre is a stranger to me",
    });
    expect(notHis.content[0]?.text).toContain("a complaint you are fixing");
    const fixed = await call("correct_memory", {
      correction,
      said: "Dre is my cousin Mina",
    });
    expect(fixed.isError).toBeFalsy();
    expect(recorded).toHaveBeenCalledWith(correction);
    // Who moves next on a matter is his word alone, never the caretaker's.
    const holder = await call("correct_memory", {
      correction: {
        holder: "owner",
        kind: "matter-holder",
        matter: "matter_00000000c001",
      },
      said: "Dre is my cousin Mina",
    });
    expect(holder.content[0]?.text).toContain(
      "who moves next on a matter is his word"
    );
    const later = await call("correct_memory", {
      correction: { kind: "matter-later", matter: "matter_00000000c001" },
      said: "Dre is my cousin Mina",
    });
    expect(later.content[0]?.text).toContain(
      "when a matter comes back is his word"
    );
    const deferred = await call("correct_memory", {
      correction: { kind: "deferred", ref: "check:guessed-test" },
      said: "Dre is my cousin Mina",
    });
    expect(deferred.content[0]?.text).toContain(
      "a Later on his inbox is his word"
    );
    const dismissed = await call("correct_memory", {
      correction: { kind: "decision-dismissed", ref: "check:guessed-test" },
      said: "Dre is my cousin Mina",
    });
    expect(dismissed.content[0]?.text).toContain(
      "a question not worth asking is his word"
    );
  } finally {
    recorded.mockRestore();
  }
  // The main session's own acts are not on its agent tool server.
  expect(
    (await listAgentTools(agentService, id)).map((t) => t.name)
  ).not.toContain("forward_owner_ask_to_agent");
});

test("on his own Life with his Life work threads set, the caretaker sends a cause in Life's code to them, once per complaint, on its words", async () => {
  const id = agentInRole(agentService.db, "caretaker")?.id ?? "";
  const call = agentToolCallOf(id);
  // Its brief is read fresh, so a caretaker registered before it gets it too. Off: a mail to the developer.
  const caretaker = agentInRole(agentService.db, "caretaker");
  expect(caretaker && rulesOf(caretaker, true)).toContain("Life's developer");
  const was = settings().desk;
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const sent = spyOn(t3Seat, "sendT3").mockResolvedValue(undefined as never);
  setSettings({
    desk: { lifeWork: { core: "t-core", ui: "t-ui" }, runtimes: {} },
  });
  try {
    const rules = (caretaker && rulesOf(caretaker, true)) ?? "";
    expect(rules).toContain("delegate_life_change_to_t3");
    expect(rules).not.toContain("an audit of what went wrong");
    // A second Life never gets it, the setting notwithstanding.
    expect(caretaker && rulesOf(caretaker, false)).toContain(
      "Life's developer"
    );
    const brief = { brief: "The name reader drops cousins.", to: "core" };
    const notHis = await call("delegate_life_change_to_t3", {
      ...brief,
      said: "Dre is a stranger to me",
    });
    expect(notHis.content[0]?.text).toContain("a complaint you are fixing");
    const handed = await call("delegate_life_change_to_t3", {
      ...brief,
      said: "Dre is my cousin Mina",
    });
    expect(handed.content[0]?.text).toContain("t-core");
    // Other words of the same complaint, on a later wake: the first send, never a second message.
    const again = await call("delegate_life_change_to_t3", {
      ...brief,
      said: "my cousin Mina, not a stranger",
    });
    expect(again.content[0]?.text).toContain("t-core");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]?.[1]).toBe("t-core");
  } finally {
    sent.mockRestore();
    own.mockRestore();
    setSettings({ desk: was ?? null });
  }
});

test("a caretaker that finishes while a complaint it never handed waits gives it back: received again for a caretaker that reads it, its receipt never stranded on a closed assignment", async () => {
  // Its turn had every complaint so far: handed.
  markAllHanded(agentService);
  const b = await tell("key-5");
  const before = complaintReceiptOf(agentService.db, b.ask);
  expect(before?.assignment).toBeTruthy();
  // It finishes the complaints it handled: B came after its turn began.
  agentService.db.transaction(() =>
    closeOpenAssignment(agentService.db, before?.assignment ?? "", {
      outcome: "handled the earlier ones",
    })
  )();
  expect(complaintReceiptOf(agentService.db, b.ask)).toBeNull();
  await receiveComplaints(agentService);
  const after = complaintReceiptOf(agentService.db, b.ask);
  expect(after?.assignment).not.toBe(before?.assignment);
  expect(
    currentAssignmentOf(
      agentService.db,
      agentInRole(agentService.db, "caretaker")?.id ?? ""
    )?.id
  ).toBe(after?.assignment);
  expect(await tell("key-5")).toEqual({ ...b, reached: "caretaker" });
});

/** His complaint as Ask Life asks it, under key `key`, with nothing after it (no row, no receipt): as a crash leaves it. */
const askedOnly = (key: string) =>
  ask(
    { at: clock().toISOString(), quote: WORDS, ref: `complaint:${key}` },
    {
      agent: AGENT_SERVICE_ID,
      complaint: {
        card: CARD,
        cause: "cause-dre",
        ...stageOf(CARD, { inferred: [], prompts: {} }),
        ref: "name:dre",
        report: false,
      },
    },
    "connector",
    "test"
  );

test("a crash after the ask, before its row and receipt: the agent service's next tick writes both, with no second ask", async () => {
  const asked = askedOnly("key-crash");
  expect(readFileSync(COMPLAINTS, "utf8")).not.toContain(asked.id);
  await receiveComplaints(agentService);
  expect(readFileSync(COMPLAINTS, "utf8")).toContain(asked.id);
  expect(complaintReceiptOf(agentService.db, asked.id)).toBeTruthy();
});

test("the caretaker's notes stay out of its row; its packet names Life's data and no plan", async () => {
  const id = agentInRole(agentService.db, "caretaker")?.id ?? "";
  const s = currentAssignmentOf(agentService.db, id);
  await Bun.write(s?.notes_path ?? "", "Mina is his cousin\n");
  expect(
    agentsNow(agentService.db, clock().getTime()).find((a) => a.id === id)
      ?.notes
  ).toBe("");
  const packet = await readAgentTurnContext(agentService, s as never, true);
  expect(packet).toContain("Your subject: Life's data.");
  expect(packet).toContain("Test's words are your plan");
  expect(packet).not.toContain("asks your plan");
});

test("a caretaker whose first launch fails is not registered again for the same complaint: it waits, unreceived, for his next complaint", async () => {
  // The caretaker so far handled everything and finished.
  markAllHanded(agentService);
  const done = agentInRole(agentService.db, "caretaker");
  agentService.db.transaction(() =>
    closeOpenAssignment(
      agentService.db,
      currentAssignmentOf(agentService.db, done?.id ?? "")?.id ?? "",
      { outcome: "all handled" }
    )
  )();
  const caretakers = () =>
    agentService.db
      .query<{ n: number }, []>(
        "select count(*) as n from agent where role = 'caretaker'"
      )
      .get()?.n ?? 0;
  const before = caretakers();
  fake.isFailing = true;
  try {
    const stuck = askedOnly("key-launch");
    for (const _ of [1, 2, 3]) {
      // biome-ignore lint/performance/noAwaitInLoops: one tick after another
      await receiveComplaints(agentService);
      await wakeDue(agentService);
    }
    expect(caretakers()).toBe(before + 1);
    expect(agentInRole(agentService.db, "caretaker")).toMatchObject({
      status: "ended",
      why_not_started: expect.any(String),
    });
    expect(complaintReceiptOf(agentService.db, stuck.id)).toBeNull();
    // His next complaint tries once more, taking the one still waiting with it, even when a thousand asks for other
    // agents came between: past the intake's window.
    setSystemTime(new Date(clock().getTime() + 60_000));
    appendFileSync(
      LEDGER,
      Array.from(
        { length: 1000 },
        (_, i) =>
          `${JSON.stringify({
            after: { agent: "test-filler" },
            at: clock().toISOString(),
            id: `entry_${(0xf0_00_00_00_00_00 + i).toString(16)}`,
            instruction: {
              at: clock().toISOString(),
              quote: "Test",
              ref: `t:${i}`,
            },
            kind: "ask",
            result: "ok",
            schemaVersion: 1,
            target: "agent",
            via: "connector",
            why: "test",
          })}\n`
      ).join("")
    );
    const next = askedOnly("key-launch-2");
    await receiveComplaints(agentService);
    expect(caretakers()).toBe(before + 2);
    await receiveComplaints(agentService);
    expect(complaintReceiptOf(agentService.db, stuck.id)?.assignment).toBe(
      complaintReceiptOf(agentService.db, next.id)?.assignment
    );
  } finally {
    fake.isFailing = false;
    setSystemTime();
  }
});

test("complaint-pending-receipt: his complaint is answered at once, before the agent service receives it: never a wait on the caretaker's receipt (6 Dec 2026: 20 s an ask)", async () => {
  const answering = complainThroughAskLife(WORDS, "name:dre", false, "key-now");
  expect(await isSettledAtOnce(answering)).toBe(true);
  const told = await answering;
  expect(told).toEqual({
    ask: expect.stringMatching(ENTRY_ID),
    reached: "pending_caretaker_receipt",
  });
  expect(complaintReceiptOf(agentService.db, told.ask)).toBeNull();
  await receiveComplaints(agentService);
  expect(complaintReceiptOf(agentService.db, told.ask)).not.toBeNull();
});
