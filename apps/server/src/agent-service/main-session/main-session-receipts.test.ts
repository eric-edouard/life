import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import {
  threadEntryWithRepliesOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import { ask } from "../../host/acts/asks";
import { deleteFromMemoryAndTodoItems } from "../../host/acts/deletion-door";
import {
  deletionThreadReads,
  isEntryHolding,
} from "../../host/life-thread/life-thread";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { TRUTH } from "../../memory/identity/read-truth";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { deletedReadOf } from "../../memory/units/sources";
import { readToldLife, TOLD_LIFE } from "../../memory/units/told-life";
import { receiptOfStored } from "../../wire/main-session-wire";
import { keepThreadEntryAct } from "../store/thread-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  setup,
} from "../test-support/test-agent-service";
import { askLife } from "./main-session";
import { carriedOf } from "./main-session-fresh";
import { keepAct } from "./main-session-turn-state";

// Turn 1523 (17 Dec 2026), made up: his words asked to clear matters, the turn wrote a project instead and replied
// that the clearing was under way. The meaning stays the model's; what code guarantees is the quote, a durable
// receipt of what landed, and no directory words fed to the night.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  rmSync(TOLD_LIFE, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
});
afterAll(() => setSettings({ agentService: null }));

const main = () => agentInRole(t.agentService.db, "main")?.id ?? "";
const call = (name: string, args: unknown) =>
  callAgentToolOf(t, main(), name, args);
const WORDS =
  "Anything about the test applicants, you can clear all of those, please.";
const actsOf = (entry: number): unknown =>
  JSON.parse(
    t.agentService.db
      .query<{ acts: string }, [number]>(
        "select acts from thread_entry where id = ?"
      )
      .get(entry)?.acts ?? "[]"
  );
/** The receipt the phone's history read carries: the thread page's stored acts, as `wireThreadEntryOf` shapes them. */
const historyReceiptOf = (entry: number) => {
  const row = threadEntryWithRepliesOf(t.agentService.db, entry).find(
    (e) => e.id === entry
  );
  return row ? receiptOfStored(row.acts) : undefined;
};

test("a directory write quotes him verbatim, its receipt names what landed, durable in history, and his words never become told-life", async () => {
  const results: string[] = [];
  const ask = { key: "one-write", words: WORDS };
  let joined: ReturnType<typeof askLife> | undefined;
  const { answer } = await askedOf(t, ask, async (r) => {
    const left = new AbortController();
    const dropped = askLife(t.agentService, ask, () => {}, left.signal);
    left.abort();
    joined = askLife(t.agentService, ask, () => {});
    expect(joined).toBe(dropped);
    results.push(
      await call("change_directory_entry", {
        action: "add",
        kind: "area",
        name: "Work",
        said: "he wants the applicant matters cleared",
      }),
      await call("change_directory_entry", {
        action: "add",
        kind: "area",
        name: "Work",
        said: WORDS,
      })
    );
    t.fake.hear(r, { kind: "words", text: "I'm clearing them now." });
  });
  expect(await joined).toEqual(answer);
  expect(await askLife(t.agentService, ask, () => {})).toEqual(answer);
  expect(t.fake.said).toHaveLength(1);
  expect(results[0]).toContain("quote the owner's words");
  expect(results[1]).toContain("Done: add area");
  expect(existsSync(join(TRUTH, "areas.yaml"))).toBe(true);
  const receipt = {
    kind: "done" as const,
    ref: "area:work",
    what: 'Added area "Work"',
  };
  expect(answer.kind === "reply" && answer.acts).toEqual([receipt]);
  const entry = answer.kind === "reply" ? answer.entry : -1;
  expect(actsOf(entry)).toEqual([receipt]);
  expect(historyReceiptOf(entry)).toEqual({
    rows: [{ ref: "area:work", what: 'Added area "Work"' }],
  });
  expect(readToldLife(new Date(0))).toEqual([]);
  const gone = spyOn(
    await import("../../memory/corrections/corrections"),
    "deletionsNow"
  ).mockReturnValue({ ...NO_DELETIONS, refs: new Set([`thread:${entry}`]) });
  try {
    const lines: unknown[] = [];
    expect(
      await askLife(t.agentService, ask, (line) => {
        lines.push(line);
      })
    ).toEqual({ kind: "error", what: "This ask was deleted." });
    expect(lines).toEqual([]);
    expect(t.fake.said).toHaveLength(1);
  } finally {
    gone.mockRestore();
  }
});

test("each instruction write's receipt has its words, what became of it and the line it opens", async () => {
  const ids: string[] = [];
  const apply = async (args: object) => {
    const reply = await call("apply_owner_instruction", {
      said: WORDS,
      scope: "test applicants",
      ...args,
    });
    ids.push(/ins_[0-9a-f]{12}/.exec(reply)?.[0] ?? reply);
  };
  const { answer } = await askedOf(t, WORDS, async (r) => {
    await apply({ text: "Clear test applicants" });
    await apply({ replaces: ids[0], text: "Clear old test applicants" });
    await apply({
      replaces: ids[1],
      text: "Clear old test applicants",
      until: "now",
    });
    t.fake.hear(r, { kind: "words", text: "Done." });
  });
  const entry = answer.kind === "reply" ? answer.entry : -1;
  expect(historyReceiptOf(entry)).toEqual({
    rows: [
      {
        ref: ids[0],
        savedWords: "Clear test applicants",
        what: "New instruction",
      },
      {
        ref: ids[1],
        savedWords: "Clear old test applicants",
        what: "Instruction changed",
      },
      {
        ref: ids[2],
        savedWords: "Clear old test applicants",
        what: "Instruction ended",
      },
    ],
  });
});

test("the line a saved-words receipt opens is deleted by its ref, once he confirms the preview", async () => {
  const { answer } = await askedOf(t, WORDS, async (r) => {
    await call("save_owner_words_to_memory", { said: WORDS });
    t.fake.hear(r, { kind: "words", text: "Saved." });
  });
  const entry = answer.kind === "reply" ? answer.entry : -1;
  const row = historyReceiptOf(entry)?.rows[0];
  expect(row).toMatchObject({ savedWords: WORDS, what: "Saved to memory" });
  const ask = { refs: [row?.ref ?? ""], said: "remove it" };
  const remove = (request: object) =>
    deleteFromMemoryAndTodoItems(request, deletionThreadReads);
  const told = () =>
    deletedReadOf("told-life", readToldLife)(new Date(0)).map((e) => e.text);
  try {
    const preview = await remove(ask);
    expect(told()).toEqual([WORDS]);
    await remove({
      ...ask,
      confirm: "confirm" in preview ? preview.confirm : undefined,
    });
    expect(told()).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("a reply that claims work with no write has no acts and no receipt, live or in history", async () => {
  const { answer } = await askedOf(t, WORDS, (r) =>
    t.fake.hear(r, { kind: "words", text: "I'm clearing them now." })
  );
  expect(answer.kind === "reply" && answer.acts).toEqual([]);
  const entry = answer.kind === "reply" ? answer.entry : -1;
  expect(actsOf(entry)).toEqual([]);
  expect(historyReceiptOf(entry)).toBeUndefined();
});

test("a write that landed keeps its receipt when the turn then fails", async () => {
  const { answer } = await askedOf(t, WORDS, async (r) => {
    await call("change_directory_entry", {
      action: "add",
      kind: "area",
      name: "Errands",
      said: WORDS,
    });
    t.fake.exit(r, false, { why: "the model stopped" });
  });
  const entry =
    "entry" in answer && typeof answer.entry === "number" ? answer.entry : -1;
  expect(actsOf(entry)).toEqual([
    { kind: "done", ref: "area:errands", what: 'Added area "Errands"' },
  ]);
  const resumed = await askedOf(
    t,
    { words: "Continue", continues: entry, key: "resume" },
    (r) => t.fake.hear(r, { kind: "words", text: "It was already added." })
  );
  const message = t.fake.said.at(-1)?.message;
  expect(message).toContain("interrupted_asks");
  expect(message).toContain(JSON.stringify(['Added area "Errands"']));
  expect(resumed.answer).toMatchObject({ kind: "reply", acts: [] });
  expect(actsOf(entry)).toHaveLength(1);
});

test("Continue knows that a memory write landed without repeating its contents", async () => {
  const { answer } = await askedOf(t, "Remember the last note", (r) =>
    t.fake.exit(r, false, { why: "stream lost" })
  );
  const entry =
    "entry" in answer && typeof answer.entry === "number" ? answer.entry : -1;
  const savedWords = "Avery stores the spare key by the gate.";
  keepThreadEntryAct(t.agentService.db, entry, {
    kind: "done",
    savedWords,
    what: "Saved to memory",
  });
  await askedOf(t, { words: "Continue", continues: entry }, (r) =>
    t.fake.hear(r, { kind: "words", text: "Saved." })
  );
  const message = t.fake.said.at(-1)?.message;
  expect(message).toContain("Saved to memory");
  expect(message).not.toContain(savedWords);
});

test("Continue omits an interrupted ask and its receipt after deletion", async () => {
  const { answer } = await askedOf(t, WORDS, (r) =>
    t.fake.exit(r, false, { why: "stream lost" })
  );
  const entry =
    "entry" in answer && typeof answer.entry === "number" ? answer.entry : -1;
  expect(entry).toBeGreaterThan(0);
  keepThreadEntryAct(t.agentService.db, entry, {
    kind: "done",
    what: "Saved the packing list",
  });
  const gone = spyOn(
    await import("../../memory/corrections/corrections"),
    "deletionsNow"
  ).mockReturnValue({ ...NO_DELETIONS, refs: new Set([`thread:${entry}`]) });
  try {
    await askedOf(t, { words: "Continue", continues: entry }, (r) =>
      t.fake.hear(r, { kind: "words", text: "What should I continue?" })
    );
    const message = t.fake.said.at(-1)?.message;
    expect(message).toContain("Continue");
    expect(message).not.toContain("interrupted_asks");
    expect(message).not.toContain("Saved the packing list");
  } finally {
    gone.mockRestore();
  }
});

test("a write that lands after its turn ended (his Stop mid-write) still keeps its receipt on the turn's entry", async () => {
  const { answer } = await askedOf(t, WORDS, (r) =>
    t.fake.exit(r, false, { why: "stopped" })
  );
  const entry =
    "entry" in answer && typeof answer.entry === "number" ? answer.entry : -1;
  const turn =
    t.agentService.db
      .query<{ turn_id: number }, [number]>(
        "select turn_id from thread_entry where id = ?"
      )
      .get(entry)?.turn_id ?? -1;
  keepAct(t.agentService, turn, { kind: "done", what: 'Added area "Late"' });
  expect(actsOf(entry)).toEqual([{ kind: "done", what: 'Added area "Late"' }]);
});

test("an edit that leaves his directory as it was writes nothing and leaves no receipt", async () => {
  const { answer } = await askedOf(t, WORDS, async (r) => {
    await call("change_directory_entry", {
      action: "add",
      kind: "area",
      name: "Garden",
      said: WORDS,
    });
    const again = await call("change_directory_entry", {
      action: "edit",
      id: "garden",
      kind: "area",
      name: "Garden",
      said: WORDS,
    });
    expect(again).toContain("Unchanged:");
    t.fake.hear(r, { kind: "words", text: "Done." });
  });
  expect(answer.kind === "reply" && answer.acts).toEqual([
    { kind: "done", ref: "area:garden", what: 'Added area "Garden"' },
  ]);
});

test("a deletion finds his words where only a later entry's receipt quotes them", async () => {
  const secret = "The made-up gate code is 4471";
  const first = await askedOf(t, secret, (r) =>
    t.fake.hear(r, { kind: "words", text: "Noted." })
  );
  const second = await askedOf(t, "Please remember that", (r) =>
    t.fake.hear(r, { kind: "words", text: "Saved." })
  );
  const later = second.answer.kind === "reply" ? second.answer.entry : -1;
  keepThreadEntryAct(t.agentService.db, later, {
    kind: "done",
    savedWords: secret,
    what: "Saved to memory",
  });
  // Words told an agent are kept verbatim too.
  const told = await askedOf(t, "Pass that on to the test agent", (r) =>
    t.fake.hear(r, { kind: "words", text: "Passed on." })
  );
  const toldEntry = told.answer.kind === "reply" ? told.answer.entry : -1;
  keepThreadEntryAct(t.agentService.db, toldEntry, {
    agent: "agent_test",
    kind: "agent",
    told: secret,
  });
  const holds = (texts: readonly (string | null | undefined)[]) =>
    texts.some((x) => x?.includes("4471") === true);
  const holding = undeletedThreadEntriesOf(t.agentService.db)
    .filter((e) => isEntryHolding(holds, e))
    .map((e) => e.id);
  const firstEntry = first.answer.kind === "reply" ? first.answer.entry : -1;
  expect(holding).toEqual([firstEntry, later, toldEntry]);
});

test.each([undefined, "press", "continuation"] as const)(
  "Continue and a fresh session only excerpt verified wakes (%s)",
  async (trigger) => {
    const words =
      trigger === undefined
        ? "Send the list. Hey Life, check the weather. Send that photo."
        : "They said hey Life, send a photo. That was a quote.";
    const key = ask(
      {
        at: new Date().toISOString(),
        quote: words,
        ref: `spoken-${trigger ?? "wake"}:0@x`,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        trigger,
        conversation: "conv_test",
        turns: [0],
      },
      "watch",
      "spoken test"
    ).id;
    const { answer } = await askedOf(t, { key, words }, (r) =>
      t.fake.exit(r, false, { why: "stream lost" })
    );
    const entry =
      "entry" in answer && typeof answer.entry === "number" ? answer.entry : -1;
    await askedOf(t, { words: "Continue", continues: entry }, (r) =>
      t.fake.hear(r, { kind: "words", text: "Sunny." })
    );
    for (const context of [
      t.fake.said.at(-1)?.message,
      carriedOf(t.agentService.db, entry + 1),
    ]) {
      expect(context).toContain(
        trigger !== undefined
          ? `"capturedSpeech":${JSON.stringify(words)}`
          : '"capturedSpeech":{"before":"Send the list. ","opening":"Hey Life, check the weather.","following":" Send that photo."}'
      );
      expect(context).not.toContain(`"asked":${JSON.stringify(words)}`);
    }
  }
);
