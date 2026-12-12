import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { setSettings } from "../../core/settings";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as lifeThread from "../../host/owner-requests/life-thread";
import { readCorrections } from "../../memory/corrections/corrections";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as matters from "../../memory/matters/matters";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as findRefs from "../../memory/reads/find-refs";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as openByIdModule from "../../memory/reads/open-by-id";
import { BLOCKS, blockGuideOf } from "../../wire/answer-blocks";
import { readMainBrief } from "../assignments/agent-packet";
import { openAssignment, register } from "../assignments/assignment-writes";
import { ownAssignmentOf } from "../assignments/role-agents";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  flush,
  setup,
} from "../test-support/test-agent-service";

// Ask Life's answers: Markdown with Life's blocks, each checked before his phone draws it; and an ask through an act
// already there. Made-up matters, receipts and words.

let t: TestAgentService;

/** His thread's read holding `asks` (open, no Later, unless said), the asks an `items` block may name. */
const threadHolding = (
  asks: { isOpen?: boolean; later?: string; ref: string }[],
  opening: { ref: string }[] = []
) =>
  spyOn(lifeThread, "readThread").mockResolvedValue({
    items: asks.map((a) => ({ isOpen: true, kind: "ask", later: null, ...a })),
    opening: {
      asks: opening.map((a) => ({
        isOpen: true,
        kind: "ask",
        later: null,
        ...a,
      })),
    },
  } as never);
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { claude: t.fake.runtime };
  setSettings({ desk: { defaultRuntime: "claude", runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

test("the main session receives the gallery's exact text for every answer block", () => {
  for (const [kind, block] of Object.entries(BLOCKS)) {
    expect(readMainBrief()).toContain(blockGuideOf(kind, block));
  }
});

const main = () => agentInRole(t.agentService.db, "main");
const asked = (words: string, play: (ref: string) => unknown) =>
  askedOf(t, words, play);
const callRegisteredAgentTool = (id: string, name: string, args: unknown) =>
  callAgentToolOf(t, id, name, args);

/** A made-up running matter with one open promise, as the matter book gives it. */
const lawyer = {
  id: "matter_bbbbbbbbbbbb",
  lifecycle: "open",
  name: "Pay the test lawyer",
  steps: [
    {
      at: "2026-11-10T10:00:00.000Z",
      day: "2026-11-10",
      kind: "promise",
      quote: "I'll pay the lawyer",
      ref: "obs_000000000002",
      text: "Pay the lawyer",
    },
  ],
};

/** A fenced block of kind `kind` holding `body`, as the session writes it. */
const fenced = (kind: string, body: unknown) =>
  `\`\`\`life:${kind}\n${JSON.stringify(body)}\n\`\`\`\n`;

// The plan's critical case: a value the session writes that its `from` does not hold never reaches his phone.
test("a table whose number is not in its source is dropped and its words stand; one that matches is drawn, its total the sum of its last column", async () => {
  const shown = spyOn(openByIdModule, "openById").mockResolvedValue(
    "Bead House receipt: Tila 19 bags, Half Tila 14 bags. Total 4,820 baht."
  );
  const refs = spyOn(findRefs, "readRefsProblem").mockResolvedValue(undefined);
  try {
    const good = {
      columns: ["Bead", "Bags"],
      from: "life:msg:whatsapp|m1",
      rows: [
        ["Tila", 19],
        ["Half Tila", 14],
      ],
      total: 33,
    };
    const wrong = {
      ...good,
      rows: [
        ["Tila", 21],
        ["Half Tila", 14],
      ],
    };
    const badTotal = { ...good, total: 34 };
    const { answer, lines } = await asked("How many bags?", (r) => {
      // Chunks split mid-fence, as a stream comes.
      const text = `Twelve bags in all.\n${fenced("table", wrong)}${fenced("table", badTotal)}${fenced("table", good)}Paid 4,820.`;
      for (let i = 0; i < text.length; i += 7) {
        t.fake.hear(r, { kind: "words", text: text.slice(i, i + 7) });
      }
    });
    expect(lines.filter((l) => l.kind === "block")).toEqual([
      { block: good, kind: "block", type: "table" },
    ]);
    expect(answer).toMatchObject({
      kind: "reply",
      refs: ["msg:whatsapp|m1"],
      text: `Twelve bags in all.\n${fenced("table", good)}Paid 4,820.`,
    });
    // The words his phone was streamed never hold a fence.
    expect(
      lines.flatMap((l) => (l.kind === "words" ? [l.text] : [])).join("")
    ).toBe("Twelve bags in all.\nPaid 4,820.");
  } finally {
    shown.mockRestore();
    refs.mockRestore();
  }
});

// His word that a payment is made ("I paid the lawyer") ends the matter by his word (`endByHisWord`), his words its
// note; his question at a place ("I'm at the shop, what do I need again?") answers the next step under its matter's item.
test("“I paid the lawyer” closes the matter's open steps with his words; “what do I need again?” answers under the matter's item; an item that opens nothing is dropped", async () => {
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    lawyer,
  ] as never);
  try {
    const paid = await asked("I paid the lawyer this morning", async (r) => {
      expect(
        await callRegisteredAgentTool(main()?.id ?? "", "correct_memory", {
          correction: { kind: "outdated", matter: lawyer.id },
          said: "I paid the lawyer",
        })
      ).not.toContain("Not done");
      t.fake.hear(r, { kind: "words", text: "👍" });
    });
    expect(paid.answer).toMatchObject({
      acts: [{ kind: "done", matter: lawyer.id }],
      reaction: "👍",
      text: "",
    });
    expect(readCorrections().at(-1)).toMatchObject({
      kind: "outdated",
      note: "I paid the lawyer",
      observations: ["obs_000000000002"],
    });
    const there = await asked(
      "I've arrived at the lawyer's, what do I need to do again?",
      async (r) => {
        // The same kept session: let this ask reach it first.
        await flush();
        t.fake.hear(r, {
          kind: "words",
          text: `**Pay** the lawyer.\n${fenced("items", [`life:${lawyer.id}`])}${fenced("items", ["life:obs_doesnotexist"])}`,
        });
      }
    );
    expect(there.answer).toMatchObject({
      refs: [lawyer.id],
      text: `**Pay** the lawyer.\n${fenced("items", [`life:${lawyer.id}`])}`.trim(),
    });
  } finally {
    book.mockRestore();
  }
});

// Owner-reported (26 Nov 2026): "what's waiting on me?" lost its items, a fix ask's ref being no card, matter or step.
test("an items block citing an open ask by its inbox ref is drawn; one citing an ask not open is dropped", async () => {
  const open = threadHolding([{ ref: "fix:signed-out/line" }]);
  try {
    const { answer } = await asked("What's waiting on me?", (r) =>
      t.fake.hear(r, {
        kind: "words",
        text: `One thing.\n${fenced("items", ["life:fix:signed-out/line"])}${fenced("items", ["life:fix:signed-out/telegram"])}`,
      })
    );
    expect(answer).toMatchObject({
      refs: ["fix:signed-out/line"],
      text: `One thing.\n${fenced("items", ["life:fix:signed-out/line"])}`.trim(),
    });
  } finally {
    open.mockRestore();
  }
});

// items-card-refs: "what's waiting on me?" drew no list: each card's ref was refused as a decision no read fetches.
test("items-card-refs: an items block citing open cards by their inbox ref is drawn; a card not open is dropped", async () => {
  const open = threadHolding([
    { ref: "dec_0a0a0a0a0a0a" },
    { ref: "dec_0b0b0b0b0b0b" },
  ]);
  try {
    const { answer } = await asked("What's waiting on me?", (r) =>
      t.fake.hear(r, {
        kind: "words",
        text: `Two cards.\n${fenced("items", ["life:dec_0a0a0a0a0a0a", "life:dec_0c0c0c0c0c0c", "life:dec_0b0b0b0b0b0b"])}`,
      })
    );
    expect(answer).toMatchObject({
      refs: ["dec_0a0a0a0a0a0a", "dec_0b0b0b0b0b0b"],
      text: `Two cards.\n${fenced("items", ["life:dec_0a0a0a0a0a0a", "life:dec_0b0b0b0b0b0b"])}`.trim(),
    });
  } finally {
    open.mockRestore();
  }
});

// Owner-reported (30 Nov 2026): one stale ref (a matter closed earlier) dropped a whole 8-ref items block.
test("an items block with one ref that opens nothing among open ones is drawn with the open ones", async () => {
  const open = threadHolding([
    { ref: "fix:signed-out/line" },
    { ref: "fix:signed-out/mail" },
  ]);
  try {
    const { answer } = await asked("What's waiting on me?", (r) =>
      t.fake.hear(r, {
        kind: "words",
        text: `Two things.\n${fenced("items", ["life:fix:signed-out/line", "life:fix:signed-out/gone", "life:fix:signed-out/mail"])}`,
      })
    );
    expect(answer).toMatchObject({
      refs: ["fix:signed-out/line", "fix:signed-out/mail"],
      text: `Two things.\n${fenced("items", ["life:fix:signed-out/line", "life:fix:signed-out/mail"])}`.trim(),
    });
  } finally {
    open.mockRestore();
  }
});

// items-asks-the-phone-holds (#2750): the server drew refs his phone holds no row for (a check off his thread, a step by
// its observation, a matter's thread), so the block came up short on his screen.
test("items-asks-the-phone-holds: an items block keeps the asks his thread holds and its matters, drops the rest", async () => {
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    lawyer,
  ] as never);
  const open = threadHolding(
    [
      { ref: "fix:signed-out/line" },
      { later: "2026-12-10T08:00:00Z", ref: "fix:signed-out/mail" },
      { isOpen: false, ref: "dec_0a0a0a0a0a0a" },
    ],
    [{ ref: `move:${lawyer.id}/obs_000000000002` }]
  );
  try {
    const { answer } = await asked("What's waiting on me?", (r) =>
      t.fake.hear(r, {
        kind: "words",
        text: `Four things.\n${fenced("items", [
          "life:fix:signed-out/line",
          `life:move:${lawyer.id}/obs_000000000002`,
          `life:${lawyer.id}`,
          `life:${lawyer.id}/thread`,
          "life:fix:signed-out/telegram",
          "life:fix:signed-out/mail",
          "life:dec_0a0a0a0a0a0a",
          "life:obs_000000000002",
        ])}`,
      })
    );
    expect(answer).toMatchObject({
      text: `Four things.\n${fenced("items", ["life:fix:signed-out/line", `life:move:${lawyer.id}/obs_000000000002`, `life:${lawyer.id}`])}`.trim(),
    });
  } finally {
    open.mockRestore();
    book.mockRestore();
  }
});

// An agent's reply enters the main session as data: an act still takes `said` from his words of this ask alone.
test("a question to an agent returns its reply as data; an act refuses `said` taken from that reply", async () => {
  const plumber = register(t.agentService, {
    brief: "Test plumber agent",
    folder: t.dir,
    runtime: "claude",
  });
  if (!ownAssignmentOf(t.agentService.db, plumber)) {
    openAssignment(t.agentService, plumber, { openedBy: "owner" });
  }
  const place = ownAssignmentOf(t.agentService.db, plumber) ?? "";
  await asked("Where are we with the plumber?", async (r) => {
    const id = main()?.id ?? "";
    const asking = callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
      agent: plumber,
      kind: "question",
      said: "Where are we with the plumber",
    });
    await flush();
    const question =
      t.agentService.db
        .query<{ event_id: string }, [string]>(
          "select event_id from event where assignment_id = ? and name = 'main_question'"
        )
        .get(place)?.event_id ?? "";
    expect(
      await callRegisteredAgentTool(plumber, "read_assignment_question", {
        question,
      })
    ).toContain("Where are we with the plumber");
    await callRegisteredAgentTool(plumber, "answer_assignment_question", {
      question,
      text: "The plumber comes on Tuesday at nine.",
    });
    expect(await asking).toContain("The plumber comes on Tuesday at nine.");
    expect(
      await callRegisteredAgentTool(id, "save_owner_words_to_memory", {
        said: "The plumber comes on Tuesday at nine",
      })
    ).toContain("must be his own words of this ask");
    t.fake.hear(r, { kind: "words", text: "Tuesday at nine." });
  });
});

test("a leading 👀 in the session's text stays words: 👀 is code's alone, for work handed on", async () => {
  const { answer, lines } = await asked("Find me a plumber", (r) => {
    t.fake.hear(r, { kind: "words", text: "👀 On it." });
  });
  expect(lines.some((l) => l.kind === "reaction")).toBe(false);
  expect(answer).toMatchObject({ kind: "reply", text: "👀 On it." });
  expect(answer).not.toHaveProperty("reaction");
});

// Regression main-session-direct-answer (8 Dec 2026): "what time is checkout today?" was answered "most likely noon, ask
// the front agent service" from one unit, with no source. A one-fact answer leads as a heading, is looked for on the web before any
// hedge, and links its source.
test("a question with one short answer: the answer alone as a heading, then why, then its source; the web before a hedge", () => {
  const brief = readMainBrief();
  expect(brief).toContain('as a heading ("# 12:00")');
  expect(brief).toContain("then the web for a public fact");
  expect(brief).toContain("or the web page it was read on");
});
