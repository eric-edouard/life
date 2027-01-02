import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  cardResultsOf,
  handedRecordName,
  owedWorkOf,
  reportingWorkOf,
} from "../../agent-service-reads/handed-work-reads";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { lastTurns } from "../../agent-service-reads/turn-event-reads";
import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import type { Preferences } from "../../core/preferences";
import { setSettings } from "../../core/settings";
import * as ownerState from "../../host/owner-requests/owner-state";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { ALREADY_TOLD } from "../../memory/owner-requests/gate-verdict";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import { openAssignment, register } from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { saveSpokenAndForwardedOwnerAsksCursor } from "../store/agent-event-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { deliverHandedWork, takeHandedResults } from "../store/handed-results";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import {
  advance,
  ahead,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { pollAnswers } from "./answer-poll";
import { checkPendingOwnerRequests } from "./gate";
import { submitAgentRequest } from "./owner-request-asks";

// Only what I ask: a card reaches him when it answers an ask he made and code finds that ask, his own words, on the very
// work the card is from. Two made-up agents, each with an ask of his; every card is asked in a later turn of theirs, on
// no act of his (a follow-up pushes anyway).

const PLUMBER = "Tell me when the plumber replies";
const PAINTER = "Find out what the painter costs";

/** A made-up card, but for its question and deadline. */
const CARD = {
  ask: "Pick a day",
  context: "A made-up reason to ask.",
  options: [
    { id: "tue", label: "Tuesday" },
    { id: "wed", label: "Wednesday" },
  ],
  push: "now" as const,
  question: "Which day suits you?",
  recommended: "tue",
  title: "Book the plumber",
};

const moment = spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
  line: "available",
});
afterEach(() => {
  setLevel();
  setSettings({ agentService: null });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  moment.mockResolvedValue({ line: "available" });
});

function setLevel(minInterruptImpact?: Preferences["minInterruptImpact"]) {
  setSettings({
    preferences: minInterruptImpact === undefined ? {} : { minInterruptImpact },
  });
}

const VISIT = "matter_00000000c0b1";

/** Each agent with his ask handed to it, in a turn its own deadline woke; `isOnMatter`, the plumber's work is a matter's; `isRequestsOnly`, agents work only on what he asks from now. */
const handed = async (isOnMatter = false, isRequestsOnly = false) => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const t = setup();
  const { agentService } = t;
  const { db } = agentService;
  agentService.runtimes.claude = t.fake.runtime;
  saveSpokenAndForwardedOwnerAsksCursor(db, {
    line: existsSync(LEDGER)
      ? readFileSync(LEDGER, "utf8").split("\n").length - 1
      : 0,
    waiting: [],
  });
  /** Every push owed so far: the queue itself drops one no phone took within a day. */
  const owedPushes = new Map<number, string>();
  const keepOwedPushes = () => {
    for (const p of readUnsentThreadPushes(db)) {
      owedPushes.set(p.entryId, p.kind);
    }
  };
  const tick = async () => {
    keepOwedPushes();
    await receiveSpokenAndForwardedOwnerAsks(agentService);
    await wakeDue(agentService);
    await flush();
  };
  const registered = (brief: string) =>
    register(agentService, { brief, runtime: "claude" });
  const before = new Map<string, string>();
  if (isRequestsOnly) {
    // Registered before it, so that their only work is his ask.
    before.set(PLUMBER, registered(PLUMBER));
    before.set(PAINTER, registered(PAINTER));
    advance(MIN);
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "claude", model: "default" },
        requestedWorkSince: ahead(0),
      },
    });
    advance(MIN);
  }
  /** He asks `words` in his Life thread, and the main session hands them to `agent`; what it was given, before any tick. */
  const hand = async (agent: string, words: string, more: object = {}) => {
    const end = askLife(agentService, { key: words, words }, () => undefined);
    await flush();
    const main =
      db
        .query<{ id: string }, []>("select id from agent where role = 'main'")
        .get()?.id ?? "";
    const ref = t.fake.said.at(-1)?.ref ?? "";
    await callAgentToolOf(t, main, "forward_owner_ask_to_agent", {
      agent,
      said: words,
      ...more,
    });
    t.fake.hear(ref, { kind: "words", text: "On it." });
    t.fake.exit(ref);
    await end;
    const row = db
      .query<{ ask: string; assignment: string; entry: number }, [string]>(
        "select h.ask, h.assignment_id as assignment, h.entry_id as entry from handed_work h join assignment s on s.id = h.assignment_id where s.agent_id = ? order by h.rowid desc"
      )
      .get(agent);
    if (!row) {
      throw new Error(`${words} was not handed over`);
    }
    return row;
  };
  const work = [];
  for (const words of [PLUMBER, PAINTER]) {
    const agent = before.get(words) ?? registered(words);
    const row = await hand(agent, words);
    await tick();
    await callAgentToolOf(t, agent, "set_assignment_wake_conditions", {
      events: [],
      reason: "waiting for their reply",
      until: ahead(30 * MIN),
    });
    t.fake.exit(
      db
        .query<{ session: string }, [string]>(
          "select session from agent where id = ?"
        )
        .get(agent)?.session ?? ""
    );
    await flush();
    work.push({ ...row, agent });
    advance(MIN);
  }
  const [plumber, painter] = work;
  if (!(plumber && painter)) {
    throw new Error("no work was handed over");
  }
  if (isOnMatter) {
    seedMatterEvents([
      {
        areas: ["home"],
        at: clock().toISOString(),
        goal: "The sink works",
        id: VISIT,
        title: "Plumber's visit",
      },
    ]);
    seeding(db).run("update assignment set matter_id = ? where id = ?", [
      VISIT,
      plumber.assignment,
    ]);
  }
  advance(60 * MIN);
  await tick();
  const rowOf = (id: string): AssignmentRow => {
    const s = assignmentOf(db, id);
    if (!s) {
      throw new Error(`no assignment ${id}`);
    }
    return s;
  };
  let asked = 0;
  /** What his thread says of the plumber's work, following `entry`. */
  const repliesTo = (entry = plumber.entry) =>
    threadEntriesAskedIn(db, "", "9999").filter((e) => e.follows === entry);
  /** The kind of each push owed on those. */
  const threadPushes = (entry = plumber.entry) => {
    const replies = new Set(repliesTo(entry).map((e) => e.id));
    keepOwedPushes();
    return [...owedPushes]
      .filter(([reply]) => replies.has(reply))
      .map(([, kind]) => kind);
  };
  return {
    agentService,
    /** A card of the plumber's work, `answersAsk` as given. */
    ask: async (answersAsk?: string, more: object = {}) => {
      asked += 1;
      const { id } = await submitAgentRequest(
        agentService,
        rowOf(plumber.assignment),
        {
          ...CARD,
          deadline: ahead(48 * 60 * MIN),
          question: `Did the plumber's answer ${asked} suit you?`,
          ...(answersAsk === undefined ? {} : { answersAsk }),
          ...more,
        }
      );
      return id;
    },
    /** What the gate says of card `id`, and what it recorded of his ask. */
    gated: async (id: string) => {
      await checkPendingOwnerRequests(agentService, clock());
      const d = readSubmittedRequestById(id)?.delivered;
      return [d?.verdict, d?.silent === true, d?.rules, d?.isHisAsk];
    },
    /** How often he was notified of the plumber's news: by card `id`, and by its result in his thread. */
    notified: (id: string) => {
      const d = readSubmittedRequestById(id)?.delivered;
      return {
        card: d?.verdict === "deliver" && d.silent !== true ? 1 : 0,
        thread: threadPushes().length,
      };
    },
    hand,
    painter,
    plumber,
    /** The plumber's work as stored now. */
    row: () => rowOf(plumber.assignment),
    t,
    replies: repliesTo,
    threadPushes,
    tick,
    /** The plumber's agent calls `tool`, which is not refused. */
    works: async (tool: string, args: object) => {
      const said = await callAgentToolOf(t, plumber.agent, tool, args);
      expect(said).toContain('"isError":false');
    },
  };
};

const QUIET = ["hold" as const, false, ["only what he asks"], false];

test("only-what-i-ask: news he asked for pushes, the same card without his ask waits, whatever the level had been", async () => {
  const c = await handed();
  setLevel("asked");
  const other = await c.ask();
  const news = await c.ask(c.plumber.ask);
  expect(await c.gated(other)).toEqual(QUIET);
  expect(await c.gated(news)).toEqual(["deliver", false, ["urgent"], true]);
  // Urgent only: his ask goes at a good moment, any other near its deadline.
  setLevel("high");
  const soon = { push: "good_moment" };
  expect(await c.gated(await c.ask(c.plumber.ask, soon))).toEqual([
    "deliver",
    false,
    ["good moment"],
    true,
  ]);
  expect(await c.gated(await c.ask(undefined, soon))).toEqual([
    "hold",
    false,
    ["urgent only"],
    false,
  ]);
  // Life decides lets the waiting one through.
  setLevel("medium");
  expect(await c.gated(other)).toEqual(["deliver", false, ["urgent"], false]);
});

test("only-what-i-ask: a false claim is refused with what to do: no such ask, another work's, one finished", async () => {
  const c = await handed();
  setLevel("asked");
  const refused = async (ask: string, why: string) => {
    await expect(c.ask(ask)).rejects.toThrow(why);
    await expect(c.ask(ask)).rejects.toThrow("Leave `answersAsk` out");
  };
  await refused("entry_00000000dead", "not an ask of his handed to this work");
  await refused(c.painter.ask, "not an ask of his handed to this work");
  // Reported in his thread before the gate looked: told once.
  const waiting = await c.ask(c.plumber.ask);
  await callAgentToolOf(c.t, c.plumber.agent, "report_work_result", {
    text: "The plumber can come on Friday.",
  });
  expect(await c.gated(waiting)).toEqual([
    "deliver",
    true,
    [ALREADY_TOLD],
    false,
  ]);
  await refused(c.plumber.ask, "is finished");
});

test("only-what-i-ask: an ask he deleted, or whose work ended, no longer lets a card through", async () => {
  for (const [end, why] of [
    [
      (c: Awaited<ReturnType<typeof handed>>) =>
        blankThreadEntries(
          c.agentService.db,
          [c.plumber.entry],
          [],
          clock().toISOString()
        ),
      "not an ask of his handed to this work",
    ],
    [
      (c: Awaited<ReturnType<typeof handed>>) =>
        closeOpenAssignment(c.agentService.db, c.plumber.assignment, {
          outcome: "done",
        }),
      "has ended",
    ],
  ] as const) {
    const c = await handed();
    setLevel("asked");
    end(c);
    await expect(c.ask(c.plumber.ask)).rejects.toThrow(why);
  }
});

test("only-what-i-ask: an asker with no work of his can't claim an ask at all", async () => {
  await expect(
    submitOwnerRequest("made-up-app", {
      ...CARD,
      answersAsk: "entry_00000000dead",
      deadline: ahead(48 * 60 * MIN),
    })
  ).rejects.toThrow("`answersAsk` is for an agent's card");
});

test("only-what-i-ask: an agent's Face ID check waits like its other cards; at any other level it pushes at once", async () => {
  const c = await handed();
  const check = () =>
    submitAgentRequest(
      c.agentService,
      c.row(),
      {
        ...CARD,
        deadline: ahead(10 * MIN),
        options: [
          { id: "confirm", label: "Confirm", verifiesOwner: true },
          { id: "no", label: "Not me" },
        ],
        question: "Is it you?",
        recommended: "confirm",
      },
      undefined,
      { verifiesOwner: true }
    );
  setLevel("high");
  expect(readSubmittedRequestById((await check()).id)?.delivered).toMatchObject(
    { rules: ["face id"], verdict: "deliver" }
  );
  setLevel("asked");
  advance(MIN);
  expect(await c.gated((await check()).id)).toEqual(QUIET);
});

type Handed = Awaited<ReturnType<typeof handed>>;
const FINISH = ["finish_assignment", { outcome: "He comes Friday." }] as const;
const tagged = (c: Handed, more: object = {}) => c.ask(c.plumber.ask, more);

/** The plumber's running turn ends as `end`, in the one path every turn settles through. */
const settles = async (
  c: Handed,
  end: Parameters<typeof settleAgentTurn>[2]
) => {
  const turn = openTurn(c.agentService.db, c.plumber.agent);
  expect(await settleAgentTurn(c.agentService, turn?.id ?? 0, end)).toBe(true);
};
/** The plumber's running turn fails as `end`, its retries spent on turns that began and failed. */
const failsAgain = async (
  c: Handed,
  end: Omit<Parameters<typeof settleAgentTurn>[2], "ok">
) => {
  const { db } = c.agentService;
  const { agent, assignment } = c.plumber;
  const seed = seeding(db);
  seed.run(
    "update turn set cause = 'retry', outcome = case when ended_at is null then outcome else 'failed' end where assignment_id = ?",
    [assignment]
  );
  const at = clock().toISOString();
  for (let i = 0; i < 3; i += 1) {
    seed.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values ((select min(0, min(id)) - 1 from turn), ?1, ?2, 'retry', ?3, ?3, ?3, 'failed')",
      [agent, assignment, at]
    );
  }
  await settles(c, { ...end, ok: false });
};

/** Every way work ends, or gives up, with no `finish_assignment`. */
const UNFINISHED: {
  end: (c: Handed) => Promise<void>;
  /** His thread says it with no notification. */
  isQuiet?: true;
  name: string;
}[] = [
  {
    end: (c) => failsAgain(c, { why: "a made-up error" }),
    name: "its turns keep failing",
  },
  {
    end: (c) =>
      failsAgain(c, { failure: "provider", providerFailure: "usage_limit" }),
    name: "its provider keeps refusing",
  },
  {
    end: async (c) => {
      seeding(c.agentService.db).run(
        "update turn set reminded_at = ? where agent_id = ? and ended_at is null",
        [clock().toISOString(), c.plumber.agent]
      );
      await settles(c, { ok: true });
    },
    name: "its turn ends with no wait and no finish, reminded once",
  },
  {
    end: (c) =>
      closeAssignment(
        c.agentService,
        c.plumber.assignment,
        "its matter is done"
      ),
    isQuiet: true,
    name: "its matter closes",
  },
  {
    end: async (c) => {
      const { db } = c.agentService;
      await c.works("set_assignment_wake_conditions", {
        events: [],
        reason: "his answer",
        until: ahead(30 * MIN),
      });
      c.t.fake.exit(agentOf(db, c.plumber.agent)?.session ?? "");
      await flush();
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "claude", model: "default" },
          scopes: { "area:home": { allowed: ["made-up-instance"] } },
        },
      });
      const agent = agentOf(db, c.plumber.agent);
      if (!agent) {
        throw new Error("no agent");
      }
      await runAgentTurn(c.agentService, {
        agent,
        assignmentId: c.plumber.assignment,
        cause: "deadline",
        context: { canClaim: () => true, mode: "wake", selectedEvents: [] },
        dispatch: () => Promise.reject(new Error("never reached")),
      });
      expect(assignmentOf(db, c.plumber.assignment)?.why_not_started).toContain(
        "may not see work"
      );
    },
    name: "his agent choices refuse its next turn",
  },
];

interface Ending {
  by: "card" | "nothing" | "thread";
  isDirect?: true;
  /** What his thread pushes, when it tells him: an answer unless the work stopped without one. */
  kind?: "thread.failed";
  name: string;
  run: (c: Handed) => Promise<string>;
}

/** A card on his ask that a bad moment holds while `end` runs, which pushes `thread` times in his thread. */
const whileHeld = async (
  c: Handed,
  end: () => Promise<unknown>,
  thread = 0
) => {
  const id = await tagged(c);
  moment.mockResolvedValue({
    badUntil: clock().getTime() + 15 * MIN,
    line: "in a meeting",
  });
  expect((await c.gated(id)).slice(0, 2)).toEqual(["hold", false]);
  await end();
  expect(c.notified(id)).toEqual({ card: 0, thread });
  moment.mockResolvedValue({ line: "available" });
  return id;
};

/** Each of those ends on a card held, one that already notified him, and one withdrawn before it could. */
const UNFINISHED_ENDINGS: Ending[] = UNFINISHED.flatMap(
  ({ end, isQuiet, name }): Ending[] => [
    {
      by: "card",
      name: `${name}, its card held`,
      run: (c) => whileHeld(c, () => end(c)),
    },
    {
      by: "card",
      name: `${name}, its card having notified him`,
      run: async (c) => {
        const id = await tagged(c);
        expect((await c.gated(id)).slice(0, 2)).toEqual(["deliver", false]);
        await end(c);
        return id;
      },
    },
    {
      by: isQuiet ? "nothing" : "thread",
      kind: "thread.failed",
      name: `${name}, its card then withdrawn`,
      run: async (c) => {
        const id = await whileHeld(c, () => end(c));
        await submitOwnerRequest(AGENT_SERVICE_ID, {
          agent: c.plumber.agent,
          why: "A made-up reason",
          withdraw: id,
        });
        return id;
      },
    },
  ]
);

/** How the work brings the news he asked for, up to its last card; and which of the two then notifies him. */
const ENDINGS: Ending[] = [
  ...UNFINISHED_ENDINGS,
  {
    by: "card",
    name: "it finishes before the gate looks",
    run: async (c) => {
      const id = await tagged(c);
      await c.works(...FINISH);
      return id;
    },
  },
  {
    by: "card",
    name: "it finishes in a bad moment that holds the card",
    run: (c) => whileHeld(c, () => c.works(...FINISH)),
  },
  {
    by: "card",
    name: "it finishes after the card notified him",
    run: async (c) => {
      const id = await tagged(c);
      await c.gated(id);
      await c.works(...FINISH);
      return id;
    },
  },
  {
    by: "card",
    name: "its one card named no ask",
    run: async (c) => {
      const id = await c.ask();
      await c.works(...FINISH);
      return id;
    },
  },
  {
    by: "card",
    name: "its matter goes to another agent, the card still waiting",
    run: async (c) => {
      const id = await tagged(c);
      closeOpenAssignment(c.agentService.db, c.plumber.assignment, {
        outcome: "done",
      });
      openAssignment(c.agentService, c.painter.agent, {
        matter: VISIT,
        openedBy: "owner",
      });
      return id;
    },
  },
  {
    by: "thread",
    name: "its card is withdrawn after it finished, never having notified",
    run: async (c) => {
      const id = await tagged(c);
      await c.works(...FINISH);
      await submitOwnerRequest(AGENT_SERVICE_ID, {
        agent: c.plumber.agent,
        why: "A made-up reason",
        withdraw: id,
      });
      return id;
    },
  },
  {
    by: "thread",
    name: "its card asked for no push",
    run: async (c) => {
      const id = await tagged(c, { push: "none" });
      await c.works(...FINISH);
      return id;
    },
  },
  {
    by: "thread",
    name: "it reports in his thread, then finishes",
    run: async (c) => {
      const id = await tagged(c);
      await c.works("report_work_result", { text: "He comes Friday." });
      await c.works(...FINISH);
      return id;
    },
  },
  {
    by: "thread",
    isDirect: true,
    name: "a direct task finishes: its card goes with it",
    run: async (c) => {
      const id = await tagged(c);
      await c.works(...FINISH);
      return id;
    },
  },
];

test.each(
  ENDINGS.flatMap((ending) =>
    (["asked", "high", "medium"] as const).map((level) => ({
      ...ending,
      level,
    }))
  )
)(
  "asked-news-told-once: at $level, $name: $by notifies him, never both",
  async ({ by, isDirect, kind = "thread.answered", level, run }) => {
    const c = await handed(isDirect !== true);
    setLevel(level);
    const id = await run(c);
    // Every later look of the gate, past the longest bad moment and into the deadline's margin.
    for (const wait of [0, 20 * MIN, 13 * HOUR, 30 * HOUR]) {
      advance(wait);
      await checkPendingOwnerRequests(c.agentService, clock());
      expect(c.notified(id)).toEqual({
        card: by === "card" ? 1 : 0,
        thread: by === "thread" ? 1 : 0,
      });
    }
    expect(c.threadPushes()).toEqual(by === "thread" ? [kind] : []);
    expect(c.replies()).toHaveLength(by === "card" ? 0 : 1);
    expect(cardResultsOf(c.agentService.db)).toEqual([]);
  }
);

/** The plumber's running turn ends at its runtime, as an outage ends it. */
const cutOff = async (c: Handed) => {
  const { session } = agentOf(c.agentService.db, c.plumber.agent) ?? {};
  c.t.fake.exit(session ?? "", false, { why: "a made-up error" });
  await flush();
};

const outage = (c: Handed) => failsAgain(c, { why: "a made-up error" });

/** The plumber's next turn, once `wait` passed, and why it woke. */
const wakesAfter = async (c: Handed, wait: number, cause: string) => {
  advance(wait);
  await c.tick();
  expect(openTurn(c.agentService.db, c.plumber.agent)?.cause).toBe(cause);
};

/** Its running turn and the three retries after it all fail. */
const failsThrough = async (c: Handed) => {
  await cutOff(c);
  for (const wait of [5, 10, 20]) {
    await wakesAfter(c, wait * MIN, "retry");
    await cutOff(c);
  }
};

/** His card notified him, then an outage spent the retries; he answers, and the task wakes. */
const answeredAfterOutage = async (c: Handed) => {
  await pollAnswers(c.agentService);
  const id = await tagged(c);
  expect((await c.gated(id)).slice(0, 2)).toEqual(["deliver", false]);
  await outage(c);
  await cutOff(c);
  expect(c.threadPushes()).toEqual(["thread.failed"]);
  await answerSubmittedRequest(id, ["tue"]);
  advance(21 * MIN);
  await pollAnswers(c.agentService);
  await wakesAfter(c, 0, "answer");
};

const withdraws = (c: Handed, id: string) =>
  submitOwnerRequest(AGENT_SERVICE_ID, {
    agent: c.plumber.agent,
    why: "A made-up reason",
    withdraw: id,
  });

/** A direct task spends its retries and stays open: that is news of its own, beside its cards and its result. */
const STAYS_OPEN: {
  /** Also with only work he asked for since a moment (`requestedWorkSince`), where a default wait wakes nothing. */
  isAlsoRequested?: true;
  /** Whether its result is still owed at the end. */
  isOwed?: true;
  name: string;
  pushes: ("thread.answered" | "thread.failed")[];
  run: (c: Handed) => Promise<unknown>;
}[] = [
  {
    isAlsoRequested: true,
    isOwed: true,
    name: "its card, which notified him, lapses unanswered",
    pushes: ["thread.failed"],
    run: async (c) => {
      await pollAnswers(c.agentService);
      const id = await tagged(c);
      expect((await c.gated(id)).slice(0, 2)).toEqual(["deliver", false]);
      await outage(c);
      await cutOff(c);
      expect(c.notified(id)).toEqual({ card: 1, thread: 1 });
      advance(49 * HOUR);
      await checkPendingOwnerRequests(c.agentService, clock());
      await pollAnswers(c.agentService);
      await c.tick();
    },
  },
  {
    isAlsoRequested: true,
    isOwed: true,
    name: "its held card is withdrawn, with no other",
    pushes: ["thread.failed"],
    run: async (c) => {
      const id = await whileHeld(c, () => outage(c), 1);
      await withdraws(c, id);
    },
  },
  {
    isOwed: true,
    name: "its held card is replaced, and the new one notifies him",
    pushes: ["thread.failed"],
    run: async (c) => {
      await withdraws(c, await whileHeld(c, () => outage(c), 1));
      const id = await tagged(c);
      expect((await c.gated(id)).slice(0, 2)).toEqual(["deliver", false]);
    },
  },
  {
    isAlsoRequested: true,
    name: "he answers its card, and it finishes",
    pushes: ["thread.failed", "thread.answered"],
    run: async (c) => {
      await answeredAfterOutage(c);
      await c.works(...FINISH);
    },
  },
  {
    isAlsoRequested: true,
    isOwed: true,
    name: "he answers its card, and it keeps failing",
    pushes: ["thread.failed", "thread.failed"],
    run: async (c) => {
      await answeredAfterOutage(c);
      await failsThrough(c);
    },
  },
  {
    name: "with no card, it recovers and finishes",
    pushes: ["thread.failed", "thread.answered"],
    run: async (c) => {
      await outage(c);
      await cutOff(c);
      await wakesAfter(c, 25 * HOUR, "deadline");
      await c.works(...FINISH);
    },
  },
  {
    isOwed: true,
    name: "the same outage goes on past its default wait: told once",
    pushes: ["thread.failed"],
    run: async (c) => {
      await outage(c);
      await cutOff(c);
      await wakesAfter(c, 25 * HOUR, "deadline");
      await failsThrough(c);
    },
  },
];

test.each(
  STAYS_OPEN.flatMap((c) =>
    (["asked", "high", "medium"] as const).flatMap((level) => [
      { ...c, isRequestsOnly: false, level },
      ...(c.isAlsoRequested ? [{ ...c, isRequestsOnly: true, level }] : []),
    ])
  )
)(
  "still-failing-is-news: at $level, requests only $isRequestsOnly, $name",
  async ({ isOwed, isRequestsOnly, level, pushes, run }) => {
    const c = await handed(false, isRequestsOnly);
    const { db } = c.agentService;
    setLevel(level);
    await run(c);
    await checkPendingOwnerRequests(c.agentService, clock());
    expect(c.threadPushes()).toEqual(pushes);
    expect(owedWorkOf(db, c.plumber.assignment)).toHaveLength(isOwed ? 1 : 0);
    expect(cardResultsOf(db)).toEqual([]);
  }
);

/** The plumber's running turn is over and waits, and from now on a turn begins only when the test says. */
const holdsBegin = async (c: Handed) => {
  await c.works("set_assignment_wake_conditions", {
    events: [],
    reason: "waiting for their reply",
    until: ahead(90 * 24 * HOUR),
  });
  c.t.fake.exit(agentOf(c.agentService.db, c.plumber.agent)?.session ?? "");
  await flush();
  c.t.fake.holdBegun();
};

/** The plumber's next turn, due within `due`, and its three retries all fail, each begun (its ask read) or never started. */
const outageOf = async (
  c: Handed,
  turns: "begun" | "never started",
  due = HOUR
) => {
  const { db } = c.agentService;
  const { agent, assignment } = c.plumber;
  for (const wait of [due, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await c.tick();
    const ref = c.t.fake.said.findLast((x) => x.ref.startsWith(agent))?.ref;
    expect(openTurn(db, agent)).not.toBeNull();
    if (turns === "begun") {
      c.t.fake.begin(ref ?? "");
      await flush();
    }
    c.t.fake.exit(ref ?? "", false, { why: "a made-up error" });
    await flush();
    expect(openTurn(db, agent)).toBeNull();
    const [last] = lastTurns(db, assignment);
    expect([last?.outcome, last?.begun_at !== null]).toEqual([
      "failed",
      turns === "begun",
    ]);
  }
};

const SECOND_ASK = "Ask the plumber for his price too";

/** His second ask on the plumber's work, the first one's result already told (`isFirstOwed`: still owed). */
const asksAgain = async (c: Handed, isFirstOwed = false, more: object = {}) => {
  if (!isFirstOwed) {
    await c.works("report_work_result", { text: "He comes Friday." });
  }
  await holdsBegin(c);
  return await c.hand(c.plumber.agent, SECOND_ASK, {
    to: c.plumber.assignment,
    ...more,
  });
};

describe.each([false, true])(
  "still-failing-is-news: turns that never start, requests only %p",
  (isRequestsOnly) => {
    test.each([1, 2])(
      "%p outages before any turn starts, then one that reads the ask: told once, at the first",
      async (unstarted) => {
        const c = await handed(false, isRequestsOnly);
        const { entry, assignment } = await asksAgain(c);
        expect(assignment).toBe(c.plumber.assignment);
        for (let i = 0; i < unstarted; i += 1) {
          await outageOf(c, "never started");
          expect(owedWorkOf(c.agentService.db, assignment)).toEqual([]);
          expect(c.threadPushes(entry)).toEqual(["thread.failed"]);
        }
        await outageOf(c, "begun");
        expect(owedWorkOf(c.agentService.db, assignment)).toHaveLength(1);
        expect(c.threadPushes(entry)).toEqual(["thread.failed"]);
        expect(c.threadPushes()).toEqual(["thread.answered"]);
      }
    );

    test("an older ask was told, a new one comes and the outage goes on: the new one is told once, the older never again", async () => {
      const c = await handed(false, isRequestsOnly);
      await outage(c);
      await cutOff(c);
      expect(c.threadPushes()).toEqual(["thread.failed"]);
      c.t.fake.holdBegun();
      const { entry } = await c.hand(c.plumber.agent, SECOND_ASK, {
        to: c.plumber.assignment,
      });
      for (const [turns, due] of [
        ["never started", HOUR],
        ["never started", HOUR],
        ["begun", HOUR],
        // The default wait wakes nothing once agents work only on what he asks.
        ...(isRequestsOnly ? [] : [["begun", 25 * HOUR] as const]),
      ] as const) {
        await outageOf(c, turns, due);
        expect(c.threadPushes(entry)).toEqual(["thread.failed"]);
        expect(c.threadPushes()).toEqual(["thread.failed"]);
      }
      expect(owedWorkOf(c.agentService.db, c.plumber.assignment)).toHaveLength(
        2
      );
    });

    test("an ask that reports to other work: that work hears once a turn read it, he never does", async () => {
      const c = await handed(false, isRequestsOnly);
      const { db } = c.agentService;
      const { assignment } = c.plumber;
      const { ask, entry } = await asksAgain(c, true, {
        reports_to: c.painter.assignment,
      });
      const results = () =>
        reportingWorkOf(db, assignment, c.painter.assignment).flatMap(
          ({ record }) => (record.result ? [record] : [])
        );
      await outageOf(c, "never started");
      expect(results()).toEqual([]);
      // His own older ask is told; the one that reports stays with its agent, unread.
      expect(c.threadPushes()).toEqual(["thread.failed"]);
      await outageOf(c, "begun");
      if (!isRequestsOnly) {
        await outageOf(c, "never started", 25 * HOUR);
      }
      expect(results()).toMatchObject([{ ask, result: { isFailure: true } }]);
      expect(c.threadPushes()).toEqual(["thread.failed"]);
      expect(c.threadPushes(entry)).toEqual([]);
    });
  }
);

test("still-failing-is-news: an ask that reports to other work ends there, once, and he hears nothing of it", async () => {
  const c = await handed();
  const { db } = c.agentService;
  const { ask, assignment, entry } = c.plumber;
  seeding(db).run(
    "update cursor set value = json_set(value, '$.reportsTo', ?) where name = ?",
    [c.painter.assignment, handedRecordName(entry, ask)]
  );
  await outage(c);
  expect(c.threadPushes()).toEqual([]);
  expect(owedWorkOf(db, assignment)).toEqual([]);
  expect(takeHandedResults(db, c.painter.assignment, assignment)).toEqual([
    {
      entry,
      isFailure: true,
      text: "The agent on this kept running into errors and stopped without a result.",
    },
  ]);
});

test("asked-news-told-once: a result left to a card counts as told to who ends the work; one that names no ask never says the work stopped", async () => {
  const c = await handed(true);
  const stops = ({ agentService, plumber }: Handed) =>
    deliverHandedWork(agentService.db, plumber.assignment, {
      isFailure: true,
      openCards: "stay",
      refs: [],
      text: "A made-up stop.",
    });
  const id = await tagged(c);
  // Else a standing ask would tell him a second time (`reportNoResult`, `settleOutOfScopeTurn`).
  expect(stops(c)).toEqual({ assignments: [], cards: [id] });
  const other = await handed(true);
  await other.ask();
  expect(stops(other)).toMatchObject({ assignments: [], cards: [] });
  expect(other.threadPushes()).toEqual(["thread.failed"]);
});

test("only-what-i-ask: a card that will wait quietly says so to its agent, and which ask it could name", async () => {
  const c = await handed();
  let asked = 0;
  const said = async (more: object = {}) => {
    asked += 1;
    return await submitAgentRequest(c.agentService, c.row(), {
      ...CARD,
      deadline: ahead(48 * HOUR),
      question: `Does day ${asked} suit you?`,
      ...more,
    });
  };
  expect(await said()).not.toHaveProperty("quiet");
  setLevel("high");
  expect(await said()).not.toHaveProperty("quiet");
  setLevel("asked");
  const waits = JSON.stringify(await said());
  expect(waits).toContain('"quiet":"Waits quietly in Life');
  expect(waits).toContain(c.plumber.ask);
  expect(waits).not.toContain(c.painter.ask);
  expect(await said({ answersAsk: c.plumber.ask })).not.toHaveProperty("quiet");
  expect(await said({ push: "none" })).not.toHaveProperty("quiet");
  await c.works("report_work_result", { text: "He comes Friday." });
  expect(await said()).toHaveProperty(
    "quiet",
    "Waits quietly in Life: only what the owner asked for notifies now."
  );
});

test("only-what-i-ask: a paired app's card, which no gate reads, waits quietly; his `interrupt` still lets it push", async () => {
  const card = (question: string) =>
    submitOwnerRequest("made-up-app", {
      ...CARD,
      deadline: ahead(48 * HOUR),
      question,
    });
  const isSilent = async (question: string) =>
    readSubmittedRequestById((await card(question)).id)?.delivered?.silent ===
    true;
  expect(await isSilent("Does the first day suit you?")).toBe(false);
  setLevel("asked");
  expect(await isSilent("Does the second day suit you?")).toBe(true);
  appendOwnerInstruction({
    about: "all",
    effect: "interrupt",
    said: "Interrupt me for anything today",
    scope: "all",
    text: "Interrupt for anything",
  });
  expect(await isSilent("Does the third day suit you?")).toBe(false);
});

test("two results reported in the same millisecond with different text are both read by the reporting assignment (#4731)", async () => {
  const c = await handed();
  const { db } = c.agentService;
  const parent = c.painter.assignment;
  const worker = c.plumber.assignment;
  const at = clock().toISOString();
  const seed = seeding(db);
  const entryId = c.plumber.entry;
  const sourceCursor = handedRecordName(entryId, c.plumber.ask);
  for (const ask of ["ask_same_ms_1", "ask_same_ms_2"] as const) {
    seed.run(
      "insert into handed_work (entry_id, ask, assignment_id, kind, handed_at) values (?1, ?2, ?3, 'work', ?4)",
      [entryId, ask, worker, at]
    );
    seed.run(
      "insert into event (assignment_id, name, event_id, payload, received_at, consumed_at) values (?1, 'ask.told', ?2, '{}', ?3, ?3)",
      [worker, ask, at]
    );
    seed.run(
      "insert or replace into cursor (name, value) select ?1, json_set(value, '$.ask', ?2, '$.reportsTo', ?3) from cursor where name = ?4",
      [handedRecordName(entryId, ask), ask, parent, sourceCursor]
    );
  }
  // Clock stays stopped at `at` across both calls so both results carry the exact same millisecond.
  deliverHandedWork(db, worker, {
    asks: ["ask_same_ms_1"],
    isFailure: false,
    openCards: "ignored",
    refs: [],
    text: "First result",
  });
  deliverHandedWork(db, worker, {
    asks: ["ask_same_ms_2"],
    isFailure: false,
    openCards: "ignored",
    refs: [],
    text: "Second result",
  });
  const taken = takeHandedResults(db, parent, worker);
  expect(taken.map((r) => r.text)).toEqual(["First result", "Second result"]);
});
