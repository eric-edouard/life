import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  selectQueuedEvents,
} from "../../agent-service-reads/agent-service-read";
import {
  hasUnreadResult,
  owedWorkOf,
  readAwaitedResults,
  undeliveredWork,
} from "../../agent-service-reads/handed-work-reads";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import {
  handedActivityOf,
  handedWorkOfEntry,
  isHandedWorkRunning,
  threadEntriesAskedIn,
} from "../../agent-service-reads/thread-reads";
import { MIN } from "../../core/clock";
import { requestedWorkSince, setSettings } from "../../core/settings";
import { WORK_REPORTED } from "../../events/events";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { LEDGER } from "../../memory/store/memory-paths";
import { MainSessionAsk } from "../../wire/main-session-wire";
import {
  closeAssignment,
  endTurnsCutByRestart,
} from "../agent-turns/recover-agent-turns";
import { openAssignment, register } from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  closeOpenAssignment,
  openAgentServiceStore,
  recordToldWork,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { moveHandedWork } from "../store/handed-results";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import { blankThreadEntries } from "../store/thread-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  ahead,
  asgOf,
  callAgentToolOf,
  flush,
  ownerRequestFields,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { askLife } from "./main-session";
import { carriedOf } from "./main-session-fresh";
import { stopHandedWork } from "./main-session-handed-work";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

// Two made-up supplier offers: Alder's agent answers for the whole comparison, Birch's reports to it. Every case runs
// with requests-only mode on, then off.

afterEach(() => setSettings({ agentService: null }));

const COMPARE = "Compare the Alder and Birch offers by Monday";
const CORRECTED = "Make that Friday, not Monday";

interface Case {
  alder: string;
  birch: string;
  main: string;
  t: TestAgentService;
}

const opened = (isRequestsOnly: boolean): Case => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const t = setup();
  t.agentService.runtimes.claude = t.fake.runtime;
  // The made-up ledger is the file's: this store starts after what the cases before it asked.
  saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
    line: existsSync(LEDGER)
      ? readFileSync(LEDGER, "utf8").split("\n").length - 1
      : 0,
    waiting: [],
  });
  const worker = (brief: string): string =>
    register(t.agentService, { brief, runtime: "claude" });
  // Registered before the boundary: their own standing work stays dormant under requests-only.
  const [alder, birch] = [worker("Alder"), worker("Birch")];
  advance(MIN);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      ...(isRequestsOnly ? { requestedWorkSince: ahead(0) } : {}),
    },
  });
  advance(MIN);
  expect(requestedWorkSince() !== undefined).toBe(isRequestsOnly);
  return { alder, birch, main: "", t };
};

/** What a tool call answered, as text. */
const said = async (
  t: TestAgentService,
  agent: string,
  name: string,
  args: unknown
): Promise<string> => await callAgentToolOf(t, agent, name, args);

const stored = (t: TestAgentService): ReturnType<typeof threadEntriesAskedIn> =>
  threadEntriesAskedIn(t.agentService.db, "", "9999");

const repliesOf = (t: TestAgentService): (string | null)[] =>
  stored(t)
    .filter((e) => e.follows !== null)
    .map((e) => e.answer);

/** Starts what is due and lets it run. */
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

/** His ask, the main session's handoffs `hand` on its turn, and its reply: it is gone before any result. */
const asked = async (
  c: Case,
  words: string,
  hand: (main: string) => Promise<void>,
  answer = "Both are being checked."
): Promise<void> => {
  const { t } = c;
  const end = askLife(t.agentService, { key: words, words }, () => undefined);
  await flush();
  const main =
    t.agentService.db
      .query<{ id: string }, []>("select id from agent where role = 'main'")
      .get()?.id ?? "";
  c.main = main;
  const ref = t.fake.said.at(-1)?.ref ?? "";
  await hand(main);
  t.fake.hear(ref, { kind: "words", text: answer });
  t.fake.exit(ref);
  await end;
};

const compared = async (c: Case): Promise<void> => {
  const { alder, birch, t } = c;
  await asked(c, COMPARE, async (main) => {
    const first = await said(t, main, "forward_owner_ask_to_agent", {
      agent: alder,
      kind: "research",
      said: COMPARE,
    });
    expect(first).toContain("arrives in this conversation by itself");
    expect(first).toContain("queued for pickup");
    const alderAsg = workOf(t, alder);
    const second = await said(t, main, "forward_owner_ask_to_agent", {
      agent: birch,
      kind: "research",
      reports_to: alderAsg,
      said: COMPARE,
    });
    expect(second).toContain(`goes to ${alderAsg}`);
  });
};

/** The assignment agent `agent` holds his ask on: the one work was handed to, else its own. */
const workOf = (t: TestAgentService, agent: string): string =>
  t.agentService.db
    .query<{ id: string }, [string]>(
      "select h.assignment_id as id from handed_work h join assignment s on s.id = h.assignment_id where s.agent_id = ? order by h.rowid desc limit 1"
    )
    .get(agent)?.id ?? asgOf(t.agentService, agent);

const rowOf = (t: TestAgentService, agent: string): AssignmentRow => {
  const s = assignmentOf(t.agentService.db, workOf(t, agent));
  if (!s) {
    throw new Error(`${agent} holds no handed work`);
  }
  return s;
};

const waitFor = (
  t: TestAgentService,
  agent: string,
  results: string[]
): Promise<string> =>
  said(t, agent, "set_assignment_wake_conditions", {
    events: [],
    reason: "the other offer",
    results,
    until: ahead(600 * MIN),
  });

describe.each([true, false])("requests-only %p", (isRequestsOnly) => {
  test("with the main session gone, the dependency's result wakes the responsible assignment once and one comparison lands in his conversation, with the corrected deadline", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const birchAsg = workOf(t, birch);
    expect(await waitFor(t, alder, [birchAsg])).not.toContain("error");
    // A fresh main session is told what is still owed to him.
    const carried = (): string => carriedOf(t.agentService.db, 99);
    expect(carried()).toContain(`"assignment":"${workOf(t, alder)}"`);
    // No earlier exchanges fit this window. Outstanding results still matter.
    expect(carriedOf(t.agentService.db, 1)).toContain(
      `"assignment":"${workOf(t, alder)}"`
    );
    await endTurn(t, alder);
    const before = t.turns(alder).length;
    await tick(t);
    expect(t.turns(alder)).toHaveLength(before);

    expect(
      await said(t, birch, "report_work_result", {
        text: "Birch: 90, Friday.",
      })
    ).toContain("which answers for the whole");
    await said(t, birch, "finish_assignment", { outcome: "Birch checked." });
    await endTurn(t, birch);
    // Nothing of the part reaches his thread, and no turn of the main session starts on it.
    expect(repliesOf(t)).toEqual([]);
    const runsOfMain = t.turns(c.main).length;
    await tick(t);
    expect(t.turns(c.main)).toHaveLength(runsOfMain);
    expect(t.turns(alder)).toHaveLength(before + 1);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).toContain("Birch: 90, Friday.");

    advance(MIN);
    // His correction comes while it works: no result goes out before it is read.
    await asked(c, CORRECTED, async (main) => {
      expect(
        await said(t, main, "forward_owner_ask_to_agent", {
          agent: alder,
          said: CORRECTED,
          to: workOf(t, alder),
        })
      ).toContain("gets these words while it runs");
    });
    expect(
      await said(t, alder, "report_work_result", { text: "By Monday: Birch." })
    ).toContain("Not done");
    expect(repliesOf(t)).toEqual([]);
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    await tick(t);
    expect(
      await said(t, alder, "report_work_result", {
        text: "By Friday, Birch is cheaper.",
      })
    ).toContain("in the conversation");
    // Once: a second report, and the finish after it, add nothing.
    expect(
      await said(t, alder, "report_work_result", { text: "Again." })
    ).toContain("Not done");
    await said(t, alder, "finish_assignment", { outcome: "Compared." });
    expect(repliesOf(t)).toEqual(["By Friday, Birch is cheaper."]);
    expect(carried()).toContain(
      '"postedByAgent":"By Friday, Birch is cheaper."'
    );
    expect(carried()).toContain('"handed":[]');
    const [first] = stored(t);
    const reply = stored(t).find((e) => e.follows !== null);
    expect(reply?.follows).toBe(first?.id ?? 0);
    expect(
      readUnsentThreadPushes(t.agentService.db).map((p) => p.entryId)
    ).toContain(reply?.id ?? 0);
  });

  test("a result in before the wait wakes nothing until the wait names it, then at once", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const birchAsg = workOf(t, birch);
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    const s = rowOf(t, alder);
    const isWoken = (): boolean =>
      requestedWakeOf(t.agentService.db, s).events.some(
        (e) => e.name === WORK_REPORTED
      );
    expect(
      selectQueuedEvents(t.agentService.db, s.id).map((e) => e.name)
    ).toContain(WORK_REPORTED);
    expect(isWoken()).toBe(false);
    expect(await waitFor(t, alder, [birchAsg])).toContain("arrived");
    expect(isWoken()).toBe(true);
    await said(t, alder, "read_work_result", { from: birchAsg });
    expect(isWoken()).toBe(false);
  });

  test("a wait without results, or one naming work that reports to no one here, is woken by none", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    expect(await waitFor(t, alder, ["asg_unknown"])).toContain(
      "has no work that reports to you"
    );
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    const before = t.turns(alder).length;
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    await tick(t);
    expect(t.turns(alder)).toHaveLength(before);
  });

  test("finishing without a report gives the outcome as the result; a second turn's wait never loses the debt", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    await asked(c, COMPARE, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: COMPARE,
      });
    });
    await tick(t);
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    advance(601 * MIN);
    await tick(t);
    expect(owedWorkOf(t.agentService.db, workOf(t, alder))).toHaveLength(1);
    await said(t, alder, "finish_assignment", { outcome: "Alder is cheaper." });
    expect(repliesOf(t)).toEqual(["Alder is cheaper."]);
  });

  // Regression case: closed-matter-notifies-failure (25 Dec 2026): two matters closed, and each told him Life failed.
  test("a closed matter's work says so in his conversation and notifies nothing", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    await asked(c, COMPARE, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: COMPARE,
      });
    });
    await tick(t);
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    await closeAssignment(
      t.agentService,
      workOf(t, alder),
      "its matter is over"
    );
    expect(repliesOf(t)).toEqual([
      "This was closed, so Life stopped working on it.",
    ]);
    const reply = stored(t).find((e) => e.follows !== null);
    expect(
      readUnsentThreadPushes(t.agentService.db).map((p) => p.entryId)
    ).not.toContain(reply?.id ?? 0);
  });

  test("work handed to a busy agent is said to wait, and starts when its other turn ends", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    let other = "";
    await asked(c, COMPARE, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: COMPARE,
      });
    });
    await tick(t);
    const first = workOf(t, alder);
    other = openAssignment(t.agentService, alder, {
      openedBy: "owner",
      said: "Check the Cedar invoice",
    });
    let receipt = "";
    await asked(c, "Check the Cedar invoice", async (main) => {
      receipt = await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: "Check the Cedar invoice",
        to: other,
      });
    });
    expect(receipt).toContain("waits: its agent is busy with other work");
    expect(receipt).toContain("arrives in this conversation by itself");
    const cedarTurns = (): number =>
      t.agentService.db
        .query<{ n: number }, [string]>(
          "select count(*) as n from turn where assignment_id = ?"
        )
        .get(other)?.n ?? 0;
    expect(cedarTurns()).toBe(0);
    await said(t, alder, "finish_assignment", { outcome: "Alder is cheaper." });
    await endTurn(t, alder);
    expect(assignmentOf(t.agentService.db, first)?.closed_at).not.toBeNull();
    advance(MIN);
    await tick(t);
    expect(cedarTurns()).toBe(1);
  });

  test("a decision only he can make is asked on a card; the result stays owed until his answer lets the work finish", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    await asked(c, COMPARE, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: COMPARE,
      });
    });
    await tick(t);
    // The answers are read from here on, as the tick does.
    await pollAnswers(t.agentService);
    const card = await submitAgentRequest(t.agentService, rowOf(t, alder), {
      ...ownerRequestFields("setup"),
      context: "Alder charges for the setup, Birch does not.",
      deadline: ahead(24 * 60 * MIN),
      options: [
        { id: "setup", label: "Count the setup" },
        { id: "monthly", label: "Monthly only" },
      ],
      question: "Should the setup fee count?",
      title: "the two offers",
    });
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    expect(repliesOf(t)).toEqual([]);
    expect(owedWorkOf(t.agentService.db, workOf(t, alder))).toHaveLength(1);
    const runs = t.turns(alder).length;
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs);
    advance(MIN);
    await answerSubmittedRequest(card.id, ["setup"]);
    advance(MIN);
    await pollAnswers(t.agentService);
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs + 1);
    await said(t, alder, "report_work_result", {
      text: "With the setup counted, Birch is cheaper.",
    });
    expect(repliesOf(t)).toEqual(["With the setup counted, Birch is cheaper."]);
  });

  test("a restart between the report and the wake keeps the result and the push still owed", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    await waitFor(t, alder, [workOf(t, birch)]);
    await endTurn(t, alder);
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    const db = openAgentServiceStore(t.path);
    endTurnsCutByRestart({ ...t.agentService, db });
    const s = rowOf(t, alder);
    expect(requestedWakeOf(db, s).events.map((e) => e.name)).toEqual([
      WORK_REPORTED,
    ]);
    db.close();
  });

  test("his deletion of the ask takes what is owed on it: no result is told or read", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const birchAsg = workOf(t, birch);
    await waitFor(t, alder, [birchAsg]);
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    const [first] = stored(t);
    blankThreadEntries(t.agentService.db, [first?.id ?? 0], [], ahead(0));
    const s = rowOf(t, alder);
    expect(
      requestedWakeOf(t.agentService.db, s).events.map((e) => e.name)
    ).not.toContain(WORK_REPORTED);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).not.toContain("Birch: 90.");
    expect(
      await said(t, alder, "report_work_result", { text: "Birch." })
    ).toContain("Not done");
    expect(repliesOf(t)).toEqual([]);
  });

  /** His words `words` handed to `agent`'s open work, which reads them in its running turn. */
  const toldMore = async (
    c: Case,
    agent: string,
    words: string,
    reportsTo?: string
  ): Promise<string> => {
    let receipt = "";
    advance(MIN);
    await asked(c, words, async (main) => {
      receipt = await said(c.t, main, "forward_owner_ask_to_agent", {
        agent,
        said: words,
        to: workOf(c.t, agent),
        ...(reportsTo !== undefined && { reports_to: reportsTo }),
      });
    });
    await waitFor(c.t, agent, []);
    await endTurn(c.t, agent);
    await tick(c.t);
    return receipt;
  };

  test("a correction to the part that names the whole gives one result, read there once and told to him by no one", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const [alderAsg, birchAsg] = [workOf(t, alder), workOf(t, birch)];
    await waitFor(t, alder, [birchAsg]);
    await endTurn(t, alder);
    expect(await toldMore(c, birch, CORRECTED, alderAsg)).toContain(
      `goes to ${alderAsg}`
    );
    const runs = t.turns(alder).length;
    await said(t, birch, "report_work_result", { text: "Birch: 90, Friday." });
    expect(owedWorkOf(t.agentService.db, birchAsg)).toEqual([]);
    expect(repliesOf(t)).toEqual([]);
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs + 1);
    const read = await said(t, alder, "read_work_result", { from: birchAsg });
    expect(read.split("Birch: 90, Friday.")).toHaveLength(2);
    expect(await waitFor(t, alder, [birchAsg])).not.toContain("arrived");
    await endTurn(t, alder);
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs + 1);
  });

  test("his deletion of the correction leaves the part's result to the ask before it", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const birchAsg = workOf(t, birch);
    await waitFor(t, alder, [birchAsg]);
    await endTurn(t, alder);
    await toldMore(c, birch, CORRECTED, workOf(t, alder));
    const correction = stored(t).find((e) => e.words === CORRECTED);
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    blankThreadEntries(t.agentService.db, [correction?.id ?? 0], [], ahead(0));
    const runs = t.turns(alder).length;
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs + 1);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).toContain("Birch: 90.");
  });

  test("his own question to a part is answered in his conversation, and the whole still gets its result", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const [alderAsg, birchAsg] = [workOf(t, alder), workOf(t, birch)];
    await waitFor(t, alder, [birchAsg]);
    await endTurn(t, alder);
    expect(await toldMore(c, birch, "Does Birch ship on Sundays?")).toContain(
      "arrives in this conversation by itself"
    );
    const runs = t.turns(alder).length;
    const receipt = await said(t, birch, "report_work_result", {
      text: "Birch: 90, and it ships on Sundays.",
    });
    expect(receipt).toContain(`to ${alderAsg}`);
    expect(receipt).toContain("in the conversation");
    expect(repliesOf(t)).toEqual(["Birch: 90, and it ships on Sundays."]);
    const question = stored(t).find(
      (e) => e.words?.includes("Sundays") === true
    );
    expect(stored(t).find((e) => e.follows !== null)?.follows).toBe(
      question?.id ?? 0
    );
    await tick(t);
    expect(t.turns(alder)).toHaveLength(runs + 1);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).toContain("Birch: 90");
    expect(
      await said(t, birch, "report_work_result", { text: "Again." })
    ).toContain("Not done");
  });

  test("work he asked for directly, then made a part of a whole, is told to both", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    const Alone = "What does Birch charge?";
    await asked(c, Alone, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: birch,
        said: Alone,
      });
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: Alone,
      });
    });
    await tick(t);
    const birchAsg = workOf(t, birch);
    await toldMore(c, birch, COMPARE, workOf(t, alder));
    await said(t, birch, "finish_assignment", { outcome: "Birch: 90." });
    expect(repliesOf(t)).toEqual(["Birch: 90."]);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).toContain("Birch: 90.");
  });

  test("two results unread are both read, then none wakes it again", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const [alderAsg, birchAsg] = [workOf(t, alder), workOf(t, birch)];
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    await toldMore(c, birch, CORRECTED, alderAsg);
    await said(t, birch, "report_work_result", { text: "Friday: 95." });
    const read = await said(t, alder, "read_work_result", { from: birchAsg });
    expect(read).toContain("Birch: 90.");
    expect(read).toContain("Friday: 95.");
    expect(await waitFor(t, alder, [birchAsg])).not.toContain("arrived");
  });

  test("the same words handed again leave a result not read yet to be read", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const [alderAsg, birchAsg] = [workOf(t, alder), workOf(t, birch)];
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    advance(MIN);
    const first = t.agentService.db
      .query<{ event_id: string }, [string]>(
        "select event_id from event where name = 'ask.told' and assignment_id = ?"
      )
      .get(birchAsg);
    const ask = readLedgerAskById(first?.event_id ?? "");
    if (ask === undefined) {
      throw new Error("no told ask");
    }
    recordToldWork(t.agentService.db, { ...ask, at: ahead(0), id: "again" });
    expect(hasUnreadResult(t.agentService.db, birchAsg, alderAsg)).toBe(true);
    // ... and the new ask is owed its own.
    expect(
      undeliveredWork(t.agentService.db).map((w) => w.assignment)
    ).toContain(birchAsg);
    expect(
      await said(t, alder, "read_work_result", { from: birchAsg })
    ).toContain("Birch: 90.");
  });

  /** The told asks, oldest first, as the ledger holds them. */
  const toldAsks = (t: TestAgentService) =>
    t.agentService.db
      .query<{ event_id: string }, []>(
        "select event_id from event where name = 'ask.told' order by rowid"
      )
      .all()
      .flatMap((e) => readLedgerAskById(e.event_id) ?? []);

  /** What the main session's history and the phone say of the first entry's handed work. */
  const statesOf = (t: TestAgentService): string[] => {
    const { db } = t.agentService;
    const entry = stored(t)[0]?.id ?? 0;
    return handedWorkOfEntry(db, entry).map((h) =>
      handedActivityOf(db, entry, h)
    );
  };

  // Regression case: handed-work-second-ask-lost (#4620, 22 Dec 2026).
  test("two parts of one ask handed to one agent each get their own result, the second handed while it works on the first", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    const [first, second] = ["Compare the Alder", "Birch offers by Monday"];
    const handing = (part: string, to?: string) => async (main: string) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: part,
        to,
      });
    };
    await asked(c, COMPARE, async (main) => {
      await handing(first)(main);
      await tick(t);
      advance(MIN);
      await handing(second, workOf(t, alder))(main);
    });
    const { db } = t.agentService;
    // Both owed, the turn that runs is still what he sees. No result goes out before the second is read.
    expect(undeliveredWork(db)).toHaveLength(2);
    expect(statesOf(t)).toEqual(["running"]);
    const report = (args: { asks?: string[]; text: string }) =>
      said(t, alder, "report_work_result", args);
    expect(await report({ text: "Alder: 100." })).toContain("Not done");
    await tick(t);
    await waitFor(t, alder, []);
    await endTurn(t, alder);
    advance(MIN);
    await tick(t);
    // Its next turn has read both: one result for each, in its own time.
    const [one = "", two = ""] = toldAsks(t).map((a) => a.id);
    const partial = await report({ asks: [one], text: "Alder: 100." });
    expect(partial).toContain("in the conversation");
    expect(partial).toContain(two);
    expect(statesOf(t)).toEqual(["running"]);
    // One already told, or never his to answer, is refused and names what still waits.
    for (const ask of [one, "ask_unknown"]) {
      const refused = await report({ asks: [ask], text: "Again." });
      expect(refused).toContain(`Still waiting: ${two}.`);
    }
    const last = await report({ asks: [two], text: "Birch: 90." });
    expect(last).toContain("in the conversation");
    expect(last).not.toContain("stillOwed");
    expect(repliesOf(t)).toEqual(["Alder: 100.", "Birch: 90."]);
    expect(statesOf(t)).toEqual(["reported"]);
    // Seen again after a restart, what was delivered stays delivered.
    const asks = toldAsks(t);
    expect(asks).toHaveLength(2);
    for (const a of asks) {
      recordToldWork(db, a);
    }
    expect(undeliveredWork(db)).toEqual([]);
  });

  test("an ask its agent never read moves to a worker that already delivered another of the same entry, and is owed there; its waiter follows", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    const { db } = t.agentService;
    const [alderAsg, birchAsg] = [workOf(t, alder), workOf(t, birch)];
    await waitFor(t, alder, [birchAsg]);
    await said(t, birch, "report_work_result", { text: "Birch: 90." });
    const ask = toldAsks(t).find((a) => a.after.to === birchAsg);
    if (ask === undefined) {
      throw new Error("no told ask");
    }
    // Another part of the entry, told to a worker that closed unread, then twice moved.
    recordToldWork(db, {
      ...ask,
      after: { ...ask.after, to: "asg_gone" },
      id: "ask_moved",
    });
    moveHandedWork(db, "ask_moved", "asg_gone_too");
    moveHandedWork(db, "ask_moved", birchAsg);
    expect(
      undeliveredWork(db).filter((w) => w.assignment === birchAsg)
    ).toHaveLength(1);
    // The unread result is still there to read, and still waited for.
    expect(hasUnreadResult(db, birchAsg, alderAsg)).toBe(true);
    moveHandedWork(db, "ask_moved", "asg_next");
    expect(readAwaitedResults(db, alderAsg)?.results).toEqual([
      birchAsg,
      "asg_next",
    ]);
    // His deletion of the entry takes both records, and a replay owes nothing again.
    const entry = stored(t)[0]?.id ?? 0;
    blankThreadEntries(db, [entry], [], ahead(0));
    recordToldWork(db, { ...ask, id: "ask_late" });
    expect(
      db.query("select 1 from cursor where name glob 'work:*'").all()
    ).toEqual([]);
    expect(undeliveredWork(db)).toEqual([]);
  });

  test("the responsible assignment gone, the part's result reaches his conversation instead of no one", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    await compared(c);
    await tick(t);
    closeOpenAssignment(t.agentService.db, workOf(t, alder), {
      outcome: "over",
    });
    expect(
      await said(t, birch, "report_work_result", { text: "Birch: 90." })
    ).toContain("in the conversation");
    expect(repliesOf(t)).toEqual(["Birch: 90."]);
  });

  test("work whose agent never read it is owed by the worker that takes it over", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    await asked(c, COMPARE, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        said: COMPARE,
      });
    });
    const old = workOf(t, alder);
    closeOpenAssignment(t.agentService.db, old, { outcome: "over" });
    await receiveSpokenAndForwardedOwnerAsks(t.agentService);
    const rows = t.agentService.db
      .query<{ id: string }, []>("select assignment_id as id from handed_work")
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe(old);
    expect(repliesOf(t)).toEqual([]);
  });

  test("a timed follow-up survives reopening and one worker report yields one thread update", async () => {
    const c = opened(isRequestsOnly);
    const { t, alder } = c;
    const words = "Remind me here in ten minutes to water the plants";
    const until = ahead(10 * MIN);
    await asked(
      c,
      words,
      async (main) => {
        const result = await said(t, main, "forward_owner_ask_to_agent", {
          agent: alder,
          kind: "other",
          said: words,
        });
        expect(result).toContain("arrives in this conversation");
      },
      "Assigned."
    );
    await tick(t);
    const wait = await said(t, alder, "set_assignment_wake_conditions", {
      events: [],
      until,
      reason: "water the plants",
    });
    expect(wait).toContain(until);
    await endTurn(t, alder);
    const db = openAgentServiceStore(t.path);
    try {
      endTurnsCutByRestart({ ...t.agentService, db });
      expect(assignmentOf(db, workOf(t, alder))?.wait_until).toBe(until);
    } finally {
      db.close();
    }
    const before = t.turns(alder).length;
    advance(9 * MIN);
    await tick(t);
    expect(t.turns(alder)).toHaveLength(before);
    expect(repliesOf(t)).toEqual([]);
    advance(MIN);
    await tick(t);
    expect(t.turns(alder)).toHaveLength(before + 1);
    const report = () =>
      said(t, alder, "report_work_result", {
        text: "Time to water the plants.",
      });
    expect(await report()).toContain("in the conversation");
    expect(await report()).toContain("Not done");
    expect(repliesOf(t)).toEqual(["Time to water the plants."]);
    const reply = stored(t).find((e) => e.follows !== null);
    expect(
      readUnsentThreadPushes(t.agentService.db).filter(
        (p) => p.entryId === reply?.id
      )
    ).toHaveLength(1);
  });

  test("stopHandedWork stops an under-way handed booking by entry and kind, exposes the stopped outcome in the thread read, and is idempotent", async () => {
    expect(
      MainSessionAsk.safeParse({
        handed: { entry: 1, kind: "booking" },
        stop: true,
      }).success
    ).toBe(true);
    expect(
      MainSessionAsk.safeParse({
        handed: { entry: 1, kind: "booking" },
      }).success
    ).toBe(false);
    expect(
      MainSessionAsk.safeParse({
        handed: { entry: 1, kind: "booking" },
        stop: true,
        wakeStart: "2026-12-25T10:00:00.000Z",
      }).success
    ).toBe(false);

    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    const words = "Book a physio near home";
    await asked(
      c,
      words,
      async (main) => {
        await said(t, main, "forward_owner_ask_to_agent", {
          agent: alder,
          kind: "booking",
          said: words,
        });
      },
      "On it."
    );
    await tick(t);
    const { db } = t.agentService;
    const entry = stored(t)[0]?.id ?? 0;
    const assignmentId = workOf(t, alder);
    expect(statesOf(t)).toEqual(["running"]);
    expect(isHandedWorkRunning(db, entry, "2020-01-01T00:00:00.000Z")).toBe(
      true
    );

    // Mismatched kind or missing entry is refused.
    expect(await stopHandedWork(t.agentService, entry, "research")).toEqual({
      why: "Nothing matching is under way.",
    });
    expect(await stopHandedWork(t.agentService, 999_999, "booking")).toEqual({
      why: "Nothing matching is under way.",
    });

    // Stopping the running booking closes the assignment, stops the run, and clears owed work.
    const stopped = await stopHandedWork(t.agentService, entry, "booking");
    expect(stopped).toEqual({ outcome: "Stopped, nothing booked" });
    expect(assignmentOf(db, assignmentId)?.closed_at).not.toBeNull();
    expect(assignmentOf(db, assignmentId)?.outcome).toBe("stopped by owner");
    expect(t.fake.stopped.length).toBeGreaterThanOrEqual(1);
    expect(undeliveredWork(db)).toEqual([]);
    expect(isHandedWorkRunning(db, entry, "2020-01-01T00:00:00.000Z")).toBe(
      false
    );
    expect(statesOf(t)).toEqual(["stopped"]);

    // Repeating the stop is idempotent.
    expect(await stopHandedWork(t.agentService, entry, "booking")).toEqual({
      outcome: "Stopped, nothing booked",
    });
  });

  test("stopHandedWork refuses already-reported handed work", async () => {
    const c = opened(isRequestsOnly);
    const { alder, t } = c;
    const words = "Look up the train times";
    await asked(c, words, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        kind: "lookup",
        said: words,
      });
    });
    await tick(t);
    await said(t, alder, "report_work_result", {
      text: "Next train at 14:10.",
    });
    await said(t, alder, "finish_assignment", { outcome: "done" });
    await endTurn(t, alder);
    const entry = stored(t)[0]?.id ?? 0;
    expect(await stopHandedWork(t.agentService, entry, "lookup")).toEqual({
      why: "That work has already finished.",
    });
  });

  test("report_work_result refuses work the owner did not hand on, accepts owner-handed work, and never wakes main", async () => {
    const c = opened(isRequestsOnly);
    const { alder, birch, t } = c;
    // Unhanded work: opened directly as a matter assignment, never handed via ask.told.
    openAssignment(t.agentService, birch, {
      matter: "matter_unhanded",
      openedBy: "agent_service",
    });
    const refused = await said(t, birch, "report_work_result", {
      text: "Draft ready for main session.",
    });
    expect(refused).toContain("Not done:");
    expect(refused).toContain("not handed on by the owner");
    const refusedUpdate = await said(t, birch, "report_work_result", {
      text: "Follow-up update.",
      update: true,
    });
    expect(refusedUpdate).toContain("Not done:");
    expect(repliesOf(t)).toEqual([]);
    expect(readUnsentThreadPushes(t.agentService.db)).toEqual([]);

    // Owner-handed work: accepted, delivers late reply, and starts no main-session turn.
    const words = "Check when the shop opens";
    await asked(c, words, async (main) => {
      await said(t, main, "forward_owner_ask_to_agent", {
        agent: alder,
        kind: "lookup",
        said: words,
      });
    });
    await tick(t);
    const mainTurnsBefore = t.fake.said.filter((s) =>
      s.ref.startsWith("main")
    ).length;
    const ok = await said(t, alder, "report_work_result", {
      text: "Opens at 10:00.",
    });
    expect(ok).toContain("in the conversation");
    expect(repliesOf(t)).toContain("Opens at 10:00.");
    expect(t.fake.said.filter((s) => s.ref.startsWith("main")).length).toBe(
      mainTurnsBefore
    );
  });
});
