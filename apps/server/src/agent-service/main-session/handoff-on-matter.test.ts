import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import {
  assignmentOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { askFilePathOf } from "../../agent-service-reads/ask-files";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { undeliveredWork } from "../../agent-service-reads/handed-work-reads";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { clock, DAY, MIN } from "../../core/clock";
import * as platform from "../../core/platform";
import { setSettings } from "../../core/settings";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import * as corrections from "../../memory/corrections/corrections";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { readLedger } from "../../memory/ledger/read-ledger";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readAgentTurnContext } from "../assignments/agent-packet";
import {
  openAssignment,
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { resumedRecordOf } from "../assignments/packet-records";
import { PrePromptCancelled } from "../contracts/contract";
import { assignmentWakeOf } from "../contracts/wake-rule";
import { applyAgentChanges } from "../moves/agent-changes";
import {
  readSpokenAndForwardedOwnerAsksCursor,
  recordToldWork,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { stopAgent } from "../store/agent-session-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  ANA,
  advance,
  ahead,
  agentToolRpcOf,
  asgOf,
  callAgentToolOf,
  flush,
  on,
  setup,
  seeding,
} from "../test-support/test-agent-service";
import { routeMatterWakes } from "../wakes/arrival-route";
import {
  endAgentsOnOverMatters,
  MATTER_DONE_OUTCOME,
} from "../wakes/close-over-matter-assignments";
import { wakeDue } from "../wakes/wake-due";
import { askLife, stopMainSession } from "./main-session";
import { assignmentRecordOf } from "./main-session-handed-work";
import { STOPPED } from "./main-turn-end";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

// His handoff on an existing matter (`forward_owner_ask_to_agent` `matter`), under requests-only: a made-up leaking tap
// and a made-up bike repair, both held by one worker. Made-up matters, words and agents.

const TAP = "matter_00000000c0a1";
const BIKE = "matter_00000000c0a2";
const OLD_TAP = "matter_00000000c0a3";
const LAMP = "matter_00000000c0a4";
const TAP_ASK = "Tell me what to buy for the leaking tap by 10:03";
const BIKE_ASK = "Find a bike shop open Sunday";

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  setSettings({ agentService: null });
});

const opened = () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const t = setup();
  t.agentService.runtimes.claude = t.fake.runtime;
  saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
    line: existsSync(LEDGER)
      ? readFileSync(LEDGER, "utf8").split("\n").length - 1
      : 0,
    waiting: [],
  });
  const worker = register(t.agentService, { brief: "Demo", runtime: "claude" });
  const at = clock().toISOString();
  seedMatterEvents([
    { at, goal: "The tap stops leaking", id: TAP, title: "Leaking tap" },
    { at, goal: "The bike rides again", id: BIKE, title: "Bike repair" },
    { at, goal: "The tap", id: OLD_TAP, mergedInto: TAP, title: "Tap" },
    { at, goal: "The lamp works", id: LAMP, title: "Lamp" },
  ]);
  advance(MIN);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      requestedWorkSince: ahead(0),
    },
  });
  advance(MIN);
  return { t, worker };
};

const mainOf = (t: TestAgentService): string =>
  t.agentService.db
    .query<{ id: string }, []>("select id from agent where role = 'main'")
    .get()?.id ?? "";

/** His ask, the main session's call `hand` on its turn, and its reply. */
const asked = async (
  t: TestAgentService,
  words: string,
  hand: (main: string) => Promise<string>,
  answer = "Handed.",
  files?: Parameters<typeof askLife>[1]["files"]
): Promise<string> => {
  const end = askLife(
    t.agentService,
    { files, key: words, words },
    () => undefined
  );
  await flush();
  const told = await hand(mainOf(t));
  const ref = t.fake.said.at(-1)?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: answer });
  t.fake.exit(ref);
  await end;
  return told;
};

/** A tool's answer with its JSON unescaped. */
const call = async (
  t: TestAgentService,
  agent: string,
  name: string,
  args: object
): Promise<string> =>
  (await callAgentToolOf(t, agent, name, args)).replaceAll('\\"', '"');

const handOn = (t: TestAgentService, args: object) => (main: string) =>
  call(t, main, "forward_owner_ask_to_agent", args);

const tick = async (t: TestAgentService): Promise<void> => {
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  await wakeDue(t.agentService);
  await flush();
};

const endTurn = async (t: TestAgentService, agent: string): Promise<void> => {
  const session = t.agentService.db
    .query<{ session: string }, [string]>(
      "select session from agent where id = ?"
    )
    .get(agent)?.session;
  t.fake.exit(session ?? "");
  await flush();
};

const runningOn = (t: TestAgentService, agent: string): string =>
  t.agentService.db
    .query<{ id: string }, [string]>(
      "select assignment_id as id from turn where agent_id = ? and ended_at is null"
    )
    .get(agent)?.id ?? "";

const openedMatters = (): number =>
  readFileSync(MATTER_LOG, "utf8")
    .split("\n")
    .filter((l) => l.includes('"kind":"opened"')).length;

test("a recap gives no authority. A later request hands the grouped goal to the worker without exposing the recap", async () => {
  const { t, worker } = opened();
  const goal = "Compare fabric costs, drying time and shrinkage.";
  const said = "Go ahead and look into all three.";
  await asked(
    t,
    "What ideas came up?",
    () => Promise.resolve(""),
    `${goal} Also a surprise party.`
  );
  expect(openedMatters()).toBe(4);
  advance(MIN);
  let matter = "";
  const result = await asked(t, said, async (main) => {
    const forward = (words: string) =>
      handOn(t, { agent: worker, kind: "research", matter, said: words })(main);
    const create = (details: string) =>
      call(t, main, "create_matter", { said, goal: details, name: "Fabric" });
    const created = await create(goal);
    matter = /matter_[a-z0-9]+/.exec(created)?.[0] ?? "";
    expect(matter).toBeTruthy();
    expect(await create("A different goal")).toContain(
      `"id":"${matter}","state":"already_open"`
    );
    expect(await forward(goal)).toContain("quote the owner's words");
    return forward(said);
  });
  expect(result).toContain('"state":"handed"');
  await tick(t);
  const on = runningOn(t, worker);
  expect(assignmentOf(t.agentService.db, on)?.matter_id).toBe(matter);
  const handed = t.agentService.db
    .query<{ entry_id: number }, [string]>(
      "select entry_id from handed_work where assignment_id = ?"
    )
    .all(on);
  expect(handed).toHaveLength(1);
  const talk = await call(t, worker, "read_assignment_origin_conversation", {
    entry: handed[0]?.entry_id,
  });
  expect(talk).toContain(said);
  expect(talk).not.toContain("surprise party");
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    const data = await agentToolRpcOf(t.agentService, "reads", worker, {
      method: "tools/call",
      params: { name: "read_matter", arguments: { id: matter } },
    });
    expect(data).toContain(goal);
    expect(data).not.toContain("surprise party");
  } finally {
    own.mockRestore();
  }
});

test.each([BIKE, undefined])(
  "a consumed handoff and explicit wait survive losing the session without replaying the ask (matter %s)",
  async (matter) => {
    const { t, worker } = opened();
    const { db } = t.agentService;
    await asked(
      t,
      BIKE_ASK,
      handOn(t, {
        agent: worker,
        matter,
        said: BIKE_ASK,
        context: "Private setup detail",
      })
    );
    await tick(t);
    const id = runningOn(t, worker);
    const until = ahead(600 * MIN);
    const reason = "Check Sunday availability after the shop opens";
    const report =
      matter !== undefined
        ? await call(t, worker, "report_work_result", {
            text: "One available shop.",
          })
        : undefined;
    expect(report?.includes("in the conversation")).toBe(
      matter === undefined ? undefined : true
    );
    await call(t, worker, "set_assignment_wake_conditions", {
      events: [],
      reason,
      until,
    });
    await endTurn(t, worker);
    const s = assignmentOf(db, id);
    if (!s) throw new Error("missing assignment");
    expect(assignmentRecordOf(t.agentService, id)).toMatchObject({
      waits: [{ reason, until }],
    });
    const resume = (power: "full" | "reads") =>
      resumedRecordOf(t.agentService, {
        isOwn: matter === undefined,
        s,
        power,
        session: "compacted",
        turn: 999,
      });
    for (const packet of [
      await resume("full"),
      await readAgentTurnContext(
        t.agentService,
        s,
        true,
        undefined,
        [],
        true,
        "full"
      ),
    ]) {
      expect(packet).toContain(BIKE_ASK);
      expect(packet).toContain(`"reported":${Boolean(matter)}`);
      expect(packet).toContain(reason);
      expect(packet).toContain(until);
      expect(packet).not.toContain("Private setup detail");
      expect(packet).not.toContain("read_forwarded_owner_ask");
    }
    expect(await resume("reads")).not.toContain(BIKE_ASK);
    seeding(db).run("update thread_entry set deleted_at = ? where words = ?", [
      ahead(0),
      BIKE_ASK,
    ]);
    expect(await resume("full")).not.toContain(BIKE_ASK);
  }
);

test("stopping a later Ask Life turn leaves an independent handoff running", async () => {
  const { t, worker } = opened();
  await asked(
    t,
    BIKE_ASK,
    handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
  );
  await tick(t);
  const original = runningOn(t, worker);
  expect(original).not.toBe("");
  const end = askLife(
    t.agentService,
    { key: "train", words: "Find the next train" },
    () => undefined
  );
  await flush();
  await stopMainSession(t.agentService, "train");
  expect(await end).toMatchObject({ what: STOPPED });
  expect(runningOn(t, worker)).toBe(original);
  expect(
    await call(t, worker, "report_work_result", { text: "Sunday at noon." })
  ).toContain("in the conversation");
  const entries = threadEntriesAskedIn(t.agentService.db, "", "9999");
  const first = entries.find((e) => e.words === BIKE_ASK);
  expect(
    entries.filter((e) => e.follows === first?.id).map((e) => e.answer)
  ).toEqual(["Sunday at noon."]);
});

test("a later inline answer leaves the first worker running and the first ask gets its result once", async () => {
  const { t, worker } = opened();
  const { db } = t.agentService;
  await asked(
    t,
    BIKE_ASK,
    handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
  );
  await tick(t);
  const original = runningOn(t, worker);
  expect(original).not.toBe("");
  expect(undeliveredWork(db)).toHaveLength(1);
  await asked(
    t,
    "What time is the train?",
    () => Promise.resolve(""),
    "At noon."
  );
  expect(runningOn(t, worker)).toBe(original);
  expect(undeliveredWork(db)).toHaveLength(1);
  const report = () =>
    call(t, worker, "report_work_result", { text: "Spoke Shop opens Sunday." });
  expect(await report()).toContain("in the conversation");
  expect(undeliveredWork(db)).toHaveLength(0);
  expect(await report()).toContain("Not done");
  const entries = threadEntriesAskedIn(db, "", "9999");
  const first = entries.find((e) => e.words === BIKE_ASK);
  expect(
    entries.filter((e) => e.follows === first?.id).map((e) => e.answer)
  ).toEqual(["Spoke Shop opens Sunday."]);
  expect(
    entries.find((e) => e.words === "What time is the train?")?.answer
  ).toBe("At noon.");
});

test("a handoff on an existing matter lands on its assignment, beside his other work on another matter, and each result goes to its own ask once", async () => {
  const { t, worker } = opened();
  // The tap already has its own assignment; the bike gets one on his handoff.
  const tapWork = openAssignment(t.agentService, worker, {
    matter: TAP,
    openedBy: "owner",
  });
  expect(
    await asked(
      t,
      BIKE_ASK,
      handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
    )
  ).toContain('"state":"handed"');
  expect(
    await asked(
      t,
      TAP_ASK,
      handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
    )
  ).toContain(`"assignment":"${tapWork}"`);
  const open = t.agentService.db
    .query<{ id: string; matter_id: string | null }, [string]>(
      "select id, matter_id from assignment where agent_id = ? and closed_at is null order by rowid"
    )
    .all(worker);
  // Its own standing work stays unbound.
  expect(open as unknown).toEqual([
    { id: expect.any(String) as unknown, matter_id: null },
    { id: tapWork, matter_id: TAP },
    { id: expect.any(String) as unknown, matter_id: BIKE },
  ]);
  const bikeWork = open[2]?.id ?? "";

  // Both asks are told once each: each worker turn reads its own, and the tap's never opens a second matter.
  const before = openedMatters();
  const results: Record<string, string> = {
    [bikeWork]: "Spoke Shop opens Sunday.",
    [tapWork]: "Buy a 15 mm washer.",
  };
  let created = "";
  for (let i = 0; i < 2; i += 1) {
    await tick(t);
    const active = runningOn(t, worker);
    const ask = t.agentService.db
      .query<{ event_id: string }, [string]>(
        "select event_id from event where assignment_id = ? and name = 'ask.told'"
      )
      .get(active)?.event_id;
    if (active === tapWork) {
      created = await call(t, worker, "create_matter", {
        ask,
        goal: "Buy the parts for the tap",
        name: "Tap parts",
      });
    }
    expect(
      await call(t, worker, "report_work_result", {
        text: results[active],
      })
    ).toContain("in the conversation");
    await call(t, worker, "set_assignment_wake_conditions", {
      events: [],
      reason: "his next word",
      until: ahead(600 * MIN),
    });
    await endTurn(t, worker);
  }
  expect(created).toContain(`"id":"${TAP}","state":"already_open"`);
  expect(openedMatters()).toBe(before);
  expect(assignmentOf(t.agentService.db, bikeWork)?.matter_id).toBe(BIKE);
  expect(assignmentOf(t.agentService.db, tapWork)?.matter_id).toBe(TAP);
  const entries = threadEntriesAskedIn(t.agentService.db, "", "9999");
  const replyTo = (words: string) => {
    const asking = entries.find((e) => e.words === words)?.id;
    return entries
      .filter((e) => asking !== undefined && e.follows === asking)
      .map((e) => e.answer);
  };
  expect(replyTo(BIKE_ASK)).toEqual(["Spoke Shop opens Sunday."]);
  expect(replyTo(TAP_ASK)).toEqual(["Buy a 15 mm washer."]);

  // A later wake on the tap reaches the assignment his handoff reached, never the bike's.
  const ended = clock().getTime();
  advance(2 * MIN);
  const at = clock().toISOString();
  const routed = routeMatterWakes(
    t.agentService,
    [{ at, eventId: `${TAP}:news:1`, matter: TAP, why: "news" }],
    { isOwnerHolding: () => false }
  );
  expect(routed.queued).toHaveLength(1);
  expect(
    t.agentService.db
      .query<{ assignment_id: string }, [string]>(
        "select assignment_id from event where name = ?"
      )
      .all(MATTER_WOKE)
  ).toEqual([{ assignment_id: tapWork }]);
  // Its own explicit wait on his request: due once the settle passes, not 10 minutes after its last turn.
  const tapRow = assignmentOf(t.agentService.db, tapWork);
  const due =
    tapRow &&
    assignmentWakeOf(
      t.agentService.db,
      tapRow,
      () => false,
      () => false
    );
  expect(due?.cause).toBe("event");
  expect(due?.at).toBe(Date.parse(at) + MIN);
  expect(due?.at).toBeLessThan(ended + 10 * MIN);
});

test("an earlier ask quoted again after its result came owes a new result, told once; replaying the first ask owes nothing", async () => {
  const { t, worker } = opened();
  const again = "Do what I asked before";
  const works = async (text: string) => {
    await tick(t);
    const told = await call(t, worker, "report_work_result", { text });
    await call(t, worker, "set_assignment_wake_conditions", {
      events: [],
      reason: "his next word",
      until: ahead(600 * MIN),
    });
    await endTurn(t, worker);
    return told;
  };
  const hand = handOn(t, { agent: worker, matter: TAP, said: TAP_ASK });
  await asked(t, TAP_ASK, hand);
  expect(await works("Buy a 15 mm washer.")).toContain("in the conversation");
  advance(MIN);
  expect(await asked(t, again, hand)).toContain('"state":"handed"');
  expect(await works("Buy a 12 mm washer.")).toContain("in the conversation");

  // The intake may see a told ask again after a restart: what was delivered stays delivered.
  const told = t.agentService.db
    .query<{ event_id: string }, []>(
      "select event_id from event where name = 'ask.told' order by rowid"
    )
    .all()
    .flatMap((e) => readLedgerAskById(e.event_id) ?? []);
  expect(told).toHaveLength(2);
  for (const ask of told) {
    recordToldWork(t.agentService.db, ask);
  }
  expect(undeliveredWork(t.agentService.db)).toEqual([]);
  expect(
    threadEntriesAskedIn(t.agentService.db, "", "9999")
      .map((e) => e.answer)
      .filter((a) => a?.startsWith("Buy a") === true)
  ).toEqual(["Buy a 15 mm washer.", "Buy a 12 mm washer."]);
});

test("an event after an event's turn waits 10 minutes after it, even with no settle; the first after the waiting turn does not", async () => {
  const { agentService, end, queue, turns, waiting } = setup();
  const id = await waiting();
  const dueOf = () => {
    const s = assignmentOf(agentService.db, asgOf(agentService, id));
    return (
      s &&
      assignmentWakeOf(
        agentService.db,
        s,
        () => false,
        () => false
      )
    );
  };
  advance(2 * MIN);
  queue(id, "e1");
  // The waiting turn was no event's: the first event wakes it once settled.
  expect(dueOf()?.at).toBe(clock().getTime() + MIN);
  advance(MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)?.cause).toBe("event");
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [{ ...ANA, settle_seconds: 0 }],
    reason: "Ana's next message",
    until: ahead(DAY),
  });
  await end(id);
  const ended = clock().getTime();
  queue(id, "e2");
  expect(dueOf()).toMatchObject({ at: ended + 10 * MIN, cause: "event" });
});

test("an event after his answer's turn that ended on the default wait still waits 10 minutes", async () => {
  const { agentService, end, queue, turns } = setup();
  const id = register(agentService, {
    brief: "Test brief: follow up with Ana",
    folder: "/tmp",
    runtime: "fake",
  });
  await wakeDue(agentService);
  // Its turn sets no wait: one reminder, then it ends on the default one.
  await end(id);
  await end(id);
  const s = () => assignmentOf(agentService.db, asgOf(agentService, id));
  expect(s()?.wait_is_default).toBe(1);
  expect(turns(id).at(-1)?.cause).not.toBe("event");
  const ended = Math.max(
    ...agentService.db
      .query<{ ended_at: string }, [string]>(
        "select ended_at from turn where agent_id = ? and ended_at is not null"
      )
      .all(id)
      .map((t) => Date.parse(t.ended_at))
  );
  advance(2 * MIN);
  queue(id, "e1");
  const row = s();
  const due =
    row &&
    assignmentWakeOf(
      agentService.db,
      row,
      () => false,
      () => false
    );
  expect(due?.at).toBeGreaterThanOrEqual(ended + 10 * MIN);
});

test("a refused handoff opens nothing on the matter and starts no turn", async () => {
  const { t, worker } = opened();
  const told = await asked(
    t,
    TAP_ASK,
    handOn(t, {
      agent: worker,
      matter: TAP,
      reports_to: "asg_00000000dead",
      said: TAP_ASK,
    })
  );
  expect(told).toContain("is not another open assignment");
  await tick(t);
  expect(
    t.agentService.db
      .query<{ n: number }, [string]>(
        "select count(*) as n from assignment where matter_id = ?"
      )
      .get(TAP)?.n
  ).toBe(0);
  expect(t.turns(worker)).toHaveLength(0);
});

test("with no assignment on the matter, the handoff opens one on it, and a second handoff of the same words goes there once", async () => {
  const { t, worker } = opened();
  const other = openAssignment(t.agentService, worker, { openedBy: "owner" });
  const hand = handOn(t, { agent: worker, matter: TAP, said: TAP_ASK });
  const end = askLife(
    t.agentService,
    { key: TAP_ASK, words: TAP_ASK },
    () => undefined
  );
  await flush();
  const first = await hand(mainOf(t));
  const again = await hand(mainOf(t));
  const ref = t.fake.said.at(-1)?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Handed." });
  t.fake.exit(ref);
  await end;
  const onTap = t.agentService.db
    .query<{ id: string; opened_by: string }, [string, string]>(
      "select id, opened_by from assignment where agent_id = ? and matter_id = ?"
    )
    .all(worker, TAP);
  expect(onTap as unknown).toEqual([
    { id: expect.any(String) as unknown, opened_by: "owner" },
  ]);
  expect(first).toContain(`"assignment":"${onTap[0]?.id}"`);
  expect(again).toContain(`"assignment":"${onTap[0]?.id}"`);
  // His unrelated open work stays unbound.
  expect(assignmentOf(t.agentService.db, other)?.matter_id).toBeNull();
  expect(
    t.agentService.db
      .query<{ n: number }, []>("select count(*) as n from handed_work")
      .get()?.n
  ).toBe(1);
});

test("an unknown, merged, other or stopped agent's matter, or a question on one with no work, is refused with what to do instead", async () => {
  const { t, worker } = opened();
  const count = () =>
    t.agentService.db
      .query<{ n: number }, [string]>(
        "select count(*) as n from assignment where agent_id = ?"
      )
      .get(worker)?.n;
  const before = count();
  const other = register(t.agentService, { brief: "Other", runtime: "claude" });
  openAssignment(t.agentService, other, { matter: BIKE, openedBy: "owner" });
  const parked = register(t.agentService, {
    brief: "Parked",
    runtime: "claude",
  });
  openAssignment(t.agentService, parked, {
    matter: TAP,
    openedBy: "owner",
  });
  stopAgent(t.agentService.db, parked, clock().toISOString());
  const tries: [string, string, string?][] = [
    ["matter_00000000ffff", "Check the id with `read_matters`"],
    [OLD_TAP, `was merged into ${TAP}: pass \`matter\` ${TAP}`],
    [BIKE, `is carried by agent ${other}: hand it to that agent`],
    [
      TAP,
      `carried by stopped agent ${parked}: resume it, or hand the matter over`,
    ],
    // A question on a matter no one works on asks nothing.
    [LAMP, `no work on ${LAMP} to ask about`, "question"],
  ];
  for (const [matter, why, kind] of tries) {
    const told = await asked(
      t,
      `${TAP_ASK} (${matter} ${kind ?? ""})`,
      handOn(t, {
        agent: worker,
        kind,
        matter,
        said: `${TAP_ASK} (${matter} ${kind ?? ""})`,
      })
    );
    expect(told).toContain("Not done");
    expect(told).toContain(why);
  }
  expect(count()).toBe(before);
});

/** His ask `words`, on which the main session starts an agent quoting `said` (on `step`, when given), and what it handed over. */
const startedOn = async (
  { t }: ReturnType<typeof opened>,
  words: string,
  { isTap, said = words, step }: { isTap?: true; said?: string; step?: string }
) => {
  const sleep = spyOn(Bun, "sleep");
  // The tool polls for the agent service, which applies his word here as its tick would.
  sleep.mockImplementation(() => applyAgentChanges(t.agentService));
  try {
    const end = askLife(
      t.agentService,
      { key: isTap ? questionAskKeyOf(1) : words, words },
      () => undefined
    );
    await flush();
    const told = await call(t, mainOf(t), "change_registered_agent", {
      action: "start",
      said,
      ...(step !== undefined && { step }),
    });
    expect(told).not.toContain("Not done");
    const ref = t.fake.said.at(-1)?.ref ?? "";
    t.fake.hear(ref, { kind: "words", text: "Started." });
    t.fake.exit(ref);
    await end;
  } finally {
    sleep.mockRestore();
  }
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  const asking = threadEntriesAskedIn(t.agentService.db, "", "9999").find(
    (e) => e.words === words
  )?.id;
  return {
    asking,
    handed: t.agentService.db
      .query<
        {
          agent: string;
          assignment: string;
          entry: number;
          matter: string | null;
        },
        []
      >(
        "select s.agent_id as agent, s.id as assignment, h.entry_id as entry, s.matter_id as matter from handed_work h join assignment s on s.id = h.assignment_id"
      )
      .all(),
  };
};

describe("start-in-his-words-is-his-ask", () => {
  // Each case applies every start of the ledger: it holds its own alone.
  beforeEach(() => rmSync(LEDGER, { force: true }));
  afterEach(() => rmSync(LEDGER, { force: true }));

  test.each([
    { name: "a new agent on no matter", step: undefined },
    { name: "a matter no agent held", step: LAMP },
    { held: true, name: "a matter an agent already held", step: TAP },
  ])(
    "a Start he asks in his own words hands them over, and its result comes back to him once: $name",
    async ({ held, step }) => {
      const c = opened();
      const { t, worker } = c;
      if (held) {
        openAssignment(t.agentService, worker, {
          matter: step,
          openedBy: "owner",
        });
      }
      const words = "Start an agent to find me a lamp shop open Sunday";
      const { asking, handed } = await startedOn(c, words, { step });
      expect(handed).toHaveLength(1);
      const [work] = handed;
      if (!work) {
        throw new Error("nothing was handed over");
      }
      expect(work).toMatchObject({ entry: asking ?? 0, matter: step ?? null });
      await tick(t);
      expect(runningOn(t, work.agent)).toBe(work.assignment);
      expect(
        await call(t, work.agent, "report_work_result", {
          text: "Lamp House opens Sunday.",
        })
      ).toContain("in the conversation");
      expect(
        threadEntriesAskedIn(t.agentService.db, "", "9999")
          .filter((e) => e.follows === asking)
          .map((e) => e.answer)
      ).toEqual(["Lamp House opens Sunday."]);
    }
  );

  // Regression case: a-tapped-ask-reports-in-the-chat. He tapped "Yes, tell me when it's live"; the worker's plain
  // message was refused twice, so it asked him a card with nothing to decide (26 Dec 2026).
  test.each([
    { isTap: true as const, name: "with an answer he tapped", said: undefined },
    { name: "and Life words in its own way", said: "Look into lamp shops" },
  ])(
    "a-tapped-ask-reports-in-the-chat: a Start he asks $name brings its news and its later update as plain messages",
    async ({ isTap, said }) => {
      const c = opened();
      const { t } = c;
      const { asking, handed } = await startedOn(
        c,
        "Yes, tell me when the lamp is in stock",
        { isTap, said }
      );
      expect(handed).toHaveLength(1);
      const worker = handed[0]?.agent ?? "";
      await tick(t);
      const report = (text: string, update?: true) =>
        call(t, worker, "report_work_result", { text, update });
      expect(await report("The lamp is in stock.")).toContain(
        "in the conversation"
      );
      expect(await report("It sold out again.", true)).toContain(
        "in the conversation"
      );
      expect(
        threadEntriesAskedIn(t.agentService.db, "", "9999")
          .filter((e) => e.follows === asking)
          .map((e) => e.answer)
      ).toEqual(["The lamp is in stock.", "It sold out again."]);
    }
  );
});

// A tap kept under an ordinary key would later read as words he wrote, which may publish a page (review of #6098).
test.each([undefined, "an-ordinary-key"])(
  "a tap whose key does not say so is refused before it is kept: %p",
  async (key) => {
    const { t } = opened();
    const words = "Yes, put it online";
    expect(
      await askLife(t.agentService, { key, tap: true, words }, () => undefined)
    ).toMatchObject({ kind: "error" });
    expect(
      threadEntriesAskedIn(t.agentService.db, "", "9999").some(
        (e) => e.words === words
      )
    ).toBe(false);
  }
);

// Regression case: handed-work-loses-what-he-meant. A worker got "Put that on a page" with neither what "that" was nor
// the photo sent with it (review of #5142, 23 Dec 2026).
test("handed-work-loses-what-he-meant: a worker reads the files he attached and Life's note beside his exact words, on a forward and on a start", async () => {
  const { t, worker } = opened();
  const context = "That: the made-up kitchen quotes, 7400 the lowest";
  const file = {
    id: `file_${"a".repeat(64)}`,
    name: "kitchen.jpg",
    type: "image/jpeg",
  };
  const forwarded = "Put that on a page";
  const started = "Put that on another page";
  await asked(
    t,
    forwarded,
    handOn(t, { agent: worker, context, matter: TAP, said: forwarded }),
    undefined,
    [file]
  );
  await tick(t);
  await endTurn(t, worker);
  await asked(
    t,
    started,
    async (main) => {
      // This store is the test's own, which the start's wait never reads: it need not wait.
      using poll = spyOn(Bun, "sleep");
      poll.mockResolvedValue(undefined);
      const done = await call(t, main, "change_registered_agent", {
        action: "start",
        context,
        said: started,
        step: BIKE,
      });
      await applyAgentChanges(t.agentService);
      return done;
    },
    undefined,
    [file]
  );
  await endTurn(t, worker);
  await tick(t);
  for (const words of [forwarded, started]) {
    const told = readLedger().findLast(
      (a) => a.instruction?.quote === words && a.after.to !== undefined
    );
    expect(
      readForwardedOwnerAsk(
        t.agentService,
        { id: String(told?.after.to) },
        told?.id ?? ""
      )
    ).toMatchObject({
      context,
      files: [
        { name: file.name, path: askFilePathOf(file.id), type: file.type },
      ],
      words,
    });
    // It reaches the turn itself, not only the tool.
    const turn = t.fake.said.find(
      (m) =>
        m.message.includes("read_forwarded_owner_ask") &&
        m.message.includes(words)
    );
    expect(turn?.message).toContain(context);
    // As JSON writes it: a Windows path's backslashes are doubled there.
    expect(turn?.message).toContain(JSON.stringify(askFilePathOf(file.id)));
  }
});

// Regression case: handed-context-outlives-a-deletion (review of #5142, 23 Dec 2026): the note could restate what he
// deleted before the worker started. A second note under the same words was lost behind a plain receipt.
test("handed-context-outlives-a-deletion: anything he deletes after asking hides the note, never his words; a second note says it was not added", async () => {
  const { t, worker } = opened();
  const said = "Put that on a page";
  let second = "";
  let question = "";
  await asked(t, said, async (main) => {
    const hand = (context: string, kind = "other") =>
      call(t, main, "forward_owner_ask_to_agent", {
        agent: worker,
        context,
        kind,
        matter: TAP,
        said,
      });
    const first = await hand("The made-up secret beacon");
    second = await hand("Another note");
    question = await hand("A third note", "question");
    return first;
  });
  expect(second).toContain("not added");
  expect(question).toContain("a question takes no `context`");
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  const told = readLedger().findLast(
    (a) => a.instruction?.quote === said && a.after.to !== undefined
  );
  const read = () =>
    readForwardedOwnerAsk(
      t.agentService,
      { id: String(told?.after.to) },
      told?.id ?? ""
    );
  expect(read()).toMatchObject({
    context: "The made-up secret beacon",
    words: said,
  });
  const deleted = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  try {
    expect(read()).toMatchObject({ words: said });
    expect(read()).not.toHaveProperty("context");
    expect(deleted.mock.calls[0]?.[0].getTime()).toBeLessThanOrEqual(
      Date.parse(told?.at ?? "")
    );
  } finally {
    deleted.mockRestore();
  }
});

test.each([true, false])(
  "Matter closes before pickup without deadlock or replay (intake ran: %s)",
  async (intakeRan) => {
    const { t, worker } = opened();
    const { db } = t.agentService;
    // Requests-only 12 days earlier, worker with multiple existing assignments, newly opened Matter.
    advance(12 * 24 * 60 * MIN);
    openAssignment(t.agentService, worker, { matter: TAP, openedBy: "owner" });
    openAssignment(t.agentService, worker, { matter: BIKE, openedBy: "owner" });
    const freshMatter = "matter_00000000c0f1";
    const now = clock().toISOString();
    seedMatterEvents([
      {
        at: now,
        goal: "Check the garden hose fitting",
        id: freshMatter,
        origin: "ask",
        title: "Garden hose",
      },
    ]);
    const said = "Check which garden hose fitting fits the spigot";
    const receipt = await asked(
      t,
      said,
      handOn(t, { agent: worker, matter: freshMatter, said })
    );
    const asgId = /"assignment":"(asg_[a-z0-9]+)"/.exec(receipt)?.[1] ?? "";
    expect(asgId).toBeTruthy();

    // Intake queues ask.told; no turn has started yet.
    if (intakeRan) {
      await receiveSpokenAndForwardedOwnerAsks(t.agentService);
    }
    expect(
      db
        .query(
          "select 1 from event where assignment_id = ? and name = 'ask.told'"
        )
        .get(asgId) !== null
    ).toBe(intakeRan);
    expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
      lastTurn: null,
      pickup: "pending",
      unreadOwnerAsk: true,
    });

    // Matter is model-closed before any turn runs on asgId.
    advance(MIN);
    const closedAt = clock().toISOString();
    const closedEvent = appendMatterEvent(
      {
        at: closedAt,
        by: "model",
        ending: "done",
        kind: "closed",
        matterId: freshMatter,
        refs: [{ at: closedAt, ref: "msg:whatsapp|hose-closed" }],
      },
      {
        evidence: new Map([
          ["msg:whatsapp|hose-closed", { at: closedAt, record: "raw" }],
        ]),
      }
    );
    expect(closedEvent).not.toHaveProperty("refused");
    expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
      blocked: "its matter is closed",
      lastTurn: null,
      pickup: "blocked",
      unreadOwnerAsk: true,
    });

    // Simulate h.ask differing from the stored record.ask / event_id to ensure terminal delivery still drops the actual ask.told row.
    const handedRow = db
      .query<{ ask: string; entry_id: number }, [string]>(
        "select ask, entry_id from handed_work where assignment_id = ?"
      )
      .get(asgId);
    if (intakeRan && handedRow) {
      const aliasAsk = `${handedRow.ask}-alias`;
      seeding(db).run(
        "update handed_work set ask = ? where assignment_id = ? and entry_id = ? and ask = ?",
        [aliasAsk, asgId, handedRow.entry_id, handedRow.ask]
      );
      seeding(db).run("update cursor set name = ? where name = ?", [
        `work:${handedRow.entry_id}:${aliasAsk}`,
        `work:${handedRow.entry_id}:${handedRow.ask}`,
      ]);
    }

    // Closure must not deadlock on isHoldingHisWords, must deliver terminal line once, and must not resurrect ask.told.
    await endAgentsOnOverMatters(t.agentService);
    expect(assignmentOf(db, asgId)).toMatchObject({
      outcome: MATTER_DONE_OUTCOME,
    });
    expect(assignmentOf(db, asgId)?.closed_at).not.toBeNull();
    expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
      pickup: "closed",
      unreadOwnerAsk: false,
    });
    expect(undeliveredWork(db)).toEqual([]);
    const entries = threadEntriesAskedIn(db, "", "9999");
    const asking = entries.find((e) => e.words === said)?.id;
    expect(
      entries.filter((e) => e.follows === asking).map((e) => e.answer)
    ).toEqual(["This was closed, so Life stopped working on it."]);
    // ask.told is kept as a dropped receipt and NOT returned to spoken-asks waiting for replay.
    expect(readSpokenAndForwardedOwnerAsksCursor(db).waiting).toEqual([]);
    const eventRow = db
      .query<{ dropped_at: string | null }, [string]>(
        "select dropped_at from event where assignment_id = ? and name = 'ask.told'"
      )
      .get(asgId);
    expect(eventRow?.dropped_at).toBeString();

    // Subsequent intake + wakeDue must not spawn a replacement worker or replay the ask.
    const assignmentsBefore = db
      .query<{ n: number }, []>("select count(*) as n from assignment")
      .get()?.n;
    await tick(t);
    expect(
      db.query<{ n: number }, []>("select count(*) as n from assignment").get()
        ?.n
    ).toBe(assignmentsBefore);
  }
);

test("Stop during the runtime probe prevents a late handoff", async () => {
  const { t } = opened();
  const gate = Promise.withResolvers<undefined>();
  const checking = Promise.withResolvers<void>();
  t.agentService.runtimes.codex = {
    ...t.fake.runtime,
    refusal: () => {
      checking.resolve();
      return gate.promise;
    },
  };
  const worker = register(t.agentService, {
    brief: "Worker",
    runtime: "codex",
  });
  const end = askLife(
    t.agentService,
    { key: "probe", words: TAP_ASK },
    () => undefined
  );
  await flush();
  const receipt = handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })(
    mainOf(t)
  );
  await checking.promise;
  await stopMainSession(t.agentService, "probe");
  gate.resolve(undefined);
  expect(await receipt).toContain("Not done:");
  await end;
  expect(undeliveredWork(t.agentService.db)).toEqual([]);
  expect(
    t.agentService.db
      .query("select id from assignment where matter_id = ?")
      .get(TAP)
  ).toBeNull();
});

test("a failed availability probe does not stop another runtime's wake", async () => {
  const { t, worker } = opened();
  t.agentService.runtimes.codex = {
    ...t.fake.runtime,
    refusal: () => Promise.resolve(undefined),
  };
  const blocked = register(t.agentService, {
    brief: "Other",
    runtime: "codex",
  });
  await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: blocked, matter: TAP, said: TAP_ASK })
  );
  advance(MIN);
  await asked(
    t,
    BIKE_ASK,
    handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
  );
  t.agentService.runtimes.codex.refusal = () =>
    Promise.reject(new Error("private diagnostic"));
  await tick(t);
  expect(runningOn(t, blocked)).toBe("");
  expect(runningOn(t, worker)).toBeTruthy();
  expect(
    JSON.stringify(threadEntriesAskedIn(t.agentService.db, "", "9999"))
  ).not.toContain("private diagnostic");
});

test("blocked runtime is refused at handoff, reported once if blocked at dispatch, and delivers exactly once after recovery", async () => {
  const { t } = opened();
  const { db } = t.agentService;
  let blockReason: string | undefined = "Codex is signed out";
  const baseRuntime = t.fake.runtime;
  t.agentService.runtimes.codex = {
    ...baseRuntime,
    block: () => Promise.resolve(blockReason),
    refusal: () =>
      Promise.resolve(
        blockReason === undefined
          ? undefined
          : {
              detail: blockReason,
              refusal: { program: "Codex", reason: "signed_out" as const },
            }
      ),
  };
  const worker = register(t.agentService, {
    brief: "Codex worker",
    runtime: "codex",
  });
  // Keep the worker's initial standing assignment dormant (as a worker registered before requests-only).
  seeding(db).run("update agent set created_at = ? where id = ?", [
    new Date(clock().getTime() - 10 * MIN).toISOString(),
    worker,
  ]);
  seeding(db).run("update assignment set opened_at = ? where agent_id = ?", [
    new Date(clock().getTime() - 10 * MIN).toISOString(),
    worker,
  ]);

  // 1. Blocked at handoff: refused immediately, opens nothing on the Matter.
  const refusedReceipt = await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
  );
  expect(refusedReceipt).toContain("Not done:");
  expect(refusedReceipt).toContain("Sign in to Codex");
  expect(
    db
      .query<{ n: number }, [string]>(
        "select count(*) as n from assignment where matter_id = ?"
      )
      .get(TAP)?.n
  ).toBe(0);

  // 2. Unblocked at handoff, then blocked before dispatch: reported once across repeated ticks.
  blockReason = undefined;
  const handedReceipt = await asked(
    t,
    BIKE_ASK,
    handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
  );
  const asgId = /"assignment":"(asg_[a-z0-9]+)"/.exec(handedReceipt)?.[1] ?? "";
  expect(asgId).toBeTruthy();

  blockReason = "Codex is signed out";
  await tick(t);
  advance(MIN);
  await tick(t);
  expect(runningOn(t, worker)).toBe("");
  expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
    blocked: "runtime is currently blocked",
    lastTurn: null,
    pickup: "blocked",
    unreadOwnerAsk: true,
  });
  const entriesAfterBlock = threadEntriesAskedIn(db, "", "9999");
  const asking = entriesAfterBlock.find((e) => e.words === BIKE_ASK)?.id;
  const notices = entriesAfterBlock
    .filter((e) => e.follows === asking)
    .map((e) => e.answer);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("Sign in to Codex");
  expect(undeliveredWork(db)).toHaveLength(1);

  // 3. Block clears: worker picks up the ask and delivers the real result exactly once.
  blockReason = undefined;
  advance(MIN);
  await tick(t);
  expect(runningOn(t, worker)).toBe(asgId);
  expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
    pickup: "running",
  });
  expect(
    await call(t, worker, "report_work_result", {
      text: "Spoke Shop opens Sunday.",
    })
  ).toContain("in the conversation");
  expect(
    await call(t, worker, "report_work_result", {
      text: "Duplicate result.",
    })
  ).toContain("Not done");
  await endTurn(t, worker);
  expect(undeliveredWork(db)).toEqual([]);
  const finalReplies = threadEntriesAskedIn(db, "", "9999")
    .filter((e) => e.follows === asking)
    .map((e) => e.answer);
  expect(finalReplies).toEqual([...notices, "Spoke Shop opens Sunday."]);
});

test("pre-prompt refusal during worker start reports once and recovers to exactly-once delivery", async () => {
  const { t, worker } = opened();
  const { db } = t.agentService;
  const baseRuntime = t.fake.runtime;
  let shouldRefuse = true;
  t.agentService.runtimes.claude = {
    ...baseRuntime,
    start: async (agent, packet) => {
      if (shouldRefuse) {
        throw new PrePromptCancelled("account unavailable", {
          program: "Codex",
          reason: "account_unavailable",
        });
      }
      return await baseRuntime.start(agent, packet);
    },
  };
  const receipt = await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
  );
  const asgId = /"assignment":"(asg_[a-z0-9]+)"/.exec(receipt)?.[1] ?? "";
  await tick(t);
  advance(MIN);
  await tick(t);
  // Turn was rolled back (0 turns), failure told once, read_assignment exposes blocked.
  expect(
    db
      .query<{ n: number }, [string]>(
        "select count(*) as n from turn where assignment_id = ?"
      )
      .get(asgId)?.n
  ).toBe(0);
  expect(assignmentRecordOf(t.agentService, asgId)).toMatchObject({
    blocked: "runtime is currently blocked",
    pickup: "blocked",
    unreadOwnerAsk: true,
  });
  const asking = threadEntriesAskedIn(db, "", "9999").find(
    (e) => e.words === TAP_ASK
  )?.id;
  expect(
    threadEntriesAskedIn(db, "", "9999").filter((e) => e.follows === asking)
  ).toHaveLength(1);

  shouldRefuse = false;
  advance(MIN);
  await tick(t);
  expect(runningOn(t, worker)).toBe(asgId);
  expect(
    await call(t, worker, "report_work_result", { text: "Buy a 15 mm washer." })
  ).toContain("in the conversation");
  await endTurn(t, worker);
  expect(undeliveredWork(db)).toEqual([]);
});

test("work he handed on whose starts are refused with no reason given is told in its own conversation, once, and nowhere else", async () => {
  const { t, worker } = opened();
  const { db } = t.agentService;
  t.agentService.runtimes.claude = {
    ...t.fake.runtime,
    start: () => Promise.reject(new PrePromptCancelled("no such root")),
  };
  await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
  );
  for (let i = 0; i < 20; i += 1) {
    await tick(t);
    advance(MIN);
  }
  const entries = threadEntriesAskedIn(db, "", "9999");
  const asking = entries.find((e) => e.words === TAP_ASK)?.id;
  const told = entries.filter((e) => e.answer?.includes("can’t run") === true);
  expect(told).toHaveLength(1);
  expect(told[0]?.follows).toBe(asking);
  expect(undeliveredWork(db)).toHaveLength(1);
});

test("read_assignment distinguishes legitimate busy wait, active wait after pickup, and owner hold", async () => {
  const { t, worker } = opened();
  const { db } = t.agentService;
  const firstReceipt = await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
  );
  const firstId =
    /"assignment":"(asg_[a-z0-9]+)"/.exec(firstReceipt)?.[1] ?? "";
  await tick(t);
  expect(runningOn(t, worker)).toBe(firstId);

  // Second handoff while worker is legitimately busy on firstId: pending with busyOn, no false failure.
  const secondReceipt = await asked(
    t,
    BIKE_ASK,
    handOn(t, { agent: worker, matter: BIKE, said: BIKE_ASK })
  );
  const secondId =
    /"assignment":"(asg_[a-z0-9]+)"/.exec(secondReceipt)?.[1] ?? "";
  await tick(t);
  expect(assignmentRecordOf(t.agentService, secondId)).toMatchObject({
    busyOn: firstId,
    lastTurn: null,
    pickup: "pending",
    unreadOwnerAsk: true,
  });
  const bikeAsking = threadEntriesAskedIn(db, "", "9999").find(
    (e) => e.words === BIKE_ASK
  )?.id;
  expect(
    threadEntriesAskedIn(db, "", "9999").filter((e) => e.follows === bikeAsking)
  ).toHaveLength(0);

  // First assignment sets an explicit wait and ends: legitimately waiting.
  await call(t, worker, "set_assignment_wake_conditions", {
    events: [],
    reason: "Waiting for hardware store to open",
    until: ahead(600 * MIN),
  });
  await endTurn(t, worker);
  expect(assignmentRecordOf(t.agentService, firstId)).toMatchObject({
    lastTurn: { begun: true, outcome: "waited" },
    pickup: "waiting",
    unreadOwnerAsk: false,
  });

  // Owner holds TAP: read_assignment reports blocked by owner hold.
  appendMatterEvent({
    action: "take",
    at: clock().toISOString(),
    by: "owner",
    kind: "control",
    matterId: TAP,
  });
  expect(assignmentRecordOf(t.agentService, firstId)).toMatchObject({
    blocked: "owner is handling this matter",
    pickup: "blocked",
    unreadOwnerAsk: false,
  });
});

test("forward_owner_ask_to_agent `interrupt` cuts the named assignment's running turn; a question refuses it", async () => {
  const { t, worker } = opened();
  const handed = await asked(
    t,
    TAP_ASK,
    handOn(t, { agent: worker, matter: TAP, said: TAP_ASK })
  );
  const to = /"assignment":"(asg_[a-z0-9]+)"/.exec(handed)?.[1];
  expect(to).toBeDefined();
  await tick(t);
  const running = openTurn(t.agentService.db, worker);
  expect(running?.assignment_id).toBe(to);

  const words = "Stop, do not buy anything for the tap";
  const refused = await asked(
    t,
    words,
    handOn(t, {
      agent: worker,
      interrupt: true,
      kind: "question",
      said: words,
      to,
    })
  );
  expect(refused).toContain("cannot `interrupt`");
  expect(openTurn(t.agentService.db, worker)?.id).toBe(running?.id);

  const again = "Stop now, do not buy anything for the tap";
  const cut = await asked(
    t,
    again,
    handOn(t, { agent: worker, interrupt: true, said: again, to })
  );
  expect(cut).toContain('"interrupted":true');
  expect(turnOf(t.agentService.db, running?.id ?? 0)?.outcome).toBe("cut");
  await tick(t);
  expect(t.fake.said.at(-1)?.message).toContain(again);
});

test("notActiveOf and assignmentRecordOf return differentiated actionable errors", async () => {
  const { t, worker } = opened();
  const { db } = t.agentService;
  await asked(t, "Check the order", async (mainId) => {
    expect(mainId).toStartWith("agt_");
    // Missing agent -> points to read_registered_agents and change_registered_agent start.
    expect(
      await handOn(t, { agent: "agt_deadbeef0000", said: "Check the order" })(
        mainId
      )
    ).toContain("read_registered_agents");
    // Built-in role -> explains built-in role.
    expect(
      await handOn(t, { agent: mainId, said: "Check the order" })(mainId)
    ).toContain("built-in role (main)");
    // Stopped worker -> suggests resume or start.
    seeding(db).run("update agent set status = 'stopped' where id = ?", [
      worker,
    ]);
    const stoppedErr = await handOn(t, {
      agent: worker,
      said: "Check the order",
    })(mainId);
    expect(stoppedErr).toContain("stopped");
    expect(stoppedErr).toContain("resume");
    // Ended worker -> suggests starting a new worker.
    seeding(db).run("update agent set status = 'ended' where id = ?", [worker]);
    const endedErr = await handOn(t, {
      agent: worker,
      said: "Check the order",
    })(mainId);
    expect(endedErr).toContain("ended");
    expect(endedErr).toContain("change_registered_agent");
    // Unknown assignment -> includes asg_ hint.
    expect(assignmentRecordOf(t.agentService, "matter_bad")).toMatchObject({
      error: expect.stringContaining("asg_…") as unknown,
    });
    // Built-in role assignment -> differentiates built-in role with asg_ hint.
    const mainAsg =
      db
        .query<{ id: string }, [string]>(
          "select id from assignment where agent_id = ? limit 1"
        )
        .get(mainId)?.id ?? "";
    expect(assignmentRecordOf(t.agentService, mainAsg)).toMatchObject({
      error: expect.stringContaining("built-in role main") as unknown,
    });
    return "";
  });
});
