import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import type { Preferences } from "../../core/preferences";
import { setSettings } from "../../core/settings";
import * as ownerState from "../../host/owner-requests/owner-state";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { LEDGER } from "../../memory/store/memory-paths";
import { register } from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import {
  closeOpenAssignment,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { blankThreadEntries } from "../store/thread-writes";
import {
  advance,
  ahead,
  callAgentToolOf,
  flush,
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
  moment.mockResolvedValue({ line: "available" });
});

function setLevel(minInterruptImpact?: Preferences["minInterruptImpact"]) {
  setSettings({
    preferences: minInterruptImpact === undefined ? {} : { minInterruptImpact },
  });
}

/** Each agent with his ask handed to it, in a turn its own deadline woke. */
const handed = async () => {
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
    painter,
    plumber,
    t,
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
  // Asked while it stood, gone before the gate looked: the claim is checked again.
  const waiting = await c.ask(c.plumber.ask);
  await callAgentToolOf(c.t, c.plumber.agent, "report_work_result", {
    text: "The plumber can come on Friday.",
  });
  expect(await c.gated(waiting)).toEqual(QUIET);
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
