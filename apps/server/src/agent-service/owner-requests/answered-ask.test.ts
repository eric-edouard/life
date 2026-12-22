import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { cardResultsOf } from "../../agent-service-reads/handed-work-reads";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import type { Preferences } from "../../core/preferences";
import { setSettings } from "../../core/settings";
import * as ownerState from "../../host/owner-requests/owner-state";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { ALREADY_TOLD } from "../../memory/owner-requests/gate-verdict";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { openAssignment, register } from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import {
  closeOpenAssignment,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import { blankThreadEntries } from "../store/thread-writes";
import {
  advance,
  ahead,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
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

/** Each agent with his ask handed to it, in a turn its own deadline woke; `isOnMatter`, the plumber's work is a matter's. */
const handed = async (isOnMatter = false) => {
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
  const tick = async () => {
    await receiveSpokenAndForwardedOwnerAsks(agentService);
    await wakeDue(agentService);
    await flush();
  };
  const work = [];
  for (const words of [PLUMBER, PAINTER]) {
    const agent = register(agentService, { brief: words, runtime: "claude" });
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
    });
    t.fake.hear(ref, { kind: "words", text: "On it." });
    t.fake.exit(ref);
    await end;
    await tick();
    const row = db
      .query<{ ask: string; assignment: string; entry: number }, [string]>(
        "select h.ask, h.assignment_id as assignment, h.entry_id as entry from handed_work h join assignment s on s.id = h.assignment_id where s.agent_id = ?"
      )
      .get(agent);
    if (!row) {
      throw new Error(`${words} was not handed over`);
    }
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
  advance(60 * MIN);
  await tick();
  const [plumber, painter] = work;
  if (!(plumber && painter)) {
    throw new Error("no work was handed over");
  }
  if (isOnMatter) {
    seedMatterEvents([
      {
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
  const rowOf = (id: string): AssignmentRow => {
    const s = assignmentOf(db, id);
    if (!s) {
      throw new Error(`no assignment ${id}`);
    }
    return s;
  };
  let asked = 0;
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
      const replies = new Set(
        threadEntriesAskedIn(db, "", "9999")
          .filter((e) => e.follows === plumber.entry)
          .map((e) => e.id)
      );
      return {
        card: d?.verdict === "deliver" && d.silent !== true ? 1 : 0,
        thread: readUnsentThreadPushes(db).filter((p) => replies.has(p.entryId))
          .length,
      };
    },
    painter,
    plumber,
    t,
    /** The plumber's agent calls `tool`. */
    works: (tool: string, args: object) =>
      callAgentToolOf(t, plumber.agent, tool, args),
  };
};

const QUIET = ["hold", false, ["only what he asks"], false];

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
        closeOpenAssignment(c.agentService.db, c.plumber.assignment, "done"),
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
      assignmentOf(c.agentService.db, c.plumber.assignment) as AssignmentRow,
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

/** How the work brings the news he asked for, up to its last card; and which of the two then notifies him. */
const ENDINGS: {
  by: "card" | "thread";
  isDirect?: true;
  name: string;
  run: (c: Handed) => Promise<string>;
}[] = [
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
    run: async (c) => {
      const id = await tagged(c);
      moment.mockResolvedValue({
        badUntil: clock().getTime() + 15 * MIN,
        line: "on a phone call",
      });
      expect((await c.gated(id)).slice(0, 2)).toEqual(["hold", false]);
      await c.works(...FINISH);
      expect(c.notified(id)).toEqual({ card: 0, thread: 0 });
      moment.mockResolvedValue({ line: "available" });
      return id;
    },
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
      closeOpenAssignment(c.agentService.db, c.plumber.assignment, "done");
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
  "asked-news-told-once: at $level, $name: the $by notifies him, never both",
  async ({ by, isDirect, level, run }) => {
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
    expect(cardResultsOf(c.agentService.db)).toEqual([]);
  }
);

test("only-what-i-ask: a card that will wait quietly says so to its agent, and which ask it could name", async () => {
  const c = await handed();
  let asked = 0;
  const said = async (more: object = {}) => {
    asked += 1;
    return await submitAgentRequest(
      c.agentService,
      assignmentOf(c.agentService.db, c.plumber.assignment) as AssignmentRow,
      {
        ...CARD,
        deadline: ahead(48 * HOUR),
        question: `Does day ${asked} suit you?`,
        ...more,
      }
    );
  };
  expect(await said()).not.toHaveProperty("quiet");
  setLevel("high");
  expect(await said()).not.toHaveProperty("quiet");
  setLevel("asked");
  const { quiet } = (await said()) as { quiet?: string };
  expect(quiet).toContain("Waits quietly in Life");
  expect(quiet).toContain(c.plumber.ask);
  expect(quiet).not.toContain(c.painter.ask);
  expect(await said({ answersAsk: c.plumber.ask })).not.toHaveProperty("quiet");
  expect(await said({ push: "none" })).not.toHaveProperty("quiet");
  await c.works("report_work_result", { text: "He comes Friday." });
  expect(((await said()) as { quiet?: string }).quiet).toBe(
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
