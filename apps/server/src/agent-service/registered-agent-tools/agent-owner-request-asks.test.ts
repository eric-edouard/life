import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { ENDS_WORK, PARKS_TURN } from "../../host/http/tools/shared-write";
import { recordInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { submittedRequestOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  openAssignment,
  register,
} from "../assignments/assignment-writes";
import { firstTurnOf } from "../assignments/first-turns";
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
import { refusalOf } from "./turn-refusal";

// An agent's cards (bundle A of v4): no plan card; every card writes `ask` and `recommended`; a plan is an
// optional body; his instructions refuse a draft; the same subject is never asked twice unanswered
// without a real change (on a matter: one of its sources; off one: `changed`).

afterEach(() => rmSync(INSTRUCTIONS, { force: true }));

/** The fields every agent's card writes. */
const FIELDS = { ask: "Decide it", recommended: "go" };

test("an agent's card is refused without `ask` or `recommended`, or with a `recommended` no option has; `edits` only with a draft, from any asker", async () => {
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
      card({ recommended: "maybe" })
    ),
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card({ edits: ["Warmer"] }),
      agent,
    }),
  ]);
  expect(
    refusals.map((r) => r.status === "rejected" && String(r.reason))
  ).toEqual([
    expect.stringContaining("a card writes `ask`:"),
    expect.stringContaining("a card writes `recommended`:"),
    expect.stringContaining("`recommended` is one of the options' ids"),
    expect.stringContaining("`edits` go only with a `draft`"),
  ]);
  const { id } = await submitAgentRequest(
    agentService,
    on(agentService, agent),
    card()
  );
  expect(agentQuestionsNow().find((d) => d.id === id)).toMatchObject(FIELDS);
  setSystemTime();
});

// Regression case `card-drop-for-good`: his card offered only "Send it" and "Not now" (a put-off), so nothing dropped it.
test("a card with no plain no gets Life's Drop; one whose asker gave its no (by icon or id) gets none", async () => {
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
  ).toEqual(["go", "decline"]);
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
    options: [{ id: "go" }, { id: "no" }],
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

test("his mode on the matter: `tell` refuses a draft, `out` refuses a card Life started itself", async () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "desk",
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
  recordInstruction({
    effect: "tell",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Just tell me",
  });
  await expect(
    withMatters(views, () => submitAgentRequest(agentService, s, card()))
  ).rejects.toThrow("his mode here is tell");
  recordInstruction({
    effect: "out",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Stay out of it",
  });
  await expect(
    withMatters(views, () =>
      submitAgentRequest(
        agentService,
        s,
        card({
          draft: undefined,
          options: [
            { id: "go", label: "Go" },
            { id: "no", label: "Not now" },
          ],
        })
      )
    )
  ).rejects.toThrow("his mode here is out");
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

test("his mode allows what it allows: `tell` a card without a draft, `out` a card on work he asked for", async () => {
  const { agent, agentService } = setupWorker();
  const views = [matterView("mat_test_kit", ["obs_test_kit"])];
  const card = depositRequest();
  recordInstruction({
    effect: "tell",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Just tell me",
  });
  const byAgentService = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "desk",
    })
  );
  if (!byAgentService) {
    throw new Error("no assignment");
  }
  const told = await withMatters(views, () =>
    submitAgentRequest(agentService, byAgentService, card)
  );
  await submitAgentRequest(agentService, byAgentService, {
    why: "made-up",
    withdraw: told.id,
  });
  await closeAssignment(agentService, byAgentService.id, "made-up");
  recordInstruction({
    effect: "out",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Stay out of it",
  });
  const asked = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "owner",
    })
  );
  if (!asked) {
    throw new Error("no assignment");
  }
  expect(
    (
      await withMatters(views, () =>
        submitAgentRequest(agentService, asked, card)
      )
    ).id
  ).toBeString();
});

test("the first turn names his mode on its matter: prepare and tell, nothing for handle", () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "mat_test_kit",
      openedBy: "desk",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  const first = () => firstTurnOf({ role: null }, s);
  expect(first()).not.toContain("Test's mode here");
  recordInstruction({
    effect: "prepare",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Prepare it",
  });
  expect(first()).toContain("Test's mode here is prepare");
  recordInstruction({
    effect: "tell",
    said: "made-up words of his",
    scope: "matter:mat_test_kit",
    text: "Just tell me",
  });
  expect(first()).toContain("Test's mode here is tell");
});

test("his `no-drafts` refuses a draft to that person; the same subject unanswered is asked again only with `changed`", async () => {
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "obs_test_kit",
      openedBy: "desk",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  const views = [matterView("mat_test_kit", ["obs_test_kit"])];
  recordInstruction({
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
  await expect(
    withMatters(views, () => submitAgentRequest(agentService, s, card()))
  ).rejects.toThrow("ask again only with `changed`");
  await expect(
    withMatters(views, () =>
      submitAgentRequest(agentService, s, card({ changed: ["deadline"] }))
    )
  ).resolves.toMatchObject({ id: expect.any(String) });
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
        openedBy: "desk",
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
  ).mockImplementation(() => ({ primary: sources[0], sources }) as never);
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

test("a matter whose card lapsed unanswered is asked again, by any agent, only once one of its sources changed: `changed` alone is not enough", async () => {
  const { ask, first, found, newSource, second, withdraw } =
    await depositMatter();
  using _found = found;
  const asked = await ask(first);
  expect(
    agentQuestionsNow().find((d) => d.id === asked.id)?.sourceVersions
  ).toEqual(expect.any(String));
  advance(2 * DAY); // It lapses unanswered.
  await expect(ask(second, { changed: ["deadline"] })).rejects.toThrow(
    "none of its sources changed since"
  );
  // A redraft on his edit is his word, not a repeat.
  const redraft = await ask(second, { changed: ["edit:words"] });
  await withdraw(second, redraft.id);
  newSource();
  await expect(ask(second)).resolves.toMatchObject({ id: expect.any(String) });
  expect(found).toHaveBeenCalled();
  setSystemTime();
});

test("a matter whose card he dropped is asked again, by another agent, only once one of its sources changed: neither his edit nor `changed` is enough", async () => {
  const { ask, first, found, newSource, second } = await depositMatter();
  using _found = found;
  await answerSubmittedRequest((await ask(first)).id, ["no"]);
  for (const changed of [undefined, ["edit:words"], ["deadline"]]) {
    // biome-ignore lint/performance/noAwaitInLoops: `withMatters` holds one view at a time
    await expect(ask(second, { changed })).rejects.toThrow(
      "he dropped a card on this matter"
    );
  }
  newSource();
  await expect(ask(second)).resolves.toMatchObject({ id: expect.any(String) });
  setSystemTime();
});

test("an assignment woken on an arrival that needs nothing finishes with no card, asking and sending nothing", async () => {
  const { agent, agentService } = setupWorker();
  const id = openAssignment(agentService, agent, {
    matter: "obs_test_thanks",
    openedBy: "desk",
  });
  const s = assignmentOf(agentService.db, id);
  if (!s) {
    throw new Error("no assignment");
  }
  const before = agentQuestionsNow().length;
  for (const rules of [ENDS_WORK, PARKS_TURN]) {
    expect(
      refusalOf(agentService, rules, {}, { cause: "event" } as never, null, s)
    ).toBeNull();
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
  expect(
    refused.map((r) => r.status === "rejected" && String(r.reason))
  ).toEqual(
    refused.map(() =>
      expect.stringContaining(
        "a numbered list in `context` is a plan as text: give its steps as `plan`"
      )
    )
  );
  const quoted =
    "> 1. Bring the watch\n> 2. Pay at pickup\n*Kit*\n\n```\n1. a\n2. b\n```";
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, { ...card(quoted), agent })
  ).resolves.toMatchObject({ id: expect.any(String) });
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
  const refusals = await Promise.allSettled([
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("Not verified: whether Kit was paid."),
      agent,
    }),
    submitOwnerRequest(AGENT_SERVICE_ID, {
      ...card("I didn't open the mail thread past 18 Nov."),
      agent,
    }),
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
  expect(
    refusals.map((r) => r.status === "rejected" && String(r.reason))
  ).toEqual([
    expect.stringContaining('"Not verified": check it with your tools'),
    expect.stringContaining('"I didn\'t open": check it with your tools'),
    expect.stringContaining('"Personal agent" is Life\'s inside'),
    expect.stringContaining('"obs_5bdeee7a8a60" is Life\'s inside'),
    expect.stringContaining("`context` holds 1400 characters"),
  ]);
  const quoted =
    "Kit fixed it ([his message](https://example.com/obs_5bdeee7a8a60)) and Anna didn't read it yet; the bank couldn't verify the first transfer.\n> Not verified yet, said the shop\n*Kit*";
  await expect(
    submitOwnerRequest(AGENT_SERVICE_ID, { ...card(quoted), agent })
  ).resolves.toMatchObject({ id: expect.any(String) });
  setSystemTime();
});
