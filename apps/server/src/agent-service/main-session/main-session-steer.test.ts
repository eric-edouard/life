import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  agentInRole,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { setSettings } from "../../core/settings";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { openAgentServiceStore } from "../store/agent-service-writes";
import type { TestDesk } from "../test-support/test-desk";
import { flush, reply, setup } from "../test-support/test-desk";
import {
  askMainSession,
  stopMainSession,
  storedAnswerOf,
} from "./main-session";
import {
  hisAskRefOf,
  hisWordsEntryOf,
  hisWordsIn,
  isSpokenWords,
} from "./main-session-turn-state";
import { askEntryOf } from "./thread-entries";

// Steering (Nod's, 3 Dec 2026; every ask, his ruling of 4 Dec 2026): his ask while the main session's turn opens or runs
// goes into that turn; only a runtime that refuses it makes it wait. Made-up words.

let t: TestDesk;
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

/** The steered message: Nod's wrapper sentence, then his words. */
const STEERED =
  /^Test sent this while you were working\..*"Tuesday, not Monday"/s;

test("an ask while one runs goes into its turn (steered, his words of it now the turn's), no mark on it; it ends with that turn, answered there", async () => {
  const first = askMainSession(
    t.desk,
    { words: "Book the plumber" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  const queued: MainSessionLine[] = [];
  const second = askMainSession(t.desk, { words: "Tuesday, not Monday" }, (l) =>
    queued.push(l)
  );
  await flush();
  expect(queued).toEqual([
    { kind: "status", state: "received" },
    { kind: "thinking" },
  ]);
  expect(t.fake.steered).toEqual([
    { ref, text: expect.stringMatching(STEERED) },
  ]);
  t.fake.hear(ref, { kind: "words", text: "Booked for Tuesday." });
  t.fake.exit(ref);
  expect(await first).toMatchObject({
    kind: "reply",
    text: "Booked for Tuesday.",
  });
  const steered = await second;
  expect(steered).toMatchObject({ kind: "reply", text: "" });
  expect(steered).not.toHaveProperty("reaction");
  expect(t.fake.said).toHaveLength(1);
});

test("every ask while a turn opens or runs steers it: one sent while it opens, a spoken one, a third in line; spoken words never set his phone", async () => {
  const first = askMainSession(
    t.desk,
    { words: "Book the plumber" },
    () => undefined
  );
  // Sent before the turn's runtime has it: waits for the launch, then steers.
  const opening = askMainSession(
    t.desk,
    { words: "Tuesday, not Monday" },
    () => undefined
  );
  await flush();
  const spoken = askMainSession(
    t.desk,
    { spoken: {}, words: "Make it the morning" },
    () => undefined
  );
  const third = askMainSession(
    t.desk,
    { words: "And ask for a quote" },
    () => undefined
  );
  await flush();
  expect(t.fake.said).toHaveLength(1);
  expect(t.fake.steered.map((s) => s.text)).toEqual([
    expect.stringContaining("Tuesday, not Monday"),
    expect.stringContaining("Make it the morning"),
    expect.stringContaining("And ask for a quote"),
  ]);
  const turn = openTurn(
    t.desk.db,
    agentInRole(t.desk.db, "main")?.id ?? ""
  )?.id;
  expect(isSpokenWords(t.desk, turn, "Make it the morning")).toBe(true);
  expect(isSpokenWords(t.desk, turn, "And ask for a quote")).toBe(false);
  const ref = t.fake.said[0]?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Booked." });
  t.fake.exit(ref);
  expect(await first).toMatchObject({ kind: "reply", text: "Booked." });
  for (const steered of await Promise.all([opening, spoken, third])) {
    expect(steered).toMatchObject({ kind: "reply", text: "" });
  }
});

test("a steered ask's words are the turn's `said` while it runs; Stop under its key, even while the steer is on its way, stops that turn", async () => {
  const first = askMainSession(
    t.desk,
    { words: "Book the plumber" },
    () => undefined
  );
  await flush();
  const onItsWay = Promise.withResolvers<void>();
  t.fake.duringSteer = () => onItsWay.promise;
  const turn = openTurn(
    t.desk.db,
    agentInRole(t.desk.db, "main")?.id ?? ""
  )?.id;
  const second = askMainSession(
    t.desk,
    { key: "k-2", words: "Tuesday, not Monday" },
    () => undefined
  );
  await flush();
  // Its words count from before the steer lands; Stop comes while it is on its way.
  expect(hisWordsIn(t.desk, turn, "Tuesday, not Monday")).toBe(
    "Tuesday, not Monday"
  );
  expect(hisWordsIn(t.desk, turn, "Book the plumber")).toBe("Book the plumber");
  // Each one's own entry (an act on the steered ask, like a yes to be told when work is live, is kept under it).
  const steeredEntry = hisWordsEntryOf(t.desk, turn, "Tuesday, not Monday");
  expect(steeredEntry).toBe(askEntryOf(t.desk.db, "k-2")?.id);
  expect(hisWordsEntryOf(t.desk, turn, "Book the plumber")).not.toBe(
    steeredEntry
  );
  expect(await stopMainSession(t.desk, "k-2")).toBeUndefined();
  onItsWay.resolve();
  expect(await first).toMatchObject({ kind: "error" });
  expect(await second).toMatchObject({ kind: "error" });
});

test("an ask while one runs on a runtime that can't steer waits its turn with no mark on it; a retry under its key replays its lines and ends with the same answer, asking once", async () => {
  t.fake.isSteerless = true;
  const lines: MainSessionLine[] = [];
  const first = askMainSession(t.desk, { key: "k1", words: "One" }, (l) =>
    lines.push(l)
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Yes." });
  const queued: MainSessionLine[] = [];
  const second = askMainSession(t.desk, { words: "Two" }, (l) =>
    queued.push(l)
  );
  await flush();
  // It says it waits behind his last ask, never "thinking" before its turn.
  expect(queued).toEqual([
    { kind: "status", state: "received" },
    { kind: "status", state: "queued" },
  ]);
  const replayed: MainSessionLine[] = [];
  const retry = askMainSession(t.desk, { key: "k1", words: "One" }, (l) =>
    replayed.push(l)
  );
  t.fake.hear(ref, { kind: "words", text: " Done." });
  t.fake.exit(ref);
  expect(await first).toEqual(reply("Yes. Done."));
  expect(await retry).toEqual(reply("Yes. Done."));
  expect(replayed).toEqual(lines);
  // After a restart (a new handle on the store: nothing kept in memory), the key gets its stored answer, never asked
  // again; other words under it are refused.
  const restarted = {
    ...t.desk,
    db: openAgentServiceStore(t.desk.db.filename),
  };
  expect(
    await askMainSession(
      restarted,
      { key: "k1", words: "One" },
      () => undefined
    )
  ).toEqual(reply("Yes. Done."));
  expect(
    await askMainSession(
      restarted,
      { key: "k1", words: "Uno" },
      () => undefined
    )
  ).toEqual({ kind: "error", what: "Not done: this key asked other words." });
  // The second runs once the first ended, on the same session.
  for (let i = 0; i < 20 && t.fake.said.length < 2; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a poll
    await flush();
  }
  expect(t.fake.said[1]?.message).toContain('"Two"');
  t.fake.hear(ref, { kind: "words", text: "Two it is." });
  t.fake.exit(ref);
  expect(await second).toEqual(reply("Two it is."));
  expect(
    t.desk.db
      .query<{ answer: string; reactions: string; words: string }, []>(
        "select words, answer, reactions from thread_entry order by id"
      )
      .all()
      .map((e) => ({
        ...e,
        reactions: (
          JSON.parse(e.reactions) as { by: string; with: string }[]
        ).map((r) => `${r.by} ${r.with}`),
      }))
  ).toEqual([
    { answer: "Yes. Done.", reactions: [], words: "One" },
    { answer: "Two it is.", reactions: [], words: "Two" },
  ]);
});

// Regression case `same-words-two-asks-two-acts`: an act's ref was found by its quote, so a repeated act could step
// from one ask onto another. Each act binds to one ask: asks worded the same are one request (the oldest), never two.
test("an act binds to one ask of the turn: the same words twice are one request, a part of two asks is refused", async () => {
  const first = askMainSession(
    t.desk,
    { key: "k-1", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.desk.db,
    agentInRole(t.desk.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const second = askMainSession(
    t.desk,
    { key: "k-2", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const third = askMainSession(
    t.desk,
    { key: "k-3", words: "Don't fix the export button yet" },
    () => undefined
  );
  await flush();
  const refOf = (said: string) => hisAskRefOf(t.desk, turn, said, "x");
  // His whole words of the two alike asks: the oldest, every time; never the third, which holds them too.
  expect(refOf("Fix the export button")).toBe("tell-life:ask:k-1:x");
  expect(refOf("Fix the export button")).toBe("tell-life:ask:k-1:x");
  expect(refOf("fix the export button yet")).toBe("tell-life:ask:k-3:x");
  // A part of asks worded differently: refused, never guessed.
  expect(() => refOf("the export button")).toThrow("quote more");
  t.fake.hear(ref, { kind: "words", text: "Handed." });
  t.fake.exit(ref);
  await Promise.all([first, second, third]);
});

// Regression case `steered-ask-not-replayed-after-restart`: an ask steered into a running turn kept no link to it, so
// after a restart his phone's retry ran it again as a new ask, and its act (a Life work handoff) went out twice.
test("an ask steered into a running turn is that turn's: a retry after a restart is refused, never run again", async () => {
  const first = askMainSession(
    t.desk,
    { key: "k-1", words: "Fix the export button" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.desk.db,
    agentInRole(t.desk.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const second = askMainSession(
    t.desk,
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
  const first = askMainSession(
    t.desk,
    { key: "k-1", screen: { open: "card:a" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  const turn = openTurn(
    t.desk.db,
    agentInRole(t.desk.db, "main")?.id ?? ""
  )?.id;
  const ref = t.fake.said[0]?.ref ?? "";
  const again = askMainSession(
    t.desk,
    { key: "k-2", screen: { open: "card:a" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  expect(hisAskRefOf(t.desk, turn, "Fix this", "x")).toBe(
    "tell-life:ask:k-1:x"
  );
  const other = askMainSession(
    t.desk,
    { key: "k-3", screen: { open: "card:b" }, words: "Fix this" },
    () => undefined
  );
  await flush();
  expect(() => hisAskRefOf(t.desk, turn, "Fix this", "x")).toThrow(
    "different things on his screen"
  );
  t.fake.hear(ref, { kind: "words", text: "Done." });
  t.fake.exit(ref);
  await Promise.all([first, again, other]);
});
