import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings, settings } from "../../core/settings";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { submittedRequestOf } from "../../memory/needs-owner/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { SOURCES } from "../../memory/units/sources";
import { Correction } from "../../records/correction";
import {
  endAssignment,
  openAssignment,
  register,
} from "../assignments/assignment-writes";
import { firstTurnOf } from "../assignments/first-turns";
import { readPacketRecords } from "../assignments/packet-records";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  advance,
  ahead,
  matterView,
  on,
  setup,
  setupWorker,
  withMatters,
} from "../test-support/test-agent-service";
import { ENDS_WORK, PARKS_TURN } from "./registered-agent-tool";
import { refusalOf } from "./turn-refusal";

// An agent's cards (bundle A of v4): no plan card; every card writes `ask` and `recommended`; a plan is an
// optional body; his instructions refuse a draft; his Drop or Discard refuses the same subject until a source
// changes; his silence and a withdrawal refuse nothing; the same card twice is a duplicate.

afterEach(() => rmSync(INSTRUCTIONS, { force: true }));

/** The fields every agent's card writes. */
const FIELDS = { ask: "Decide it", push: "none", recommended: "go" } as const;

test("an agent's card is refused without `ask`, `push` or `recommended`, or with a `recommended` no option has; `edits` only with a draft, from any asker", async () => {
  const { agent, agentService } = setupWorker();
  const card = (over: Record<string, unknown> = {}) => ({
    ...FIELDS,
    context: "Kit quoted 80 €.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "go", label: "Go" },
      { id: "no", label: "Not now" },
    ],
    question: "Go ahead?",
    title: "Mend the watch",
    ...over,
  });
  const refusals = await Promise.allSettled([
    submitAgentRequest(
      agentService,
      on(agentService, agent),
      card({ ask: undefined })
    ),
    submitAgentRequest(
      agentService,
      on(agentService, agent),
      card({ recommended: undefined })
    ),
    submitAgentRequest(
      agentService,
      on(agentService, agent),
      card({ push: undefined })
    ),
    submitAgentRequest(
      agentService,
      on(agentService, agent),
      card({ recommended: "maybe" })
    ),
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card({ edits: ["Warmer"] }),
      agent,
    }),
  ]);
  const got = refusals.map((r) => r.status === "rejected" && String(r.reason));
  expect(got).toHaveLength(5);
  expect(got[0]).toContain("a card writes `ask`:");
  expect(got[1]).toContain("a card writes `recommended`:");
  expect(got[2]).toContain("a card writes `push`:");
  expect(got[3]).toContain("`recommended` is one of the options' ids");
  expect(got[4]).toContain("`edits` go only with a `draft`");
  const { id } = await submitAgentRequest(
    agentService,
    on(agentService, agent),
    card()
  );
  expect(agentQuestionsNow().find((d) => d.id === id)).toMatchObject(FIELDS);
  setSystemTime();
});

// Regression case `card-drop-for-good`: his card offered only "Send it" and "Not now" (a put-off), so nothing dropped it.
test("a card with no plain no gets Life's Drop; one whose asker gave its no (by its drop icon, never its id) gets none", async () => {
  const { agent, agentService } = setupWorker();
  const optionsOf = async (
    options: { icon?: "later" | "no"; id: string; label: string }[]
  ) => {
    const { id } = await submitAgentRequest(
      agentService,
      on(agentService, agent),
      {
        ...FIELDS,
        context: "What I read:\n- the chat",
        deadline: ahead(DAY),
        onSilence: null,
        options,
        question: `Pick ${options.map((o) => o.id).join(" ")}?`,
        push: "none",
        recommended: options[0]?.id,
        title: `Card ${options.map((o) => o.id).join(" ")}`,
      }
    );
    return agentQuestionsNow()
      .find((x) => x.id === id)
      ?.options.map((o) => o.id);
  };
  expect(
    await optionsOf([
      { id: "send", label: "Send it" },
      { icon: "later", id: "not-now", label: "Not now" },
    ])
  ).toEqual(["send", "not-now", "drop"]);
  expect(
    await optionsOf([
      { id: "go", label: "Go" },
      { id: "decline", label: "No thanks" },
    ])
  ).toEqual(["go", "decline", "drop"]);
  expect(
    await optionsOf([
      { id: "keep", label: "Keep" },
      { icon: "no", id: "leave", label: "Leave it" },
    ])
  ).toEqual(["keep", "leave"]);
});

test("a plan is an optional body of any card: its steps and what they were gathered from reach his card", async () => {
  const { agent, agentService } = setupWorker();
  const plan = [
    {
      by: "agent",
      channel: "whatsapp",
      text: "Ask Kit for the quote",
      when: "today",
    },
    { by: "owner", channel: "payment", text: "Pay the deposit" },
  ];
  const { id } = await submitAgentRequest(
    agentService,
    on(agentService, agent),
    {
      ...FIELDS,
      context: "What I read:\n- Kit's quote, 80 €",
      deadline: ahead(DAY),
      gathered: { text: "From Kit's quote and two others" },
      onSilence: null,
      options: [
        { id: "go", label: "Book it" },
        { id: "no", label: "Not now" },
      ],
      plan,
      question: "Book the repair?",
      title: "Mend the watch",
    }
  );
  const d = agentQuestionsNow().find((x) => x.id === id);
  expect(d && submittedRequestOf(d)).toMatchObject({
    gathered: { text: "From Kit's quote and two others" },
    options: [{ id: "go" }, { id: "no" }, { id: "drop" }],
    plan,
  });
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, {
      context: "x",
      deadline: ahead(DAY),
      gathered: { text: "From the quote" },
      onSilence: null,
      options: [
        { id: "go", label: "Go" },
        { id: "no", label: "Not now" },
      ],
      question: "Go?",
      title: "t",
    })
  ).rejects.toThrow("`gathered` goes with `plan`");
  setSystemTime();
});

test('how far Life goes is his words for the agent to follow, never a code refusal: a drafted card under "just tell me" goes', async () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "agent_service",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  const views = [matterView("mat_test_kit", ["obs_test_kit"])];
  const card = (over: Record<string, unknown> = {}) => ({
    ...FIELDS,
    context: "Kit asked for the deposit.",
    deadline: ahead(DAY),
    draft: { channel: "whatsapp", text: "Hi Kit", to: "person:kit" },
    onSilence: null,
    options: [
      { id: "go", label: "Send it", outgoing: true },
      { id: "no", label: "Not now" },
    ],
    question: "Pay the deposit?",
    subject: "obs_test_kit",
    title: "Mend the watch",
    ...over,
  });
  appendOwnerInstruction({
    said: "made-up words of his",
    scope: "the watch",
    text: "Just tell me",
  });
  // Its draft reaches the send path's own checks (the made-up chat has no archive here); no mode refuses it.
  const refusal = await withMatters(views, () =>
    submitAgentRequest(agentService, s, card())
  ).then(() => "", String);
  expect(refusal).not.toContain("mode here");
});

const depositRequest = () => ({
  ...FIELDS,
  context: "Kit asked for the deposit.",
  deadline: ahead(DAY),
  onSilence: null,
  options: [
    { id: "go", label: "Go" },
    { id: "no", label: "Not now" },
  ],
  question: "Pay the deposit?",
  subject: "obs_test_kit",
  title: "Mend the watch",
});

test("the first turn points at his standing instructions, never a mode", () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "mat_test_kit",
      openedBy: "agent_service",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  expect(firstTurnOf(s)).toContain("standing instructions");
  expect(firstTurnOf(s)).not.toContain("mode here");
});

test("his `no-drafts` refuses a draft to that person; a card its asker withdrew refuses nothing after it", async () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "owner",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  const views = [matterView("mat_test_kit", ["obs_test_kit"])];
  appendOwnerInstruction({
    effect: "no-drafts",
    said: "made-up words of his",
    scope: "person:kit",
    text: "Never draft to Kit",
  });
  const card = (over: Record<string, unknown> = {}) => ({
    ...depositRequest(),
    ...over,
  });
  await expect(
    withMatters(views, () =>
      submitAgentRequest(
        agentService,
        s,
        card({
          draft: { channel: "whatsapp", text: "Hi Kit", to: "person:kit" },
          options: [
            { id: "go", label: "Send it", outgoing: true },
            { id: "no", label: "Not now" },
          ],
        })
      )
    )
  ).rejects.toThrow("he asked Life to draft no replies here");
  const first = await withMatters(views, () =>
    submitAgentRequest(agentService, s, card())
  );
  await submitAgentRequest(agentService, s, {
    why: "made-up",
    withdraw: first.id,
  });
  // A withdrawal is a fact, never his answer (the owner's ruling of 19 Dec 2026).
  const again = await withMatters(views, () =>
    submitAgentRequest(agentService, s, card())
  );
  expect(again.id).not.toBe(first.id);
  setSystemTime();
});

/** Two agents' assignments on one made-up matter, its sources (a test adds one), and a card on it. */
async function depositMatter() {
  const { agentService } = setup();
  const onKit = (brief: string) => {
    const agent = register(agentService, { brief, runtime: "fake" });
    const s = assignmentOf(
      agentService.db,
      openAssignment(agentService, agent, {
        matter: "obs_test_deposit",
        openedBy: "agent_service",
      })
    );
    if (!s) {
      throw new Error("no assignment");
    }
    return s;
  };
  type On = ReturnType<typeof onKit>;
  const views = [matterView("mat_test_deposit", ["obs_test_deposit"])];
  const sources = [{ at: "2026-11-18T08:00:00.000Z", ref: "msg:whatsapp|m1" }];
  const found = spyOn(
    await import("../../memory/matters/matter-index-reads"),
    "readMatterById"
  ).mockImplementation(() => ({
    control: "life",
    goal: "",
    id: "mat_test_deposit",
    lastEventAt: "2026-11-18T08:00:00.000Z",
    lifecycle: "open",
    origin: "ask",
    people: [],
    primary: sources[0] ?? {
      at: "2026-11-18T08:00:00.000Z",
      ref: "msg:whatsapp|m1",
    },
    projects: [],
    revision: 1,
    sources,
    splitInto: [],
    steps: [],
  }));
  const card = (over: Record<string, unknown> = {}) => ({
    ...FIELDS,
    context: "Kit asked for the deposit.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "go", label: "Go" },
      { id: "no", label: "Not now" },
    ],
    question: "Pay the deposit?",
    subject: "obs_test_deposit",
    title: "Mend the watch",
    ...over,
  });
  return {
    agentService,
    ask: (s: On, over?: Record<string, unknown>) =>
      withMatters(views, () => submitAgentRequest(agentService, s, card(over))),
    first: onKit("Test brief: the watch"),
    found,
    newSource: () =>
      sources.push({
        at: "2026-11-19T08:00:00.000Z",
        ref: "msg:whatsapp|m2",
      }),
    second: onKit("Test brief: the deposit"),
    withdraw: (s: On, id: string) =>
      submitAgentRequest(agentService, s, { why: "made-up", withdraw: id }),
  };
}

// The owner's ruling of 19 Dec 2026 ("shouldn't that be left to the intelligence?"): his silence and a withdrawal are
// facts its asker weighs from its context, never a refusal. A reminder he asked for reaches him, once.
test("a requested reminder reaches him once on unchanged sources after a lapsed and a withdrawn card; and its context shows both", async () => {
  const { agentService, ask, first, found, second, withdraw } =
    await depositMatter();
  using _found = found;
  const lapsed = await ask(first);
  advance(2 * DAY); // It lapses unanswered.
  const withdrawn = await ask(second);
  await withdraw(second, withdrawn.id);
  // Nothing changed in its sources: the agent, not code, decides whether to ask; here it asks.
  const reminder = await ask(second, { question: "Pay the deposit now?" });
  // His list on this matter: the lapsed card (still his to answer) and the reminder, once; the withdrawn one is gone.
  expect(
    agentQuestionsNow()
      .filter(
        (d) =>
          d.subject === "obs_test_deposit" &&
          d.state === "open" &&
          d.supersededBy === undefined
      )
      .map((d) => d.id)
  ).toEqual([lapsed.id, reminder.id]);
  // What the agent sees at its next request: each earlier card, when, what became of it and by whom.
  const [earlier] = readPacketRecords(agentService.db, second).earlier;
  expect(earlier).toContain(`"id":"${withdrawn.id}"`);
  expect(earlier).toContain('"by":"its asker or Life","outcome":"withdrawn"');
  expect(earlier).toContain(`"id":"${lapsed.id}"`);
  expect(earlier).toContain("lapsed unanswered, still his to answer");
  // A card he deleted is never shown again.
  const saved = existsSync(CORRECTIONS) ? readFileSync(CORRECTIONS) : null;
  try {
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: new Date().toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [withdrawn.id],
        said: "a".repeat(16),
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const [after] = readPacketRecords(agentService.db, second).earlier;
    expect(after).not.toContain(`"id":"${withdrawn.id}"`);
    expect(after).toContain(`"id":"${lapsed.id}"`);
  } finally {
    if (saved === null) {
      rmSync(CORRECTIONS, { force: true });
    } else {
      writeFileSync(CORRECTIONS, saved);
    }
  }
  setSystemTime();
});

test("a message he deletes takes every card resting on it out of the agents' context, one answered before it included", async () => {
  const { agentService, ask, first, found, second } = await depositMatter();
  using _found = found;
  const wa = SOURCES.find((x) => x.name === "whatsapp");
  if (!(wa && "read" in wa)) {
    throw new Error("whatsapp source missing");
  }
  const saved = {
    messageAt: wa.messageAt,
    read: wa.read,
    sources: settings().sources,
  };
  const ev = {
    at: new Date(Date.now() - DAY).toISOString(),
    chat: "chat-kit",
    fromMe: false,
    id: "dep_m1",
    sender: "p-kit",
    source: "whatsapp" as const,
    text: "The deposit is 40 euros",
  };
  wa.messageAt = (id) =>
    id === ev.id ? { first: ev.at, last: ev.at } : undefined;
  wa.read = () => [ev];
  setSettings({ sources: ["whatsapp"] });
  const savedCorrections = existsSync(CORRECTIONS)
    ? readFileSync(CORRECTIONS)
    : null;
  try {
    const context = "[Kit's quote](life:msg:whatsapp|dep_m1)";
    const answered = await ask(first, { context });
    await answerSubmittedRequest(answered.id, ["go"]);
    const open = await ask(second, {
      context,
      question: "Pay the deposit today?",
    });
    const request = {
      refs: ["msg:whatsapp|dep_m1"],
      said: "Delete Kit's message",
    };
    const noAddOns = { addOnShownDerivedOf: () => Promise.resolve([]) };
    const preview = await deleteFromMemory(request, noAddOns);
    if (!("confirm" in preview)) {
      throw new Error("expected deletion preview");
    }
    await deleteFromMemory({ ...request, confirm: preview.confirm }, noAddOns);
    expect(agentQuestionsNow().find((d) => d.id === open.id)?.state).toBe(
      "withdrawn"
    );
    for (const s of [first, second]) {
      const [earlier = ""] = readPacketRecords(agentService.db, s).earlier;
      expect(earlier).not.toContain(answered.id);
      expect(earlier).not.toContain(open.id);
    }
  } finally {
    wa.messageAt = saved.messageAt;
    wa.read = saved.read;
    setSettings({ sources: saved.sources });
    if (savedCorrections === null) {
      rmSync(CORRECTIONS, { force: true });
    } else {
      writeFileSync(CORRECTIONS, savedCorrections);
    }
    setSystemTime();
  }
});

test("a matter whose card he dropped is asked again, by another agent, only once one of its sources changed: neither his edit nor `changed` is enough", async () => {
  const { ask, first, found, newSource, second } = await depositMatter();
  using _found = found;
  // His Drop: Life's own, on a card whose asker gave no plain no.
  await answerSubmittedRequest((await ask(first)).id, ["drop"]);
  for (const changed of [undefined, ["edit:words"], ["deadline"]]) {
    await expect(ask(second, { changed })).rejects.toThrow(
      "he dropped a card on this matter"
    );
  }
  newSource();
  await expect(ask(second)).resolves.toMatchObject({
    id: expect.any(String) as unknown,
  });
  setSystemTime();
});

test("an assignment woken on an arrival that needs nothing finishes with no card, asking and sending nothing", async () => {
  const { agent, agentService } = setupWorker();
  const id = openAssignment(agentService, agent, {
    matter: "obs_test_thanks",
    openedBy: "agent_service",
  });
  const s = assignmentOf(agentService.db, id);
  if (!s) {
    throw new Error("no assignment");
  }
  const before = agentQuestionsNow().length;
  for (const rules of [ENDS_WORK, PARKS_TURN]) {
    expect(refusalOf(agentService, rules, {}, null, null, s)).toBeNull();
  }
  await endAssignment(agentService, s, "a thanks: nothing to do");
  expect(assignmentOf(agentService.db, id)?.closed_at).not.toBeNull();
  expect(agentQuestionsNow()).toHaveLength(before);
  setSystemTime();
});

// His phone showed a plan as a wall of text (22 Nov 2026): the plan written as a numbered list in `context`, its own
// options, no `plan`. Any card, from any asker, that writes steps as a numbered list is refused with how to resend it.
test("a plan written as a numbered list in `context` is refused on any card; quotes and code are not steps", async () => {
  const { agent, agentService } = setupWorker();
  const card = (context: string) => ({
    context,
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "go", label: "Go" },
      { id: "no", label: "Not now" },
    ],
    question: "Go ahead?",
    title: "Mend the watch",
  });
  const asText =
    "What I found:\n- Kit quoted 80 €.\n\nPlan, in order:\n1. Ask Kit for the quote.\n2. Pay the deposit.";
  const refused = await Promise.allSettled([
    submitAgentRequest(agentService, on(agentService, agent), {
      ...card(asText),
      ...FIELDS,
    }),
    submitOwnerRequest(AGENT_SERVICE_ID, { ...card(asText), agent }),
  ]);
  const gotRefused = refused.map(
    (r) => r.status === "rejected" && String(r.reason)
  );
  expect(gotRefused).toHaveLength(2);
  for (const reason of gotRefused) {
    expect(reason).toContain(
      "a numbered list in `context` is a plan as text: give its steps as `plan`"
    );
  }
  const quoted =
    "> 1. Bring the watch\n> 2. Pay at pickup\n*Kit*\n\n```\n1. a\n2. b\n```";
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, { ...card(quoted), agent })
  ).resolves.toMatchObject({ id: expect.any(String) as unknown });
  setSystemTime();
});

// Cards that added to his load (22 Nov 2026): a close card that said it had not checked, a card naming the Personal
// agent and refs, contexts longer than what he needs. Refused for any asker; someone else's quoted words never count.
test("a card that says it did not check, shows Life's inside or runs long is refused; quotes and link targets aside", async () => {
  const { agent } = setupWorker();
  const card = (context: string, title = "Mend the watch") => ({
    context,
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "close", label: "Close it" },
      { id: "keep", label: "Keep it open" },
    ],
    question: "Close the watch repair?",
    title,
  });
  // Honest uncertainty is allowed; internal IDs/plumbing and overly long context are still refused.
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("Not verified: whether Kit was paid."),
      agent,
    })
  ).resolves.toMatchObject({ id: expect.any(String) as unknown });
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("I didn't open the mail thread past 18 Nov."),
      agent,
    })
  ).resolves.toMatchObject({ id: expect.any(String) as unknown });
  const refusals = await Promise.allSettled([
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("Kit fixed it.", "Personal agent: close the watch"),
      agent,
    }),
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("See obs_5bdeee7a8a60."),
      agent,
    }),
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("Kit fixed it. ".repeat(100)),
      agent,
    }),
  ]);
  const gotRefusals = refusals.map(
    (r) => r.status === "rejected" && String(r.reason)
  );
  expect(gotRefusals).toHaveLength(3);
  expect(gotRefusals[0]).toContain('"Personal agent" is Life\'s inside');
  expect(gotRefusals[1]).toContain('"obs_5bdeee7a8a60" is Life\'s inside');
  expect(gotRefusals[2]).toContain("`context` holds 1400 characters");
  const quoted =
    "Kit fixed it ([his message](https://example.com/obs_5bdeee7a8a60)) and Anna didn't read it yet; the bank couldn't verify the first transfer.\n> Not verified yet, said the shop\n*Kit*";
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, { ...card(quoted), agent })
  ).resolves.toMatchObject({ id: expect.any(String) as unknown });
  setSystemTime();
});
