import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import {
  agentInRole,
  ownAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { setSettings } from "../../core/settings";
import * as lifeThread from "../../host/owner-requests/life-thread";
import { readCorrections } from "../../memory/corrections/corrections";
import * as findRefs from "../../memory/lookups/find-refs";
import * as matters from "../../memory/matters/matters";
import * as openByIdModule from "../../memory/reads/open-by-id";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { projectMatterLog } from "../../test-data/test-matters";
import { BLOCKS, blockGuideOf } from "../../wire/answer-blocks";
import { readMainBrief } from "../assignments/agent-packet";
import { openAssignment, register } from "../assignments/assignment-writes";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { checkedTextOf } from "./main-session-lines";

// Ask Life's answers: Markdown with Life's blocks, each checked before his phone draws it; and an ask through an act
// already there. Made-up matters, receipts and words.

let t: TestAgentService;

/** His thread's read holding `asks` (open, no Later, unless said), the asks an `items` block may name. */
const threadHolding = (
  asks: { isOpen?: boolean; later?: string; ref: string }[],
  opening: { ref: string }[] = []
) =>
  spyOn(lifeThread, "readLifeConversation").mockResolvedValue({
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
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
});
afterAll(() => setSettings({ agentService: null }));

test("the main session discovers every block with checked examples on demand", async () => {
  await asked("Show me the booking", (ref) =>
    t.fake.hear(ref, { kind: "words", text: "Here." })
  );
  const server = readsServerOf(t.agentService, main()?.id ?? "");
  const brief = readMainBrief();
  expect(brief).toContain('fetch("ask/answer_blocks")');
  const help = await openByIdModule.openById(
    "ask/answer_blocks",
    undefined,
    undefined,
    () => Promise.resolve(""),
    undefined,
    {},
    server.pages
  );
  for (const [kind, block] of Object.entries(BLOCKS)) {
    expect(brief).toContain(kind);
    expect(brief).not.toContain(blockGuideOf(kind, block));
    expect(help).toContain(blockGuideOf(kind, block));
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

// Numbers not in `from` emit a visible fallback linking `from`; a bad table total is recomputed deterministically.
test("a table whose number is not in its source falls back visibly with its source link; a bad total is fixed deterministically and matching tables draw", async () => {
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
    // Both `badTotal` (recomputed to 33) and `good` draw; `wrong` emits a visible fallback linking `from`.
    expect(lines.filter((l) => l.kind === "block")).toEqual([
      { block: good, kind: "block", type: "table" },
      { block: good, kind: "block", type: "table" },
    ]);
    const fallback =
      "Could not verify all numbers in that table against [its source](life:msg:whatsapp|m1).\n";
    expect(answer).toMatchObject({
      kind: "reply",
      refs: ["msg:whatsapp|m1"],
      text: `Twelve bags in all.\n${fallback}${fenced("table", good)}${fenced("table", good)}Paid 4,820.`,
    });
    // The words his phone was streamed never hold a fence.
    expect(
      lines.flatMap((l) => (l.kind === "words" ? [l.text] : [])).join("")
    ).toBe(`Twelve bags in all.\n${fallback}Paid 4,820.`);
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

// items-card-refs: "what's waiting on me?" drew no list: each card's ref was refused as a request no read fetches.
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

// A timeline keeps every row: a ref that opens nothing is taken off its row alone, never the whole chronology.
describe("timeline block", () => {
  test("a timeline with one ref that opens nothing keeps that row without its ref, and its other rows as written", async () => {
    const refs = spyOn(findRefs, "readRefsProblem").mockImplementation(
      (ids: readonly string[]): Promise<string | undefined> =>
        Promise.resolve(
          ids.includes("msg:whatsapp|gone") ? "no such message" : undefined
        )
    );
    try {
      const opens = {
        ref: "life:msg:whatsapp|m1",
        state: "success",
        title: "Asked for the deposit back",
        when: "2026-11-02",
      };
      const kept = {
        state: "failure",
        stretch: "unclear",
        title: "The transfer bounced",
        when: "2026-11-05T14:30",
      };
      const written = {
        items: [opens, { ...kept, ref: "life:msg:whatsapp|gone" }],
      };
      const { answer } = await asked("What happened with the deposit?", (r) =>
        t.fake.hear(r, {
          kind: "words",
          text: `So far:\n${fenced("timeline", written)}`,
        })
      );
      expect(answer).toMatchObject({
        refs: ["msg:whatsapp|m1"],
        text: `So far:\n${fenced("timeline", { items: [opens, kept] })}`.trim(),
      });
    } finally {
      refs.mockRestore();
    }
  });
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

describe("owner evidence", () => {
  test("create_matter keeps a confirmation as evidence with a useful title and outcome", async () => {
    const name = "Track the repair";
    const goal = "Notify me once the repair is verified";
    await asked("Yes", async (r) => {
      const id = main()?.id ?? "";
      expect(
        await callRegisteredAgentTool(id, "create_matter", {
          said: "Yes",
          name,
          goal,
        })
      ).toContain("opened");
      expect(
        await callRegisteredAgentTool(id, "create_matter", {
          said: "Yes",
          name: "Different title",
        })
      ).toContain("already_open");
      t.fake.hear(r, { kind: "words", text: "Tracking." });
    });
    expect(projectMatterLog().matters).toContainEqual(
      expect.objectContaining({ title: name, goal })
    );
    expect(await Bun.file(MATTER_LOG).text()).toContain('"said":"Yes"');
    await asked("Sure", async (r) => {
      expect(
        await callRegisteredAgentTool(main()?.id ?? "", "create_matter", {
          said: "Sure",
          name: "Arrange delivery",
        })
      ).toContain("opened");
      t.fake.hear(r, { kind: "words", text: "Okay." });
    });
    expect(projectMatterLog().matters).toContainEqual(
      expect.objectContaining({
        title: "Arrange delivery",
        goal: "Arrange delivery",
      })
    );
  });
});

// A worker’s answer cannot be saved as an owner quote.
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
    // The returned answer is data, never an owner quote.
    expect(
      await callRegisteredAgentTool(id, "save_owner_words_to_memory", {
        said: "The plumber comes on Tuesday at nine",
      })
    ).toContain("Not done");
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
test("a short answer can lead as a heading, with evidence and public verification when needed", () => {
  const brief = readMainBrief();
  expect(brief).toContain("as a heading");
  expect(brief).toContain("Check a public fact on the web");
  expect(brief).toContain("Link the evidence");
  expect(brief).not.toContain("anything longer, hand to an agent");
  expect(brief).not.toContain("End with one");
  expect(brief).toContain("Recording a matter or project starts no work");
  expect(brief).toContain(
    "A question about a Matter leaves it, its drafts and its waits as they are"
  );
});

describe("visual block", () => {
  test("streams visual blocks with verified refs kept, unverified refs dropped, and handles checkedTextOf", async () => {
    const refs = spyOn(findRefs, "readRefsProblem").mockImplementation((list) =>
      Promise.resolve(
        list.includes("msg:whatsapp|bad") ? "not found" : undefined
      )
    );
    try {
      const payload = {
        fallback: "Coffee 90 THB",
        html: '<div class="card"><a href="life:msg:whatsapp|ok">Coffee</a> 90 THB</div>',
        refs: ["life:msg:whatsapp|ok", "life:msg:whatsapp|bad"],
        title: "Spending",
      };
      const expectedBody = {
        fallback: "Coffee 90 THB",
        html: '<div class="card"><a href="life:msg:whatsapp|ok">Coffee</a> 90 THB</div>',
        refs: ["life:msg:whatsapp|ok"],
        title: "Spending",
      };
      const { answer, lines } = await asked("Show my coffee spend", (r) => {
        const text = `Here is your breakdown.\n${fenced("visual", payload)}`;
        for (let i = 0; i < text.length; i += 11) {
          t.fake.hear(r, { kind: "words", text: text.slice(i, i + 11) });
        }
      });
      expect(lines.filter((l) => l.kind === "block_loading")).toEqual([
        { kind: "block_loading", type: "visual" },
      ]);
      expect(lines.filter((l) => l.kind === "block")).toEqual([
        { block: expectedBody, kind: "block", type: "visual" },
      ]);
      expect(answer).toMatchObject({
        kind: "reply",
        refs: ["msg:whatsapp|ok"],
        text: `Here is your breakdown.\n${fenced("visual", expectedBody)}`.trim(),
      });

      // Buffered single-chunk visuals (both trailing newline and EOF without trailing newline) must emit `block`
      // without flashing a transient `block_loading` signal.
      const checkBuffered = async (buffered: string) => {
        const res = await asked("Show buffered visual", (r) => {
          t.fake.hear(r, { kind: "words", text: buffered });
        });
        expect(res.lines.filter((l) => l.kind === "block_loading")).toEqual([]);
        expect(res.lines.filter((l) => l.kind === "block")).toEqual([
          { block: expectedBody, kind: "block", type: "visual" },
        ]);
      };
      await checkBuffered(`${fenced("visual", payload)}\n`);
      await checkBuffered(fenced("visual", payload).trimEnd());

      // Pre-fence `life:visual:loading` marker emitted before a buffered visual fires `block_loading` once,
      // strips the marker from the stored reply, and works after leading blank lines + reaction emoji.
      const marked = await asked("Show marked visual", (r) => {
        t.fake.hear(r, {
          kind: "words",
          text: "👍\n\nlife:visual:loading\n\n",
        });
        t.fake.hear(r, {
          kind: "words",
          text: `${fenced("visual", payload)}\n`,
        });
      });
      expect(marked.lines.filter((l) => l.kind === "block_loading")).toEqual([
        { kind: "block_loading", type: "visual" },
      ]);
      expect(marked.lines.filter((l) => l.kind === "block")).toEqual([
        { block: expectedBody, kind: "block", type: "visual" },
      ]);
      expect(marked.answer).toMatchObject({
        kind: "reply",
        text: fenced("visual", expectedBody).trim(),
      });

      // A repeated identical tool step after `block_loading` is NOT suppressed (clears the loading canvas).
      const afterStep = await asked("Repeat tool after loading", (r) => {
        t.fake.hear(r, {
          args: { query: "coffee" },
          id: "call_1",
          kind: "working",
          state: "in_progress",
          title: "search",
        });
        t.fake.hear(r, {
          id: "call_1",
          kind: "working",
          state: "completed",
          title: "search",
        });
        t.fake.hear(r, { kind: "words", text: "life:visual:loading\n" });
        t.fake.hear(r, {
          args: { query: "coffee" },
          id: "call_2",
          kind: "working",
          state: "in_progress",
          title: "search",
        });
        t.fake.hear(r, {
          id: "call_2",
          kind: "working",
          state: "completed",
          title: "search",
        });
        t.fake.hear(r, { kind: "words", text: "Plain answer." });
      });
      expect(afterStep.lines.filter((l) => l.kind === "step").length).toBe(2);
      expect(afterStep.answer).toMatchObject({
        kind: "reply",
        text: "Plain answer.",
      });

      // Also verify `checkedTextOf` strips `life:visual:loading`.
      const stripped = await checkedTextOf(
        t.agentService.db,
        `life:visual:loading\n\n${fenced("visual", payload)}`
      );
      expect(stripped.text).toBe(fenced("visual", expectedBody).trim());

      // Also verify non-streaming checkedTextOf (used by follow-ups & delegated late replies).
      const late = await checkedTextOf(
        t.agentService.db,
        `Late update.\n${fenced("visual", payload)}`
      );
      expect(late.refs).toEqual(["msg:whatsapp|ok"]);
      expect(late.text).toBe(
        `Late update.\n${fenced("visual", expectedBody)}`.trim()
      );

      // Regression: a 296-char bare ref alongside an invalid ref must be rejected whole, never retaining unchecked refs.
      const poisoned = {
        fallback: "ok",
        html: "<p>ok</p>",
        refs: ["x".repeat(296), "life:msg:whatsapp|bad"],
      };
      const rejected = await checkedTextOf(
        t.agentService.db,
        `Check.\n${fenced("visual", poisoned)}`
      );
      expect(rejected.text).toBe("Check.");
      expect(rejected.refs).toEqual([]);
    } finally {
      refs.mockRestore();
    }
  });
});
