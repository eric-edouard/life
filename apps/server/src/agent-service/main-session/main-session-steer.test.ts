import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { AGENT_SERVICE_MAIN_TOLD } from "../../core/paths";
import { setSettings } from "../../core/settings";
import * as corrections from "../../memory/corrections/corrections";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  flush,
  reply,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { answerFollowUp } from "./follow-up-answers";
import { askLife, stopMainSession, storedAnswerOf } from "./main-session";
import {
  hisWordsEntryOf,
  hisWordsIn,
  isSpokenWords,
} from "./main-session-turn-state";
import { STOPPED } from "./main-turn-end";
import { askEntryOf, openEntry } from "./thread-entries";

// Steering (Nod's, 3 Dec 2026; every ask, his ruling of 4 Dec 2026): his ask while the main session's turn opens or runs
// goes into that turn; only a runtime that refuses it makes it wait. Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
});
afterAll(() => setSettings({ agentService: null }));

/** The steered message: Nod's wrapper sentence, then his words. */
const STEERED =
  /^Test sent this while you were working\..*"Tuesday, not Monday"/s;

test("an ask while one runs goes into its turn (steered, his words of it now the turn's), no mark on it; the answer is on it", async () => {
  const first = askLife(
    t.agentService,
    { words: "Book the plumber" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  const queued: MainSessionLine[] = [];
  const second = askLife(
    t.agentService,
    { words: "Tuesday, not Monday" },
    (l) => {
      queued.push(l);
    }
  );
  await flush();
  expect(queued).toEqual([
    { kind: "status", state: "received" },
    { entry: 2, kind: "thinking" },
  ]);
  expect(t.fake.steered as unknown).toEqual([
    { ref, text: expect.stringMatching(STEERED) as unknown },
  ]);
  t.fake.hear(ref, { kind: "words", text: "Booked for Tuesday." });
  t.fake.exit(ref);
  expect(await first).toMatchObject({
    kind: "reply",
    replyEntry: 2,
    text: "",
  });
  const steered = await second;
  expect(steered).toMatchObject({
    entry: 2,
    kind: "reply",
    text: "Booked for Tuesday.",
  });
  expect(steered).not.toHaveProperty("reaction");
  expect(t.fake.said).toHaveLength(1);
});

test("a steer says when no question is open any more, and one open again after it is told on the next ask", async () => {
  const { db } = t.agentService;
  const add = (words: string, answer: string, key: string | null) =>
    seeding(db).run(
      "insert into thread_entry (asked_at, words, answer, ask_key) values ('2026-12-24T08:00:00.000Z', ?, ?, ?)",
      [words, answer, key]
    );
  add(
    "Plan Saturday",
    'Train or car?\n\n```life:question\n{"answers":["Train","Car"]}\n```\n',
    null
  );
  const first = askLife(
    t.agentService,
    { words: "Book the plumber" },
    () => undefined
  );
  await flush();
  const { message = "", ref = "" } = t.fake.said[0] ?? {};
  expect(message).toContain("Train or car?");
  const tap = "00000000-0000-4000-8000-000000000001";
  add("Train", "", tap);
  const second = askLife(
    t.agentService,
    { words: "Tuesday, not Monday" },
    () => undefined
  );
  await flush();
  expect(t.fake.steered[0]?.text).toContain('{"noLongerListed":["1"]}');
  t.fake.hear(ref, { kind: "words", text: "Booked." });
  t.fake.exit(ref);
  await Promise.all([first, second]);
  seeding(db).run("delete from thread_entry where ask_key = ?", [tap]);
  const third = askLife(t.agentService, { words: "Thanks" }, () => undefined);
  await flush();
  expect(t.fake.said[1]?.message).toContain("Train or car?");
  t.fake.hear(ref, { kind: "words", text: "Any time." });
  t.fake.exit(ref);
  await third;
});

test("every ask while a turn opens or runs steers it: one sent while it opens, a spoken one, a third in line; spoken words never set his phone", async () => {
  const first = askLife(
    t.agentService,
    { words: "Book the plumber" },
    () => undefined
  );
  // Sent before the turn's runtime has it: waits for the launch, then steers.
  const opening = askLife(
    t.agentService,
    { words: "Tuesday, not Monday" },
    () => undefined
  );
  await flush();
  const spoken = askLife(
    t.agentService,
    { spoken: {}, words: "Make it the morning" },
    () => undefined
  );
  const third = askLife(
    t.agentService,
    { words: "And ask for a quote" },
    () => undefined
  );
  await flush();
  expect(t.fake.said).toHaveLength(1);
  expect(t.fake.steered.map((s) => s.text)).toHaveLength(3);
  expect(t.fake.steered[0]?.text).toContain("Tuesday, not Monday");
  expect(t.fake.steered[1]?.text).toContain("Make it the morning");
  expect(t.fake.steered[2]?.text).toContain("And ask for a quote");
  const turn = openTurn(
    t.agentService.db,
    agentInRole(t.agentService.db, "main")?.id ?? ""
  )?.id;
  expect(isSpokenWords(t.agentService, turn, "Make it the morning")).toBe(true);
  expect(isSpokenWords(t.agentService, turn, "And ask for a quote")).toBe(
    false
  );
  const ref = t.fake.said[0]?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Booked." });
  t.fake.exit(ref);
  expect(await third).toMatchObject({ kind: "reply", text: "Booked." });
  for (const earlier of await Promise.all([first, opening, spoken])) {
    expect(earlier).toMatchObject({ kind: "reply", replyEntry: 4, text: "" });
  }
});

test("a steered ask's words are the turn's `said` while it runs; Stop under its key, even while the steer is on its way, stops that turn", async () => {
  const first = askLife(
    t.agentService,
    { words: "Book the plumber" },
    () => undefined
  );
  await flush();
  const onItsWay = Promise.withResolvers<void>();
  t.fake.duringSteer = () => onItsWay.promise;
  const turn = openTurn(
    t.agentService.db,
    agentInRole(t.agentService.db, "main")?.id ?? ""
  )?.id;
  const second = askLife(
    t.agentService,
    { key: "k-2", words: "Tuesday, not Monday" },
    () => undefined
  );
  await flush();
  // Its words count from before the steer lands; Stop comes while it is on its way.
  expect(hisWordsIn(t.agentService, turn, "Tuesday, not Monday")).toBe(
    "Tuesday, not Monday"
  );
  expect(hisWordsIn(t.agentService, turn, "Book the plumber")).toBe(
    "Book the plumber"
  );
  // Each one's own entry (an act on the steered ask, like a yes to be told when work is live, is kept under it).
  const steeredEntry = hisWordsEntryOf(
    t.agentService,
    turn,
    "Tuesday, not Monday"
  );
  expect(steeredEntry).toBe(askEntryOf(t.agentService.db, "k-2")?.id);
  expect(hisWordsEntryOf(t.agentService, turn, "Book the plumber")).not.toBe(
    steeredEntry
  );
  expect(await stopMainSession(t.agentService, "k-2")).toBeUndefined();
  onItsWay.resolve();
  expect(await first).toMatchObject({ kind: "error" });
  expect(await second).toMatchObject({ kind: "error" });
});

test("an ask while one runs on a runtime that can't steer waits its turn with no mark on it; a retry under its key replays its lines and ends with the same answer, asking once", async () => {
  t.fake.isSteerless = true;
  const refusal = Promise.withResolvers<void>();
  t.fake.duringSteer = (): Promise<void> => refusal.promise;
  const lines: MainSessionLine[] = [];
  const first = askLife(t.agentService, { key: "k1", words: "One" }, (l) => {
    lines.push(l);
  });
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Yes." });
  const queued: MainSessionLine[] = [];
  const second = askLife(t.agentService, { words: "Two" }, (l) => {
    queued.push(l);
  });
  await flush();
  expect(
    threadEntriesAskedIn(t.agentService.db, "", "9999")[1]?.replyEntry
  ).toBeNull();
  refusal.resolve();
  await flush();
  // It says it waits behind his last ask, never "thinking" before its turn.
  expect(queued).toEqual([
    { kind: "status", state: "received" },
    { kind: "status", state: "queued" },
  ]);
  const replayed: MainSessionLine[] = [];
  const retry = askLife(t.agentService, { key: "k1", words: "One" }, (l) => {
    replayed.push(l);
  });
  t.fake.hear(ref, { kind: "words", text: " Done." });
  t.fake.exit(ref);
  expect((await first) as unknown).toEqual(reply("Yes. Done."));
  expect((await retry) as unknown).toEqual(reply("Yes. Done."));
  expect(replayed).toEqual(lines);
  // After a restart (a new handle on the store: nothing kept in memory), the key gets its stored answer, never asked
  // again; other words under it are refused.
  const restarted = {
    ...t.agentService,
    db: openAgentServiceStore(t.agentService.db.filename),
  };
  expect(
    (await askLife(
      restarted,
      { key: "k1", words: "One" },
      () => undefined
    )) as unknown
  ).toEqual(reply("Yes. Done."));
  expect(
    await askLife(restarted, { key: "k1", words: "Uno" }, () => undefined)
  ).toEqual({ kind: "error", what: "Not done: this key asked other words." });
  // The second runs once the first ended, on the same session.
  for (let i = 0; i < 20 && t.fake.said.length < 2; i += 1) {
    await flush();
  }
  expect(t.fake.said[1]?.message).toContain('"Two"');
  t.fake.hear(ref, { kind: "words", text: "Two it is." });
  t.fake.exit(ref);
  expect((await second) as unknown).toEqual(reply("Two it is."));
  expect(
    threadEntriesAskedIn(t.agentService.db, "", "9999")[1]?.replyEntry
  ).toBeNull();
  expect(
    t.agentService.db
      .query<{ answer: string; reactions: string; words: string }, []>(
        "select words, answer, reactions from thread_entry order by id"
      )
      .all()
      .map((e) => ({
        ...e,
        reactions: z
          .array(z.object({ by: z.string(), with: z.string() }))
          .parse(JSON.parse(e.reactions))
          .map((r) => `${r.by} ${r.with}`),
      }))
  ).toEqual([
    { answer: "Yes. Done.", reactions: [], words: "One" },
    { answer: "Two it is.", reactions: [], words: "Two" },
  ]);
});

// Regression case `same-words-two-asks-two-acts`: an act's ref was found by its quote, so a repeated act could step
// from one ask onto another. Each act binds to one ask: asks worded the same are one request (the oldest), never two.
test("an act binds to one ask of the turn: the same words twice are one request, a part of two asks is refused", async () => {
  const first = askLife(
    t.agentService,
    { key: "k-1", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.agentService.db,
    agentInRole(t.agentService.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const second = askLife(
    t.agentService,
    { key: "k-2", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const third = askLife(
    t.agentService,
    { key: "k-3", words: "Don't fix the export button yet" },
    () => undefined
  );
  await flush();
  const entryOf = (said: string) => hisWordsEntryOf(t.agentService, turn, said);
  // His whole words of the two alike asks: the oldest, every time; never the third, which holds them too.
  expect(entryOf("Fix the export button")).toBe(
    askEntryOf(t.agentService.db, "k-1")?.id
  );
  expect(entryOf("Fix the export button")).toBe(
    askEntryOf(t.agentService.db, "k-1")?.id
  );
  expect(entryOf("fix the export button yet")).toBe(
    askEntryOf(t.agentService.db, "k-3")?.id
  );
  // A part of asks worded differently: refused, never guessed.
  expect(() => entryOf("the export button")).toThrow("quote more");
  t.fake.hear(ref, { kind: "words", text: "Handed." });
  t.fake.exit(ref);
  await Promise.all([first, second, third]);
});

// Regression case `steered-ask-not-replayed-after-restart`: an ask steered into a running turn kept no link to it, so
// after a restart his phone's retry ran it again as a new ask, and its act (a forwarded ask) went out twice.
test("an ask steered into a running turn is that turn's: a retry after a restart is refused, never run again", async () => {
  const first = askLife(
    t.agentService,
    { key: "k-1", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.agentService.db,
    agentInRole(t.agentService.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const second = askLife(
    t.agentService,
    { key: "k-2", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  // Cut here by a restart: the retry of the steered ask, on a reopened store, is refused like the first's.
  const restarted = openAgentServiceStore(t.path);
  for (const key of ["k-1", "k-2"]) {
    expect(
      storedAnswerOf(restarted, key, { words: "Fix the export button" })
    ).toMatchObject({ kind: "error" });
  }
  expect(
    restarted
      .query("select turn_id from thread_entry where ask_key = 'k-2'")
      .get()
  ).toEqual({ turn_id: turn });
  t.fake.hear(ref, { kind: "words", text: "Handed." });
  t.fake.exit(ref);
  await Promise.all([first, second]);
});

// Regression case `same-words-other-screen-two-asks`: asks worded the same were one request whatever his screen showed,
// so "Fix this" about two cards handed the first and the second never went. The same words about different screens are
// refused, never guessed; about the same screen, one request.
test("the same words about two different things on his screen are refused, never taken for one ask", async () => {
  const first = askLife(
    t.agentService,
    { key: "k-1", screen: { open: "card:a" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.agentService.db,
    agentInRole(t.agentService.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const again = askLife(
    t.agentService,
    { key: "k-2", screen: { open: "card:a" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  expect(hisWordsEntryOf(t.agentService, turn, "Fix this")).toBe(
    askEntryOf(t.agentService.db, "k-1")?.id
  );
  const other = askLife(
    t.agentService,
    { key: "k-3", screen: { open: "card:b" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  expect(() => hisWordsEntryOf(t.agentService, turn, "Fix this")).toThrow(
    "different things on his screen"
  );
  t.fake.hear(ref, { kind: "words", text: "Done." });
  t.fake.exit(ref);
  await Promise.all([first, again, other]);
});

describe("steer history", () => {
  test("steered-reply-order: history waits for acceptance and a cold retry locates the same answer", async () => {
    const { db } = t.agentService;
    const gate = Promise.withResolvers<void>();
    t.fake.duringSteer = (): Promise<void> => gate.promise;
    const one = askLife(
      t.agentService,
      { key: "a", words: "One" },
      () => undefined
    );
    await flush();
    const two = askLife(
      t.agentService,
      { key: "b", words: "Two" },
      () => undefined
    );
    await flush();
    const entries = (): ReturnType<typeof threadEntriesAskedIn> =>
      threadEntriesAskedIn(db, "", "9999");
    expect(entries()).toHaveLength(2);
    expect(entries()[1]?.replyEntry).toBeNull();
    gate.resolve();
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    t.fake.hear(ref, { kind: "words", text: "Both." });
    t.fake.exit(ref);
    await Promise.all([one, two]);
    expect(entries().map((e) => [e.answer, e.replyEntry])).toEqual([
      ["", 2],
      ["Both.", null],
    ]);
    const restarted = {
      ...t.agentService,
      db: openAgentServiceStore(db.filename),
    };
    try {
      expect(
        await askLife(restarted, { key: "a", words: "One" }, () => undefined)
      ).toMatchObject({ kind: "reply", replyEntry: 2, text: "" });
      expect(t.fake.said).toHaveLength(1);
    } finally {
      restarted.db.close();
    }
  });
});

// Regression case `messages-keep-their-order`: a message sent while Life worked took over all it had said and would say,
// so words he had read jumped under it. Each holds what Life began to say after it came, until his next one.
describe("message order", () => {
  /** Asks `words` and keeps what its phone hears of Life's words. */
  const ask = (words: string, left?: AbortSignal) => {
    const heard: string[] = [];
    const end = askLife(
      t.agentService,
      { key: words, words },
      (l) => {
        if (l.kind === "words") {
          heard.push(l.text);
        }
      },
      left
    );
    return { end, heard };
  };
  const refOf = () => t.fake.said[0]?.ref ?? "";
  const says = (message: string, text: string) =>
    t.fake.hear(refOf(), { kind: "words", message, text });
  const call = (id: string, state = "in_progress") =>
    t.fake.hear(refOf(), { id, kind: "working", state, title: "fetch" });
  const stored = () =>
    threadEntriesAskedIn(t.agentService.db, "", "9999").map((e) => e.answer);

  test("sent mid sentence: that message ends where it began, the next is his", async () => {
    const one = ask("One");
    await flush();
    says("m1", "The first ");
    const two = ask("Two");
    await flush();
    says("m1", "answer.");
    says("m2", "\n\nThe second.");
    t.fake.exit(refOf());
    await Promise.all([one.end, two.end]);
    expect(one.heard.join("")).toBe("The first answer.");
    expect(two.heard.join("")).toBe("The second.");
    expect(stored()).toEqual(["The first answer.", "The second."]);
  });

  test("sent while a tool runs: what was said before the call stays, its end moves nothing", async () => {
    const one = ask("One");
    await flush();
    says("m1", "Looking.");
    call("a");
    const two = ask("Two");
    await flush();
    call("a", "completed");
    call("b");
    says("m2", "Both done.");
    t.fake.exit(refOf());
    await Promise.all([one.end, two.end]);
    expect(stored()).toEqual(["Looking.", "Both done."]);
  });

  test("two at once: the newest is answered, and nothing after his last leaves the answer where it is", async () => {
    const one = ask("One");
    await flush();
    const two = ask("Two");
    const three = ask("Three");
    await flush();
    says("m1", "All three.");
    const four = ask("Four");
    await flush();
    t.fake.exit(refOf());
    await Promise.all([one.end, two.end, three.end]);
    expect(await four.end).toMatchObject({ replyEntry: 3, text: "" });
    expect(stored()).toEqual(["", "", "All three.", ""]);
  });

  test("one refused or unsure takes nothing", async () => {
    const one = ask("One");
    await flush();
    t.fake.duringSteer = () => Promise.reject(new Error("transport lost"));
    const unsure = ask("Two");
    await flush();
    says("m1", "The first.");
    t.fake.exit(refOf());
    expect(await one.end).toMatchObject({ text: "The first." });
    expect(await unsure.end).toMatchObject({ kind: "error" });
    expect(unsure.heard).toEqual([]);
  });

  test("one answered on its own gives the turn back to the message before it", async () => {
    const phone = new AbortController();
    const one = ask("One");
    await flush();
    says("m1", "Looking.");
    const two = ask("Two", phone.signal);
    await flush();
    call("answer");
    const turn = openTurn(
      t.agentService.db,
      agentInRole(t.agentService.db, "main")?.id ?? ""
    )?.id;
    await answerFollowUp(t.agentService, turn, 2, "At 14:20.");
    // Its answer in hand, his phone closes that call.
    phone.abort();
    call("answer", "completed");
    says("m2", "Found it.");
    t.fake.exit(refOf());
    await Promise.all([one.end, two.end]);
    expect(stored()[1]).toBe("At 14:20.");
    expect(stored()[0]).toContain("Found it.");
    // He had both: the turn's end owes no push of the one already answered.
    expect(readUnsentThreadPushes(t.agentService.db)).toEqual([]);
  });

  test("a turn that fails keeps what it had said, and fails on his newest", async () => {
    const one = ask("One");
    await flush();
    says("m1", "The first.");
    const two = ask("Two");
    await flush();
    call("a");
    t.fake.exit(refOf(), false, { why: "boom" });
    expect(await one.end).toMatchObject({ kind: "reply", text: "The first." });
    expect(await two.end).toMatchObject({ kind: "error" });
  });

  test("a turn that fails before a word on his newest keeps what it had said", async () => {
    const one = ask("One");
    await flush();
    says("m1", "The first.");
    const two = ask("Two");
    await flush();
    t.fake.exit(refOf(), false, { why: "boom" });
    expect(await one.end).toMatchObject({ kind: "reply", text: "The first." });
    expect(await two.end).toMatchObject({ kind: "error" });
  });
});

test("stopMainSession emits life_ask_stopped with phase (streaming, tool_running, queued) and elapsedBucket once per active ask", async () => {
  const reporting = await import("../../core/developer-reporting");
  const send = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    // 1. Streaming ask stopped after words.
    const streaming = askLife(
      t.agentService,
      { key: "stop-stream", words: "Tell me a story" },
      () => undefined
    );
    await flush();
    const ref1 = t.fake.said[0]?.ref ?? "";
    t.fake.hear(ref1, { kind: "words", text: "Once upon..." });
    expect(
      await stopMainSession(t.agentService, "stop-stream")
    ).toBeUndefined();
    await streaming;
    // Stopping an already-settled ask does not emit, nor one Life never had.
    expect(await stopMainSession(t.agentService, "stop-stream")).toBe(
      "Life is not answering anything now."
    );
    expect(
      await stopMainSession(t.agentService, "missing-key")
    ).toBeUndefined();

    // 2. Tool-running ask stopped after a tool step, plus a queued ask behind it.
    t.fake.isSteerless = true;
    const running = askLife(
      t.agentService,
      { key: "stop-tool", words: "Check my calendar" },
      () => undefined
    );
    await flush();
    const ref2 = t.fake.said[1]?.ref ?? "";
    t.fake.hear(ref2, {
      id: "cal",
      kind: "working",
      state: "in_progress",
      title: "read_life_calendar_appointment",
    });
    const queued = askLife(
      t.agentService,
      { key: "stop-queued", words: "And my email" },
      () => undefined
    );
    await flush();
    expect(
      await stopMainSession(t.agentService, "stop-queued")
    ).toBeUndefined();
    await queued;
    expect(await stopMainSession(t.agentService, "stop-tool")).toBeUndefined();
    await running;

    const stoppedEvents = send.mock.calls
      .map(([, event]) => event)
      .filter(
        (e) =>
          typeof e === "object" &&
          "event" in e &&
          e.event === "life_ask_stopped"
      );
    expect(stoppedEvents).toStrictEqual([
      { event: "life_ask_stopped", phase: "streaming", elapsedBucket: "<2s" },
      { event: "life_ask_stopped", phase: "queued", elapsedBucket: "<2s" },
      {
        event: "life_ask_stopped",
        phase: "tool_running",
        elapsedBucket: "<2s",
      },
    ]);
  } finally {
    send.mockRestore();
  }
});

describe("steer open-entry context and settlement accounting", () => {
  test("lookup interrupted by an unrelated instruction (and reversed order) carries original entry identity and preserves independent answer_follow_up", async () => {
    // 1. Lookup interrupted by a separate change.
    const lookup = askLife(
      t.agentService,
      { key: "lookup-1", words: "What did Sam say about the lease?" },
      () => undefined
    );
    await flush();
    const ref1 = t.fake.said[0]?.ref ?? "";
    const turn1 = openTurn(
      t.agentService.db,
      agentInRole(t.agentService.db, "main")?.id ?? ""
    )?.id;
    const change = askLife(
      t.agentService,
      { key: "change-1", words: "Set a reminder to call the dentist at 5" },
      () => undefined
    );
    await flush();
    const steer1 = t.fake.steered[0]?.text ?? "";
    expect(steer1).toContain("Entry: 2");
    expect(steer1).toContain('from="open_turn_entries"');
    expect(steer1).toContain(
      '"entry":1,"role":"original","words":"What did Sam say about the lease?"'
    );
    await answerFollowUp(t.agentService, turn1, 2, "Reminder set for 5:00 PM.");
    expect(await change).toMatchObject({
      entry: 2,
      kind: "reply",
      text: "Reminder set for 5:00 PM.",
    });
    t.fake.hear(ref1, {
      kind: "words",
      text: "Sam said the lease renews on May 1.",
    });
    t.fake.exit(ref1);
    expect(await lookup).toMatchObject({
      entry: 1,
      kind: "reply",
      text: "Sam said the lease renews on May 1.",
    });

    // 2. Reversed order: a change interrupted by a separate lookup.
    const edit = askLife(
      t.agentService,
      { key: "change-2", words: "Add milk to the grocery list" },
      () => undefined
    );
    await flush();
    const ref2 = t.fake.said[1]?.ref ?? "";
    const turn2 = openTurn(
      t.agentService.db,
      agentInRole(t.agentService.db, "main")?.id ?? ""
    )?.id;
    const quickLookup = askLife(
      t.agentService,
      { key: "lookup-2", words: "What time is my train?" },
      () => undefined
    );
    await flush();
    const steer2 = t.fake.steered[1]?.text ?? "";
    expect(steer2).toContain("Entry: 4");
    expect(steer2).toContain(
      '"entry":3,"role":"original","words":"Add milk to the grocery list"'
    );
    await answerFollowUp(
      t.agentService,
      turn2,
      4,
      "Your train leaves at 14:20."
    );
    expect(await quickLookup).toMatchObject({
      entry: 4,
      kind: "reply",
      text: "Your train leaves at 14:20.",
    });
    t.fake.hear(ref2, { kind: "words", text: "Added milk to your list." });
    t.fake.exit(ref2);
    expect(await edit).toMatchObject({
      entry: 3,
      kind: "reply",
      text: "Added milk to your list.",
    });
  });

  test("overlapping and repeated steers only expose confirmed still-unanswered non-deleted entries (never unaccepted, uncertain, refused, answered, or deleted)", async () => {
    const first = askLife(
      t.agentService,
      { key: "orig", words: "Find the Alder invoice" },
      () => undefined
    );
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    const turn = openTurn(
      t.agentService.db,
      agentInRole(t.agentService.db, "main")?.id ?? ""
    )?.id;

    // Steer A (entry 2) is held in-flight (`isUndecided: true`) while Steer B (entry 3) overlaps it.
    const gateA = Promise.withResolvers<void>();
    let steerCalls = 0;
    t.fake.duringSteer = () => {
      steerCalls += 1;
      return steerCalls === 1 ? gateA.promise : Promise.resolve();
    };
    const steerA = askLife(
      t.agentService,
      { key: "steer-a", words: "Also check Birch" },
      () => undefined
    );
    await flush();
    const steerB = askLife(
      t.agentService,
      { key: "steer-b", words: "And total both" },
      () => undefined
    );
    await flush();
    // Steer B ran while Steer A was still unaccepted: Steer B sees entry 1, NOT unaccepted entry 2.
    const steerBText =
      t.fake.steered.find((s) => s.text.includes("And total both"))?.text ?? "";
    expect(steerBText).toContain('"entry":1,"role":"original"');
    expect(steerBText).not.toContain("Also check Birch");

    // Confirm Steer A, then send Steer C (entry 4): sees original + confirmed A + confirmed B.
    t.fake.duringSteer = undefined;
    gateA.resolve();
    await flush();
    const steerC = askLife(
      t.agentService,
      { key: "steer-c", words: "Keep a summary" },
      () => undefined
    );
    await flush();
    const steerCText =
      t.fake.steered.find((s) => s.text.includes("Keep a summary"))?.text ?? "";
    expect(steerCText).toContain('"entry":1,"role":"original"');
    expect(steerCText).toContain(
      '"entry":2,"role":"follow_up","words":"Also check Birch"'
    );
    expect(steerCText).toContain(
      '"entry":3,"role":"follow_up","words":"And total both"'
    );

    // Answer entry 2 via answerFollowUp, delete entry 3 (via correction tombstone), refuse entry 5, fail uncertain entry 6.
    await answerFollowUp(t.agentService, turn, 2, "Birch is paid.");
    const baseDeletions = corrections.deletionsNow();
    const delSpy = spyOn(corrections, "deletionsNow").mockReturnValue({
      ...baseDeletions,
      refs: new Set([...baseDeletions.refs, "thread:3"]),
    });
    try {
      t.fake.isSteerless = true;
      const refused = askLife(
        t.agentService,
        { key: "steer-refused", words: "Refused secret" },
        () => undefined
      );
      await flush();
      t.fake.isSteerless = false;
      t.fake.duringSteer = () => Promise.reject(new Error("transport lost"));
      const uncertain = askLife(
        t.agentService,
        { key: "steer-uncertain", words: "Uncertain secret" },
        () => undefined
      );
      await flush();
      t.fake.duringSteer = undefined;

      // Now send confirmed Steer D: must ONLY see entry 1 (original) and entry 4 (confirmed unanswered), never 2, 3, refused, or uncertain.
      const steerD = askLife(
        t.agentService,
        { key: "steer-d", words: "Final check" },
        () => undefined
      );
      await flush();
      const steerDText =
        t.fake.steered.find((s) => s.text.includes("Final check"))?.text ?? "";
      expect(steerDText).toContain('"entry":1,"role":"original"');
      expect(steerDText).toContain(
        '"entry":4,"role":"follow_up","words":"Keep a summary"'
      );
      expect(steerDText).not.toContain("Also check Birch");
      expect(steerDText).not.toContain("And total both");
      expect(steerDText).not.toContain("Refused secret");
      expect(steerDText).not.toContain("Uncertain secret");

      // Stop the queued refused ask before ending the turn so it doesn't open a second turn.
      await stopMainSession(t.agentService, "steer-refused");
      expect(await refused).toMatchObject({ kind: "error", what: STOPPED });

      t.fake.hear(ref, { kind: "words", text: "Alder invoice is $400." });
      t.fake.exit(ref);
      expect(await first).toMatchObject({ kind: "reply", replyEntry: 7 });
      expect(await steerD).toMatchObject({
        kind: "reply",
        text: "Alder invoice is $400.",
      });
      expect(await steerA).toMatchObject({
        kind: "reply",
        text: "Birch is paid.",
      });
      const uncertainResult = await uncertain;
      expect(
        uncertainResult.kind === "error" && uncertainResult.what
      ).toContain("may not have got this");
      await Promise.all([steerB, steerC, steerD]);
    } finally {
      delSpy.mockRestore();
    }
  });

  test("an in-flight steer that confirms only after settlement begins fails visibly instead of vanishing into a settled reply", async () => {
    const first = askLife(
      t.agentService,
      { key: "settle-1", words: "Check my calendar" },
      () => undefined
    );
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    const gate = Promise.withResolvers<boolean>();
    // Simulate a runtime whose steer RPC returns `true` after `run.ended` already settled the turn.
    const steer = spyOn(t.fake.runtime, "steer").mockImplementation(
      () => gate.promise
    );
    try {
      const lateSteer = askLife(
        t.agentService,
        { key: "settle-2", words: "Also check my email" },
        () => undefined
      );
      await flush();
      t.fake.hear(ref, { kind: "words", text: "Calendar is clear." });
      t.fake.exit(ref);
      expect(await first).toMatchObject({
        kind: "reply",
        text: "Calendar is clear.",
      });
      // Now the late steer RPC resolves `true` after settlement.
      gate.resolve(true);
      const result = await lateSteer;
      expect(result.kind === "error" && result.what).toContain(
        "may not have got this"
      );
      expect(
        threadEntriesAskedIn(t.agentService.db, "", "9999").find(
          (e) => e.askKey === "settle-2"
        )?.error
      ).toContain("may not have got this");
    } finally {
      steer.mockRestore();
    }
  });

  test("turn failure ends both the opening ask and confirmed steered asks with error", async () => {
    const first = askLife(
      t.agentService,
      { key: "fail-1", words: "Find the receipt" },
      () => undefined
    );
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    const second = askLife(
      t.agentService,
      { key: "fail-2", words: "And check the bank" },
      () => undefined
    );
    await flush();
    t.fake.exit(ref, false, { why: "boom" });
    expect(await first).toMatchObject({ kind: "error" });
    expect(await second).toMatchObject({ kind: "error" });
    const entries = threadEntriesAskedIn(t.agentService.db, "", "9999");
    expect(entries.map((e) => [e.askKey, e.error !== null])).toEqual([
      ["fail-1", true],
      ["fail-2", true],
    ]);
  });
});

// His Stop always ends its ask, whichever of the two reaches Life first (29 Dec 2026).
describe("a Stop Life gets before its ask, or with no turn on it", () => {
  const send = (key: string, words: string, wroteAt?: string) =>
    askLife(t.agentService, { key, words, wroteAt }, () => undefined);

  test("an ask that arrives after its Stop starts no turn, however often it is sent; the next ask runs", async () => {
    expect(await stopMainSession(t.agentService, "crossed")).toBeUndefined();
    for (const _ of [1, 2]) {
      expect(await send("crossed", "Book a table for 8")).toEqual({
        kind: "error",
        what: STOPPED,
      });
    }
    expect(askEntryOf(t.agentService.db, "crossed")).toBeNull();
    void send("next", "What is the weather?");
    await flush();
    expect(t.fake.said).toHaveLength(1);
  });

  test("an ask a restart left open, no turn begun, ends at its Stop and never starts again", async () => {
    openEntry(t.agentService.db, { key: "left-open", words: "Book a table" });
    expect(await stopMainSession(t.agentService, "left-open")).toBeUndefined();
    expect(askEntryOf(t.agentService.db, "left-open")).toMatchObject({
      error: STOPPED,
    });
    expect(await send("left-open", "Book a table")).toMatchObject({
      kind: "error",
      what: STOPPED,
    });
    expect(t.fake.said).toHaveLength(0);
    expect(await stopMainSession(t.agentService, "left-open")).toBe(
      "Life is not answering anything now."
    );
  });

  test("a question's key, stopped ahead, still takes his later tap on that question", async () => {
    const key = questionAskKeyOf(7);
    await stopMainSession(t.agentService, key, "2026-12-29T10:00:00.000Z");
    expect(await send(key, "Red", "2026-12-29T09:59:00.000Z")).toMatchObject({
      what: STOPPED,
    });
    void send(key, "Blue", "2026-12-29T10:01:00.000Z");
    await flush();
    expect(t.fake.said).toHaveLength(1);
  });
});

test("a delayed Stop from another phone cannot end a newer tap on the same question", async () => {
  const key = questionAskKeyOf(7);
  const answer = askLife(
    t.agentService,
    { key, words: "Blue", wroteAt: "2026-12-29T10:01:00.000Z" },
    () => undefined
  );
  await flush();
  expect(t.fake.said).toHaveLength(1);
  expect(
    await stopMainSession(t.agentService, key, "2026-12-29T10:00:00.000Z")
  ).toBe("Life is not answering anything now.");
  expect(askEntryOf(t.agentService.db, key)?.answered_at).toBeNull();
  await stopMainSession(t.agentService, key, "2026-12-29T10:02:00.000Z");
  expect(await answer).toMatchObject({ what: STOPPED });
});

test("clean mid-turn steers emit open-items deltas only without forcing full restate on the next turn; failed/unsure steers restate", async () => {
  const { db } = t.agentService;
  seeding(db).run(
    `insert into thread_entry (asked_at, words, answer) values ('2026-12-24T08:00:00.000Z', 'Plan Saturday', 'Train or car?\n\n\`\`\`life:question\n{"answers":["Train","Car"]}\n\`\`\`\n')`
  );
  const first = askLife(
    t.agentService,
    { words: "Check plans" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  expect(t.fake.said[0]?.message).toContain("Train or car?");
  // Clean mid-turn steer while open items are unchanged: omits unchanged open questions completely.
  const second = askLife(
    t.agentService,
    { words: "Also check weather" },
    () => undefined
  );
  await flush();
  const cleanSteerMsg = t.fake.steered.at(-1)?.text ?? "";
  expect(cleanSteerMsg).toContain("Also check weather");
  expect(cleanSteerMsg).not.toContain("Train or car?");
  expect(cleanSteerMsg).not.toContain("No reminder of his");
  t.fake.hear(ref, { kind: "words", text: "Done." });
  t.fake.exit(ref);
  await first;
  await second;
  // Next turn after a clean steer does NOT restate the unchanged open question.
  const third = askLife(t.agentService, { words: "Thanks" }, () => undefined);
  await flush();
  expect(t.fake.said.at(-1)?.message).not.toContain("Train or car?");
  // Unsure steer (runtime.steer throws) triggers restateOpenItems so the following turn restates open items whole.
  const origSteer = t.fake.runtime.steer.bind(t.fake.runtime);
  t.fake.runtime.steer = () => Promise.reject(new Error("transport drop"));
  const fourth = askLife(
    t.agentService,
    { words: "Wait one more" },
    () => undefined
  );
  await flush();
  t.fake.runtime.steer = origSteer;
  t.fake.hear(ref, { kind: "words", text: "Got it." });
  t.fake.exit(ref);
  await third;
  await fourth;
  const fifth = askLife(t.agentService, { words: "Status?" }, () => undefined);
  await flush();
  expect(t.fake.said.at(-1)?.message).toContain("Train or car?");
  t.fake.hear(ref, { kind: "words", text: "All good." });
  t.fake.exit(ref);
  await fifth;
});

test("in-flight steer clears open items on disk pre-await, and overlapping steers fall back to full restate without overwriting with stale deltas", async () => {
  rmSync(AGENT_SERVICE_MAIN_TOLD, { force: true, recursive: true });
  const { db } = t.agentService;
  const readToldJson = () =>
    z
      .object({ open: z.unknown().optional() })
      .parse(JSON.parse(readFileSync(AGENT_SERVICE_MAIN_TOLD, "utf8")));
  seeding(db).run(
    `insert into thread_entry (asked_at, words, answer) values ('2026-12-24T08:00:00.000Z', 'Plan Saturday', 'Train or car?\n\n\`\`\`life:question\n{"answers":["Train","Car"]}\n\`\`\`\n')`
  );

  // (a) Pre-await hold: while Steer A is in flight, `open` is cleared on disk so a new turn started before it resolves restates open items whole.
  const turn1 = askLife(
    t.agentService,
    { words: "Check plans" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  expect(readToldJson().open).toBeDefined();

  const gateA = Promise.withResolvers<void>();
  t.fake.duringSteer = () => gateA.promise;
  const steerA = askLife(
    t.agentService,
    { words: "Also check weather" },
    () => undefined
  );
  await flush();
  expect(readToldJson().open).toBeUndefined();

  // Turn 1 settles and Turn 2 starts while Steer A is still in flight: Turn 2 must restate open items whole.
  t.fake.duringSteer = undefined;
  t.fake.hear(ref, { kind: "words", text: "Checked." });
  t.fake.exit(ref);
  await turn1;

  const turn2 = askLife(
    t.agentService,
    { words: "Next step?" },
    () => undefined
  );
  await flush();
  expect(t.fake.said.at(-1)?.message).toContain("Train or car?");
  expect(readToldJson().open).toBeDefined();

  // Late Steer A now finishes after settlement; Turn 2 still holds its open items until a steer hits Turn 2.
  gateA.resolve();
  await steerA;

  // (b) Overlapping concurrent steers on Turn 2: Steer B holds in flight while Steer C arrives, forcing full restate
  // and preventing either steer's clean completion (even out-of-order stale B) from restoring `open` on disk.
  const gateB = Promise.withResolvers<void>();
  const gateC = Promise.withResolvers<void>();
  let overlapCalls = 0;
  t.fake.duringSteer = () => {
    overlapCalls += 1;
    return overlapCalls === 1 ? gateB.promise : gateC.promise;
  };
  const steerB = askLife(
    t.agentService,
    { words: "Check flights" },
    () => undefined
  );
  await flush();
  expect(readToldJson().open).toBeUndefined();

  // New question arrives while Steer B is still in flight; Steer C must fall back to full restate (both questions).
  seeding(db).run(
    `insert into thread_entry (asked_at, words, answer) values ('2026-12-24T08:05:00.000Z', 'Seat choice', 'Window or aisle?\n\n\`\`\`life:question\n{"answers":["Window","Aisle"]}\n\`\`\`\n')`
  );
  const steerC = askLife(
    t.agentService,
    { words: "And seat choice" },
    () => undefined
  );
  await flush();

  // Both overlapping steers resolve cleanly (C first while B is still in flight, then stale B):
  // Steer C must have fallen back to full restate (both questions), and disk `open` stays cleared.
  t.fake.duringSteer = undefined;
  gateC.resolve();
  await flush();
  const steerCText =
    t.fake.steered.find((s) => s.text.includes("And seat choice"))?.text ?? "";
  expect(steerCText).toContain("Train or car?");
  expect(steerCText).toContain("Window or aisle?");
  expect(readToldJson().open).toBeUndefined();
  gateB.resolve();
  await flush();
  expect(readToldJson().open).toBeUndefined();

  t.fake.hear(ref, { kind: "words", text: "Handled both." });
  t.fake.exit(ref);
  await Promise.all([turn2, steerB, steerC]);

  // Turn 3 must restate both open questions whole because Turn 2 had overlapping steers.
  const turn3 = askLife(t.agentService, { words: "Summary?" }, () => undefined);
  await flush();
  const turn3Msg = t.fake.said.at(-1)?.message ?? "";
  expect(turn3Msg).toContain("Train or car?");
  expect(turn3Msg).toContain("Window or aisle?");
  t.fake.hear(ref, { kind: "words", text: "All clear." });
  t.fake.exit(ref);
  await turn3;
});
