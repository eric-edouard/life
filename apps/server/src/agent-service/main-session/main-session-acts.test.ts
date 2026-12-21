import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  agentInRole,
  agentOf,
  ownAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import { clock } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import {
  AGENT_SERVICE_PROMPT_SUGGESTION,
  AGENT_SERVICE_STORE,
} from "../../core/paths";
import { setSettings } from "../../core/settings";
import { readLedger } from "../../memory/ledger/read-ledger";
import * as matters from "../../memory/matters/matters";
import {
  RECIPIENT_RULE,
  readAskPage,
} from "../../memory/owner-requests/owner-request-pages";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { LEDGER } from "../../memory/store/memory-paths";
import { readToldLife } from "../../memory/units/told-life";
import type { MainSessionAnswer } from "../../wire/main-session-wire";
import { readMainBrief, rulesOf } from "../assignments/agent-packet";
import { openAssignment, register } from "../assignments/assignment-writes";
import { readForwardedOwnerAsk } from "../assignments/forwarded-ask";
import { applyAgentChanges } from "../moves/agent-changes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  flush,
  reply,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
});
afterAll(() => setSettings({ agentService: null }));

const main = () => agentInRole(t.agentService.db, "main");
const callRegisteredAgentTool = (id: string, name: string, args: unknown) =>
  callAgentToolOf(t, id, name, args);
const simulateAgentToolServer =
  (name: string, args: Record<string, unknown>) => async (r: string) => {
    await callRegisteredAgentTool(main()?.id ?? "", name, args);
    t.fake.hear(r, { kind: "words", text: "**On it**." });
  };
const asked = (words: string, play: (ref: string) => unknown, key?: string) =>
  askedOf(t, words, play, key);
const card = (question: string) => ({
  context: "A made-up reason to ask.",
  deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  question,
  title: "a test",
});

test("on his words the main session acts through its agent tool server: each act's `said` must be his words of this ask; it tells an agent, stops one, asks a card as his; never on itself; no other agent has its acts", async () => {
  // The connector's waits read the agent service's own store (`readAgentServiceStore`): this test's agent service is it.
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(LEDGER, { force: true });
  t.agentService.db = openAgentServiceStore();
  const other = register(t.agentService, {
    brief: "Test brief",
    folder: t.dir,
    runtime: "pi",
  });
  const own =
    ownAssignmentOf(t.agentService.db, other) ??
    openAssignment(t.agentService, other, { openedBy: "owner" });
  const words =
    "Tell the test agent to book the dentist, then stop it. Ask me about Friday. The names keep coming out wrong.";
  const results: Record<string, string> = {};
  // Another asker's card, which his word may close (case parity-close-expired-cards).
  const { id: stale } = await submitOwnerRequest("planner", card("Stale?"));
  // The agent service's tick, as often as the event loop turns, until the ask is answered.
  const asking = new AbortController();
  const ticking = (async (): Promise<void> => {
    while (!asking.signal.aborted) {
      await applyAgentChanges(t.agentService);
      await flush();
    }
  })();
  let answered: MainSessionAnswer | undefined;
  try {
    ({ answer: answered } = await asked(words, async (r) => {
      const id = main()?.id ?? "";
      // All in one millisecond (the clock stands still): each act's ask is its own.
      const act = async (name: string, args: unknown) => {
        results[name] = await callRegisteredAgentTool(id, name, args);
      };
      results.notHis = await callRegisteredAgentTool(
        id,
        "forward_owner_ask_to_agent",
        {
          agent: other,
          said: "Buy a boat for Ana",
        }
      );
      await act("forward_owner_ask_to_agent", {
        agent: other,
        said: "book the dentist",
      });
      results.self = await callRegisteredAgentTool(
        id,
        "change_registered_agent",
        {
          action: "stop",
          agent: id,
          said: "then stop it",
        }
      );
      await act("change_registered_agent", {
        action: "stop",
        agent: other,
        said: "then stop it",
      });
      results.noSaid = await callRegisteredAgentTool(
        id,
        "submit_request_for_owner",
        card("Friday?")
      );
      await act("submit_request_for_owner", {
        ...card("Friday?"),
        said: "Ask me about Friday",
      });
      results.withdraw = await callRegisteredAgentTool(
        id,
        "submit_request_for_owner",
        {
          said: "Ask me about Friday",
          why: "He asked to close it",
          withdraw: stale,
        }
      );
      t.fake.hear(r, { kind: "words", text: "**Done**." });
    }));
  } finally {
    asking.abort();
    await ticking;
  }
  expect(results.notHis).toContain("Not done");
  expect(results.self).toContain("never changes itself");
  expect(results.noSaid).not.toContain("Not done");
  expect(results.withdraw).not.toContain("Not done");
  expect(agentQuestionsNow().find((d) => d.id === stale)?.state).toBe(
    "withdrawn"
  );
  expect(results.change_registered_agent).toContain('\\"state\\":\\"done\\"');
  expect(agentOf(t.agentService.db, other)?.status).toBe("stopped");
  // His words reach the agent through the spoken-ask intake, as he said them, on its own assignment, never by meaning.
  const told = readLedger().findLast((a) => a.after.to === own);
  expect(told?.instruction?.quote).toBe("book the dentist");
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  expect(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "")
  ).toMatchObject({
    at: told?.instruction?.at ?? "",
    words: "book the dentist",
  });
  // Regression case `told-ask-carries-screen`: his "it" was what his screen showed, which the agent never saw.
  const screen = { open: "unit_test_mail", title: "A made-up valuation mail" };
  const entry = Number(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "").entry
  );
  seeding(t.agentService.db).run(
    "update thread_entry set screen = ? where id = ?",
    [JSON.stringify(screen), entry]
  );
  seeding(t.agentService.db).run(
    "update thread_entry set screen = ? where id != ?",
    [JSON.stringify({ open: "unit_other" }), entry]
  );
  expect(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "")
  ).toMatchObject({
    screen,
  });
  // The card is his own (`owner`): his answer wakes no agent.
  expect(agentQuestionsNow().find((d) => d.question === "Friday?")?.asker).toBe(
    OWNER_ASKER
  );
  // Its answer carries its acts, from what each act wrote, with its words.
  if (answered.kind !== "reply") {
    throw new Error(`expected reply, got ${answered.kind}`);
  }
  expect(typeof answered.entry).toBe("number");
  expect(answered.refs).toEqual([]);
  expect(answered.text).toBe("**Done**.");
  expect(answered.acts).toHaveLength(4);
  expect(answered.acts.slice(0, 2)).toEqual([
    { agent: "Test brief", kind: "agent", told: "book the dentist" },
    { agent: "Test brief", kind: "agent", told: "then stop it" },
  ]);
  expect(
    answered.acts.slice(2).map((act) => ({
      hasId:
        act.kind === "requestForOwner" &&
        typeof act.requestForOwner === "string",
      kind: act.kind,
    }))
  ).toEqual([
    { hasId: true, kind: "requestForOwner" },
    { hasId: true, kind: "requestForOwner" },
  ]);
  // No other agent has its acts: a worker is refused them.
  expect(
    await callRegisteredAgentTool(other, "forward_owner_ask_to_agent", {
      agent: other,
      said: "x",
    })
  ).toContain("Tool forward_owner_ask_to_agent not found");
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
}, 30_000);

test("an answer carries its turn's acts: an agent told (handed work, Life's eyes on his words), a card asked as his, a matter marked", async () => {
  const other = register(t.agentService, {
    brief: "Test dentist agent",
    folder: t.dir,
    runtime: "pi",
  });
  if (ownAssignmentOf(t.agentService.db, other) === undefined) {
    openAssignment(t.agentService, other, { openedBy: "owner" });
  }
  const told = await asked(
    "Tell the dentist agent to move my appointment",
    simulateAgentToolServer("forward_owner_ask_to_agent", {
      agent: other,
      said: "move my appointment",
    })
  );
  expect(told.answer).toEqual(
    reply("**On it**.", {
      acts: [
        {
          agent: "Test dentist agent",
          kind: "agent",
          told: "move my appointment",
        },
      ],
    })
  );
  expect(told.lines).toContainEqual({ kind: "reaction", with: "👀" });
  expect(t.agentService.db.query("select kind from handed_work").all()).toEqual(
    [{ kind: "other" }]
  );
  const carded = await asked(
    "Ask me later about the dentist bill",
    simulateAgentToolServer("submit_request_for_owner", {
      ...card("The dentist bill?"),
      said: "Ask me later about the dentist bill",
    })
  );
  expect(carded.answer).toEqual(
    reply("**On it**.", {
      acts: [
        {
          kind: "requestForOwner",
          requestForOwner:
            agentQuestionsNow().find((d) => d.question === "The dentist bill?")
              ?.id ?? "",
        },
      ],
    })
  );
  // life#1103: a matter marked by his word answers `done` with its matter.
  const matter: Awaited<ReturnType<typeof matters.readMatterBook>>[number] = {
    areas: [],
    hasOwnOpenStep: false,
    id: "matter_aaaaaaaaaaaa",
    important: false,
    lifecycle: "open",
    name: "Mend the test boiler",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [
      {
        at: "2026-11-10T10:00:00.000Z",
        day: "2026-11-10",
        kind: "promise",
        quote: "it",
        ref: "obs_000000000001",
        text: "it",
      },
    ],
    waitingOn: [],
    with: [],
  };
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([matter]);
  try {
    const marked = await asked(
      "Mark the boiler as done",
      simulateAgentToolServer("correct_memory", {
        correction: {
          kind: "outdated",
          matter: matter.id,
        },
        said: "Mark the boiler as done",
      })
    );
    expect(marked.answer).toEqual(
      reply("**On it**.", {
        acts: [
          {
            kind: "done",
            matter: matter.id,
            ref: matter.id,
            what: "Closed a matter as done",
          },
        ],
      })
    );
  } finally {
    book.mockRestore();
  }
});

// life#1103: an agent holding several matters gets his words on the one he means.
test("`forward_owner_ask_to_agent` on an assignment the agent holds open puts his words there; one it does not hold is refused", async () => {
  const other = register(t.agentService, {
    brief: "Test agent of two matters",
    folder: t.dir,
    runtime: "pi",
  });
  openAssignment(t.agentService, other, {
    matter: "obs_test_one",
    openedBy: "owner",
  });
  const second = openAssignment(t.agentService, other, {
    matter: "obs_test_two",
    openedBy: "owner",
  });
  const results: string[] = [];
  await asked(
    "Tell it to call the second test garage, and call the first test garage",
    async (r) => {
      const id = main()?.id ?? "";
      results.push(
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the second test garage",
          to: second,
        }),
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the second test garage",
          to: "asg_not_its_own",
        }),
        // life#1146: the same words to its own assignment, named or not, are told once.
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the first test garage",
          to: ownAssignmentOf(t.agentService.db, other),
        }),
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the first test garage",
        })
      );
      t.fake.hear(r, { kind: "words", text: "**On it**." });
    }
  );
  expect(results[0]).toContain(`\\"assignment\\":\\"${second}\\"`);
  expect(
    readLedger().find((a) => a.after.to === second)?.instruction?.quote
  ).toBe("call the second test garage");
  expect(results[1]).toContain("is not an open assignment of");
  expect(
    readLedger().filter(
      (a) => a.instruction?.quote === "call the first test garage"
    )
  ).toHaveLength(1);
});

test("Ask Life has everything (his rulings of 22 Nov 2026): his to-do list, an appointment, what he tells Life and his directory, each only on his words of this ask, through the connector's own writers", async () => {
  const results: Record<string, string> = {};
  const since = clock();
  const prior = "Remember to use violet for project charts";
  await asked(prior, (r) => t.fake.hear(r, { kind: "words", text: "Okay." }));
  const { answer } = await asked(
    "Remember that the test boiler is fixed. Add a project Home under the area nowhere.",
    async (r) => {
      const id = main()?.id ?? "";
      const call = async (key: string, name: string, args: unknown) => {
        results[key] = await callRegisteredAgentTool(id, name, args);
      };
      await call("apt", "remove_or_restore_life_appointment", {
        action: "remove",
        appointment: "apt_0123456789ab",
        said: "Remember that the test boiler is fixed",
      });
      await call("told", "save_owner_words_to_memory", {
        said: "the test boiler is fixed",
      });
      await call("priorTurn", "save_owner_words_to_memory", {
        said: prior,
      });
      // Checked on a copy first, as the connector's: refused, nothing changed.
      await call("dir", "change_directory_entry", {
        action: "add",
        area: "nowhere",
        kind: "project",
        name: "Home",
        said: "Add a project Home under the area nowhere",
      });
      t.fake.hear(r, { kind: "words", text: "**Done**." });
    }
  );
  expect(results.apt).toContain('\\"result\\":\\"failed\\"');
  expect(results.told).toContain("Kept");
  expect(results.priorTurn).toContain("Kept");
  const saved = readToldLife(since).map((e) => e.text);
  expect(saved).toStrictEqual(["the test boiler is fixed", prior]);
  expect(
    answer.kind === "reply" &&
      answer.acts.filter((a) => a.kind === "done" && a.savedWords !== undefined)
  ).toStrictEqual(
    saved.map((savedWords) => ({
      kind: "done",
      savedWords,
      what: "Saved to memory",
    }))
  );
  expect(results.dir).toContain("unknown area nowhere");
  // No other agent has them.
  const other = register(t.agentService, {
    brief: "Test brief",
    folder: t.dir,
    runtime: "pi",
  });
  if (ownAssignmentOf(t.agentService.db, other) === undefined) {
    openAssignment(t.agentService, other, { openedBy: "owner" });
  }
  expect(
    await callRegisteredAgentTool(other, "save_owner_words_to_memory", {
      said: "the test boiler is fixed",
    })
  ).toContain("Tool save_owner_words_to_memory not found");
});

// His direction of 27 Nov 2026: a name that fits several people is picked from context, asked only when unsure.
test("the draft page, every agent's rules and the main session's brief hold the recipient rule", () => {
  expect(readAskPage("ask/draft")).toContain(RECIPIENT_RULE);
  expect(readMainBrief()).toContain(RECIPIENT_RULE);
  expect(rulesOf({ brief: "", id: "agent_test", role: null }, true)).toContain(
    RECIPIENT_RULE
  );
});

describe("main brief", () => {
  test("cleanup-not-a-project: bulk work does not force a directory write or imply that recording starts execution", () => {
    const brief = readMainBrief();
    expect(brief).not.toContain("its own agent takes it");
    expect(brief).not.toContain("a change to many of");
    expect(brief).toContain("Recording a matter or project starts no work");
    expect(brief).toContain("A handoff receipt proves assignment only");
  });
});

test("a completed main-session turn writes its ephemeral prompt suggestion for the reply entry and a new ask clears it", async () => {
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  let deliverSuggestion: ((text: string) => void) | undefined;
  t.agentService.runtimes = Object.fromEntries(
    Object.entries(t.agentService.runtimes).map(([k, rt]) => [
      k,
      {
        ...rt,
        talk: (a, ref, msg, onUpdate, signal, isNew, onPromptSuggestion) => {
          deliverSuggestion = onPromptSuggestion;
          return rt.talk(a, ref, msg, onUpdate, signal, isNew);
        },
      },
    ])
  );
  const { answer } = await asked("Check my flights.", (r) => {
    t.fake.hear(r, { kind: "words", text: "Found two flights." });
  });
  expect(answer.kind).toBe("reply");
  const entryId = answer.kind === "reply" ? answer.entry : -1;
  deliverSuggestion?.("Book the morning flight");
  expect(readPromptSuggestion()).toEqual({
    entry: entryId,
    text: "Book the morning flight",
  });
  // Starting a new ask immediately clears the previous turn's ephemeral suggestion.
  await asked("Actually check hotels.", (r) => {
    expect(readPromptSuggestion()).toBeNull();
    t.fake.hear(r, { kind: "words", text: "Checking hotels." });
  });
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
});
