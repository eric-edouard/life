import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { rulesOf } from "../assignments/agent-packet";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  ahead,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { askLife, keepMainSession } from "./main-session";
import { carriedOf } from "./main-session-fresh";

// One native conversation behind Ask Life (the owner's word of 17 Dec 2026): no size and no idle time resets it; only a
// session that can't be trusted is replaced, and the fresh one is told what was said. Every case runs with requests-only
// mode on, then off. Made-up words.

const HOURS_AWAY = 30 * 60 * 60 * 1000;

let t: TestAgentService;
const open = (isRequestsOnly: boolean): void => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      ...(isRequestsOnly ? { requestedWorkSince: ahead(0) } : {}),
    },
  });
  t = setup();
  t.agentService.runtimes = { claude: t.fake.runtime };
};
beforeEach(() => rmSync(CORRECTIONS, { force: true }));
afterAll(() => {
  setSettings({ agentService: null });
  rmSync(CORRECTIONS, { force: true });
});

/** His ask, answered `text` on `context` tokens: what its session was given. */
const asked = async (words: string, text = "Ok.", context = 20) => {
  const answered = askLife(t.agentService, { words }, () => undefined);
  await flush();
  const said = t.fake.said.at(-1);
  t.fake.hear(said?.ref ?? "", { kind: "words", text });
  t.fake.exit(said?.ref ?? "", true, {
    usage: {
      contextFirst: 10,
      contextLast: context,
      tokensCached: 0,
      tokensIn: 1,
      tokensOut: 1,
    },
  });
  await answered;
  advance(1000);
  return { message: said?.message ?? "", ref: said?.ref, rules: said?.rules };
};

const deleted = (refs: string[]): void =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: ahead(0),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "a".repeat(16),
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

const CARRIED = "This session is new.";

describe.each([
  ["requests-only", true],
  ["every wake", false],
] as const)("one native conversation (%s)", (_mode, isRequestsOnly) => {
  beforeEach(() => open(isRequestsOnly));

  it("ask-life-reset-by-size, main-session-fresh-loses-his-talk: across a long conversation and days away, his next ask goes on in the same session, told nothing twice", async () => {
    const first = await asked(
      "The supplier deadline is Friday",
      "Noted.",
      90_000
    );
    advance(HOURS_AWAY);
    const later = await asked("Which supplier?", "Alder.", 290_000);
    advance(HOURS_AWAY);
    const last = await asked("And the deadline?");
    expect([later.ref, last.ref]).toEqual([first.ref, first.ref]);
    expect(later.message).not.toContain(CARRIED);
    expect(last.message).not.toContain(CARRIED);
    expect(t.fake.stopped).toEqual([]);
  });

  it("his presence prepares the provider however large the session is", async () => {
    await asked("Hello", "Hi.", 290_000);
    advance(HOURS_AWAY);
    const before = t.fake.interactiveChecks;
    await keepMainSession(t.agentService);
    expect(t.fake.interactiveChecks).toBe(before + 1);
  });

  it("main-session-reset-by-brief-edit: a session opened on an older brief goes on, given the brief as it is now", async () => {
    const first = await asked("Find the invoice");
    seeding(t.agentService.db).run(
      "update session set rules_digest = 'obsolete'"
    );
    const next = await asked("Continue");
    expect(next.ref).toBe(first.ref);
    expect(next.rules).toBe(
      rulesOf({ brief: "", id: "main", role: "main" }, true)
    );
    expect(next.message).not.toContain(CARRIED);
    expect(t.fake.stopped).toEqual([]);
  });

  it("a fresh session is told the newest exchanges whole, their visuals by ref alone, and older ones as his words within a bound", async () => {
    const visual = `Here it is.\n\n\`\`\`life:visual\n${JSON.stringify({ fallback: "Sales by month", html: "<p>made-up chart</p>", title: "Sales" })}\n\`\`\`\n\nThat is all.`;
    for (let i = 0; i < 60; i += 1) {
      await asked(`Ask ${i} ${"y".repeat(200)}`, "Older answer.");
    }
    for (let i = 0; i < 11; i += 1) {
      await asked(`Recent ${i}`, "Recent answer.");
    }
    await asked("Show me the sales", visual);
    const id =
      t.agentService.db
        .query<{ id: number }, []>("select max(id) as id from thread_entry")
        .get()?.id ?? 0;
    const carried = carriedOf(t.agentService.db, id + 1);
    expect(carried).toContain("Here it is.");
    expect(carried).toContain("That is all.");
    expect(carried).toContain(`life:visual:${id}`);
    expect(carried).not.toContain("made-up chart");
    expect(carried).not.toContain('"files":null');
    expect(carried.match(/Recent answer\./g)).toHaveLength(11);
    expect(carried).not.toContain("Older answer.");
    expect(carried).toContain("Ask 59 ");
    expect(carried).not.toContain("Ask 20 ");
  });

  it("ask-life-fresh-loses-corrections: a correction far past the last exchanges is still told to a fresh session, whole and in order", async () => {
    await asked("The supplier deadline is Friday, never Monday", "Noted.");
    for (let i = 0; i < 20; i += 1) {
      await asked(`Small thing ${i}`, "x".repeat(4000));
    }
    const entry =
      t.agentService.db
        .query<{ id: number }, []>("select max(id) as id from thread_entry")
        .get()?.id ?? 0;
    const carried = carriedOf(t.agentService.db, entry + 1);
    const at = (words: string): number => carried.indexOf(words);
    expect(at("The supplier deadline is Friday, never Monday")).toBeGreaterThan(
      0
    );
    expect(at("Small thing 19")).toBeGreaterThan(
      at("The supplier deadline is Friday, never Monday")
    );
    expect(carried.length).toBeLessThan(52_000);
  });

  it("an agent's old long post never crowds out his older words", async () => {
    await asked("The supplier deadline is Friday, never Monday", "Noted.");
    await asked("Ask Alder to compare them", "On it.");
    const { db } = t.agentService;
    seeding(db).run(
      "update thread_entry set words = null, answer = ? where id = (select max(id) from thread_entry)",
      ["y".repeat(5000)]
    );
    for (let i = 0; i < 12; i += 1) {
      await asked(`Small thing ${i}`, "Done.");
    }
    const carried = carriedOf(db, Number.MAX_SAFE_INTEGER);
    expect(carried).toContain("The supplier deadline is Friday, never Monday");
    expect(carried).not.toContain("yyy");
  });

  it("deleted words stay out: a session that began before his deletion is replaced, and the fresh one is not told them", async () => {
    const first = await asked("My locker code is at the gym", "Kept.");
    const entry =
      t.agentService.db
        .query<{ id: number }, []>("select id from thread_entry")
        .get()?.id ?? 0;
    await asked("The meeting is at noon");
    advance(1000);
    deleted([`thread:${entry}`]);
    advance(1000);
    const fresh = await asked("What did I say?");
    expect(fresh.ref).not.toBe(first.ref);
    expect(t.fake.stopped).toContain(first.ref ?? "");
    expect(fresh.message).toContain("The meeting is at noon");
    expect(fresh.message).not.toContain("locker");
    // The fresh one began after his deletion: it goes on.
    expect((await asked("Thanks")).ref).toBe(fresh.ref);
  });

  it("a session past its model's window that its runtime could not compact is not resumed: the next ask starts a fresh one", async () => {
    const first = await asked("Compare the offers");
    const failing = askLife(
      t.agentService,
      { words: "And now?" },
      () => undefined
    );
    await flush();
    t.fake.exit(first.ref ?? "", false, {
      isContextFull: true,
      why: "the conversation is too long",
    });
    await failing;
    advance(1000);
    const fresh = await asked("Try again");
    expect(fresh.ref).not.toBe(first.ref);
    expect(fresh.message).toContain('"asked":"Compare the offers"');
  });
});
