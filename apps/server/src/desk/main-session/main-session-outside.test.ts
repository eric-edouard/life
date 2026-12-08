import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../../core/platform";
import { setSettings } from "../../core/settings";
import { agentInRole } from "../../desk-store/desk-read";
import { MAIN_SESSION_PATH } from "../../host/http/http";
import { localKey } from "../../host/http/local-key";
import type { MainSessionLine } from "../../records/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { doorFetch } from "../door/desk-door";
import { setup, type TestDesk } from "../test-support/test-desk";
import { askMainSession, stopMainSession } from "./main-session";
import {
  answerOutside,
  FOLLOW_UPS,
  followOutsideAnswer,
  NO_ANSWER,
  receiveOutsideAnswer,
  receiveOutsideStep,
} from "./main-session-outside";
import { resumeOutsideAsks } from "./main-session-resume";
import { CUT_BY_RESTART } from "./spoken-ask-intake";

// Ask Life answered from outside (his T3 trial): no turn of the main session, no mark on his words, the answer once,
// heard and stored like a native one; nothing picked up or answered in time ends with a plain line. Made-up words.

let t: TestDesk;
const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { asksAnsweredBy: "t3-test", runtimes: {} } });
});
afterAll(() => {
  own.mockRestore();
  setSettings({ desk: null });
});

const entryOf = (id: number) =>
  t.desk.db
    .query<
      {
        answer: string | null;
        answered_at: string | null;
        error: string | null;
        reactions: string;
      },
      [number]
    >(
      "select answer, error, answered_at, reactions from thread_entry where id = ?"
    )
    .get(id);
const lastEntry = () =>
  t.desk.db
    .query<{ id: number }, []>("select max(id) as id from thread_entry")
    .get()?.id ?? 0;

test("an ask runs no turn and no mark goes on his words; the answer picked up then given once, checked and stored", async () => {
  const lines: MainSessionLine[] = [];
  const end = askMainSession(
    t.desk,
    { key: "k1", words: "What's on today?" },
    (l) => lines.push(l)
  );
  await Bun.sleep(1);
  const entry = lastEntry();
  // Until it is picked up, his phone says where it waits, never "thinking".
  expect(lines).toEqual([
    { kind: "status", state: "received" },
    { kind: "status", state: "handed" },
  ]);
  expect(receiveOutsideAnswer(t.desk, entry, undefined)).toBeUndefined();
  expect(lines.at(-1)).toEqual({ kind: "thinking" });
  expect(
    receiveOutsideAnswer(t.desk, entry, "Lunch with Test Ana at 1.")
  ).toBeUndefined();
  expect(await end).toEqual({
    acts: [],
    entry,
    kind: "reply",
    refs: [],
    text: "Lunch with Test Ana at 1.",
  });
  expect(entryOf(entry)?.answer).toBe("Lunch with Test Ana at 1.");
  // Once per ask: a second answer finds nothing waiting.
  expect(receiveOutsideAnswer(t.desk, entry, "Again.")).toContain("Not done");
  // No native session was made or run.
  expect(agentInRole(t.desk.db, "main")).toBeNull();
});

test("the answer so far streams what it adds; one that doesn't extend it starts again; the final is stored once", async () => {
  const lines: MainSessionLine[] = [];
  const end = askMainSession(t.desk, { words: "Plans?" }, (l) => lines.push(l));
  await Bun.sleep(1);
  const entry = lastEntry();
  const soFar = (text: string) =>
    receiveOutsideAnswer(t.desk, entry, text, true);
  // A partial is a pick-up too.
  expect(soFar("Let me look.")).toBeUndefined();
  soFar("Lunch with");
  soFar("Lunch with Test Ana");
  // An older, shorter copy arriving late is dropped.
  soFar("Lunch with");
  soFar("Lunch with Test Ana at 1.");
  expect(
    receiveOutsideAnswer(t.desk, entry, "Lunch with Test Ana at 1. Then gym.")
  ).toBeUndefined();
  expect(await end).toMatchObject({
    kind: "reply",
    text: "Lunch with Test Ana at 1. Then gym.",
  });
  expect(lines.filter((l) => l.kind !== "thinking")).toEqual([
    { kind: "status", state: "received" },
    { kind: "status", state: "handed" },
    { kind: "words", text: "Let me look." },
    { kind: "step", verb: "Looking", what: "into it" },
    { kind: "words", text: "Lunch with" },
    { kind: "words", text: " Test Ana" },
    { kind: "words", text: " at 1." },
    { kind: "words", text: " Then gym." },
  ]);
  expect(entryOf(entry)?.answer).toBe("Lunch with Test Ana at 1. Then gym.");
  expect(soFar("Lunch with Test Ana at 1. Then gym. More")).toContain(
    "Not done"
  );
});

test("a step is Life's own line for the tool, at most one a second, and its words start again after it", async () => {
  let now = 1_000_000;
  const time = spyOn(Date, "now").mockImplementation(() => now);
  const lines: MainSessionLine[] = [];
  const end = askMainSession(t.desk, { words: "Did she write?" }, (l) =>
    lines.push(l)
  );
  await Bun.sleep(1);
  const entry = lastEntry();
  // A step is a pick-up too.
  expect(receiveOutsideStep(t.desk, entry, "read_chats")).toBeUndefined();
  receiveOutsideAnswer(t.desk, entry, "Checking.", true);
  // Within the second: dropped.
  receiveOutsideStep(t.desk, entry, "read_inbox");
  now += 1000;
  receiveOutsideStep(t.desk, entry, "some_tool_life_has_no_line_for");
  // Words extending the ones before the step still start again whole: the step ended them.
  receiveOutsideAnswer(t.desk, entry, "Checking. Yes, at 9.", true);
  now += 1000;
  // A name off the wire that is an object's own key on any table is still no tool Life has a line for.
  receiveOutsideStep(t.desk, entry, "constructor");
  receiveOutsideAnswer(t.desk, entry, "Yes, at 9.");
  expect(await end).toMatchObject({ kind: "reply", text: "Yes, at 9." });
  time.mockRestore();
  expect(lines.filter((l) => l.kind !== "thinking").slice(2)).toEqual([
    { kind: "step", verb: "Reading", what: "your chats" },
    { kind: "words", text: "Checking." },
    { kind: "step", verb: "Looking", what: "into it" },
    { kind: "words", text: "Checking. Yes, at 9." },
    { kind: "step", verb: "Looking", what: "into it" },
    { kind: "words", text: "Yes, at 9." },
  ]);
  expect(receiveOutsideStep(t.desk, entry, "read_chats")).toContain("Not done");
});

test("a step goes alone, a bare tool name: anything else is no answer", async () => {
  const post = (answer: unknown) =>
    doorFetch(t.desk)(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify({ answer }),
        headers: { authorization: `Bearer ${localKey()}` },
        method: "POST",
      })
    );
  const end = askMainSession(t.desk, { words: "Where?" }, () => undefined);
  await Bun.sleep(1);
  const entry = lastEntry();
  const bad = [
    { entry, step: "Reading Sam's chat" },
    { entry, step: "read_chats", text: "Hi" },
    { entry, partial: true, step: "read_chats", text: "Hi" },
    { entry, follows: true, step: "read_chats", text: "Hi" },
    { entry, step: "x".repeat(65) },
  ];
  const statuses = await Promise.all(
    bad.map(async (b) => (await post(b)).status)
  );
  expect(statuses).toEqual(bad.map(() => 400));
  expect(await (await post({ entry, step: "read_day" })).json()).toEqual({
    done: true,
  });
  receiveOutsideAnswer(t.desk, entry, "Home.");
  await end;
});

test("a block split across partials is checked once it closes and drawn once", async () => {
  const lines: MainSessionLine[] = [];
  const end = askMainSession(t.desk, { words: "Lunch?" }, (l) => lines.push(l));
  await Bun.sleep(1);
  const entry = lastEntry();
  const whole = 'Lunch at 1.\n```life:question\n{"answers":["Yes","No"]}\n```';
  receiveOutsideAnswer(t.desk, entry, whole.slice(0, 30), true);
  expect(lines.some((l) => l.kind === "block")).toBe(false);
  receiveOutsideAnswer(t.desk, entry, whole);
  expect(await end).toMatchObject({ kind: "reply", text: whole });
  expect(lines.filter((l) => l.kind === "block")).toEqual([
    { block: { answers: ["Yes", "No"] }, kind: "block", type: "question" },
  ]);
});

test("a partial with no text is refused, no pick-up; a final shorter than what streamed still wins", async () => {
  const lines: MainSessionLine[] = [];
  const end = askMainSession(t.desk, { words: "When?" }, (l) => lines.push(l));
  await Bun.sleep(1);
  const entry = lastEntry();
  expect(receiveOutsideAnswer(t.desk, entry, undefined, true)).toContain(
    "`partial` goes with `text`"
  );
  expect(lines.some((l) => l.kind === "thinking")).toBe(false);
  receiveOutsideAnswer(t.desk, entry, "At 1, maybe 2.", true);
  receiveOutsideAnswer(t.desk, entry, "At 1");
  expect(await end).toMatchObject({ kind: "reply", text: "At 1" });
  expect(entryOf(entry)?.answer).toBe("At 1");
});

test("two asks at once each wait on their own answer", async () => {
  const a = askMainSession(t.desk, { words: "First?" }, () => undefined);
  const b = askMainSession(t.desk, { words: "Second?" }, () => undefined);
  await Bun.sleep(1);
  const second = lastEntry();
  receiveOutsideAnswer(t.desk, second - 1, undefined);
  receiveOutsideAnswer(t.desk, second, "Two.");
  receiveOutsideAnswer(t.desk, second - 1, "One.");
  expect(await b).toMatchObject({ kind: "reply", text: "Two." });
  expect(await a).toMatchObject({ kind: "reply", text: "One." });
});

test("nothing picks it up, or no answer after the pick-up: the plain line, the entry ended", async () => {
  const fast = { answerMs: 20, heartbeatMs: 5, pickUpMs: 10 };
  const ask = { words: "Hello?" };
  const run = (pick: boolean) => {
    const entry = Number(
      t.desk.db.run(
        "insert into thread_entry (asked_at, words) values (?, ?)",
        [new Date().toISOString(), "Hello?"]
      ).lastInsertRowid
    );
    const lines: MainSessionLine[] = [];
    const end = answerOutside(
      t.desk,
      ask,
      entry,
      (l) => lines.push(l),
      new AbortController().signal,
      () => undefined,
      fast
    );
    if (pick) {
      receiveOutsideAnswer(t.desk, entry, undefined);
    }
    return { end, entry, lines };
  };
  const unpicked = run(false);
  expect(await unpicked.end).toEqual({
    entry: unpicked.entry,
    kind: "error",
    what: NO_ANSWER,
  });
  expect(entryOf(unpicked.entry)).toMatchObject({ error: NO_ANSWER });
  expect(entryOf(unpicked.entry)?.answered_at).not.toBeNull();
  const picked = run(true);
  expect(await picked.end).toMatchObject({ kind: "error", what: NO_ANSWER });
  // His phone kept hearing Life think while it waited.
  expect(
    picked.lines.filter((l) => l.kind === "thinking").length
  ).toBeGreaterThan(1);
});

// waiter-kept (5 Dec 2026): a wait that ended removed whatever waited on its entry, so his retry's wait, set on the
// same entry, lost the answer.
test("waiter-kept: a wait that times out leaves a later wait on the same entry to get the answer", async () => {
  const entry = Number(
    t.desk.db.run("insert into thread_entry (asked_at, words) values (?, ?)", [
      new Date().toISOString(),
      "Hello?",
    ]).lastInsertRowid
  );
  const wait = (pickUpMs: number) =>
    answerOutside(
      t.desk,
      { words: "Hello?" },
      entry,
      () => undefined,
      new AbortController().signal,
      () => undefined,
      { answerMs: 1000, heartbeatMs: 1000, pickUpMs }
    );
  const first = wait(10);
  const retry = wait(1000);
  expect(await first).toMatchObject({ kind: "error", what: NO_ANSWER });
  expect(entryOf(entry)?.error).toBeNull();
  receiveOutsideAnswer(t.desk, entry, "Hi.");
  expect(await retry).toMatchObject({ kind: "reply", text: "Hi." });
});

test("his Stop, keyed or not, ends the ask; a late answer is refused", async () => {
  for (const key of [undefined, "k-stop"]) {
    const end = askMainSession(
      t.desk,
      { key, words: "Never mind?" },
      () => undefined
    );
    // biome-ignore lint/performance/noAwaitInLoops: one ask, then the next
    await Bun.sleep(1);
    const entry = lastEntry();
    expect(await stopMainSession(t.desk, key)).toBeUndefined();
    expect(await end).toMatchObject({ kind: "error", what: "cancelled" });
    expect(receiveOutsideAnswer(t.desk, entry, "Late.")).toContain("Not done");
  }
});

test("the door: the answerer's pick-up and answer by the local key, once; never beside his words", async () => {
  const post = (body: unknown) =>
    doorFetch(t.desk)(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${localKey()}` },
        method: "POST",
      })
    );
  const end = askMainSession(t.desk, { words: "Where?" }, () => undefined);
  await Bun.sleep(1);
  const entry = lastEntry();
  expect((await post({ answer: { entry }, words: "Hi" })).status).toBe(400);
  expect(await (await post({ answer: { entry } })).json()).toEqual({
    done: true,
  });
  expect(
    await (await post({ answer: { entry, text: "Home." } })).json()
  ).toEqual({ done: true });
  expect(await end).toMatchObject({ kind: "reply", text: "Home." });
  expect(
    await (await post({ answer: { entry, text: "Again." } })).json()
  ).toMatchObject({ done: false, why: expect.stringContaining("Not done") });
});

test("unset, a stopped main session says so plainly", async () => {
  setSettings({ desk: { runtimes: {} } });
  const id = register(t.desk, { brief: "main", role: "main", runtime: "pi" });
  t.desk.db.run("update agent set status = 'stopped' where id = ?", [id]);
  expect(
    await askMainSession(t.desk, { words: "Hi again" }, () => undefined)
  ).toMatchObject({
    kind: "error",
    what: "Life's main session is stopped.",
  });
});

// Regression (4 Dec 2026): a Life restart caught his ask while T3 answered it; his phone's retry found no one picking
// it up and it ended "T3 didn't answer". Now the desk resumes it at start, his retry joins it, and it is answered.
test("after a restart, a waiting ask resumes: his retry joins it, its answerer has the whole answer time, and it is answered once", async () => {
  const asked = (key: string | null, ago: number) =>
    Number(
      t.desk.db.run(
        "insert into thread_entry (ask_key, asked_at, words) values (?, ?, 'Send it on WhatsApp too?')",
        [key, new Date(Date.now() - ago).toISOString()]
      ).lastInsertRowid
    );
  const cut = asked("k-cut", 30_000);
  const old = asked("k-old", 31 * 60_000);
  const keyless = asked(null, 30_000);
  resumeOutsideAsks(t.desk);
  expect(entryOf(old)?.error).toBe(CUT_BY_RESTART);
  expect(entryOf(keyless)?.error).toBe(CUT_BY_RESTART);
  const lines: MainSessionLine[] = [];
  const retry = askMainSession(
    t.desk,
    { key: "k-cut", words: "Send it on WhatsApp too?" },
    (l) => lines.push(l)
  );
  await Bun.sleep(5);
  expect(entryOf(cut)?.error).toBeNull();
  expect(receiveOutsideAnswer(t.desk, cut, undefined)).toBeUndefined();
  expect(receiveOutsideAnswer(t.desk, cut, "Drafted, tap to send.")).toBe(
    undefined
  );
  expect(await retry).toMatchObject({
    entry: cut,
    kind: "reply",
    text: "Drafted, tap to send.",
  });
  expect(lines).toContainEqual({ kind: "thinking" });
  expect(entryOf(cut)?.answer).toBe("Drafted, tap to send.");
});

test("a late ask gets the whole answer time to be picked up, a fresh one only the pick-up time", async () => {
  const fast = { answerMs: 200, heartbeatMs: 1000, pickUpMs: 10 };
  const entry = Number(
    t.desk.db.run("insert into thread_entry (asked_at, words) values (?, ?)", [
      new Date(Date.now() - 1000).toISOString(),
      "Hello?",
    ]).lastInsertRowid
  );
  const end = answerOutside(
    t.desk,
    { words: "Hello?" },
    entry,
    () => undefined,
    new AbortController().signal,
    () => undefined,
    fast
  );
  await Bun.sleep(50);
  expect(receiveOutsideAnswer(t.desk, entry, "Hi.")).toBeUndefined();
  expect(await end).toMatchObject({ kind: "reply", text: "Hi." });
});

// Regression (4 Dec 2026): his ask 61 started a T3 thread, which ended with a question to him in a thread he never
// reads. The answerer now follows his ask up in his thread (his yes of 4 Dec 2026).
test("a follow-up lands under the ask it answered, through the door; never on one unanswered, deleted, a day old, or past 5", async () => {
  const ask = (words: string, answer: string | null, ago = 60_000) =>
    Number(
      t.desk.db.run(
        "insert into thread_entry (asked_at, words, answer) values (?, ?, ?)",
        [new Date(Date.now() - ago).toISOString(), words, answer]
      ).lastInsertRowid
    );
  const answered = ask("Start a thread on it", "Started.");
  const post = async (body: object) =>
    (await doorFetch(t.desk)(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${localKey()}` },
        method: "POST",
      })
    ).then((r) => r.json())) as { done: boolean; why?: string };
  expect(
    await post({
      answer: { entry: answered, follows: true, text: "Found it: which way?" },
    })
  ).toEqual({ done: true });
  expect(
    t.desk.db
      .query(
        "select words, answer, follows from thread_entry where follows = ?"
      )
      .all(answered)
  ).toEqual([
    { answer: "Found it: which way?", follows: answered, words: null },
  ]);
  // `follows` with no text, or with `partial`, is no answer.
  expect(
    (
      await doorFetch(t.desk)(
        new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
          body: JSON.stringify({
            answer: {
              entry: answered,
              follows: true,
              partial: true,
              text: "A",
            },
          }),
          headers: { authorization: `Bearer ${localKey()}` },
          method: "POST",
        })
      )
    ).status
  ).toBe(400);
  const refused = (entry: number) =>
    followOutsideAnswer(t.desk, entry, "More.");
  expect(await refused(ask("Still thinking?", null))).toStartWith("Not done");
  // One the main session answered in a desk turn is not the answerer's to follow up.
  const native = ask("Where?", "Here.");
  t.desk.db.run("update thread_entry set turn_id = 1 where id = ?", [native]);
  expect(await refused(native)).toStartWith("Not done");
  // Nor his words told to a matter's agent (`tellMatter`: "Told the … agent."), which it never answered.
  const told = ask("Sam has it", "Told the errands agent.");
  t.desk.db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (?, 'a1', 'other', ?)",
    [told, new Date().toISOString()]
  );
  expect(await refused(told)).toStartWith("Not done");
  expect(await refused(ask("Old", "Yes.", 2 * FOLLOW_UPS.within))).toStartWith(
    "Not done"
  );
  const gone = ask("Deleted", "Yes.");
  t.desk.db.run("update thread_entry set deleted_at = ? where id = ?", [
    new Date().toISOString(),
    gone,
  ]);
  expect(await refused(gone)).toStartWith("Not done");
  for (let i = 1; i < FOLLOW_UPS.per; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: one follow-up after another
    expect(await refused(answered)).toBeUndefined();
  }
  expect(await refused(answered)).toContain(`${FOLLOW_UPS.per} follow-ups`);
});
