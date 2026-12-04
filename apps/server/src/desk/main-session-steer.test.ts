import { afterAll, beforeEach, expect, test } from "bun:test";
import { setSettings } from "../core/settings";
import { agentInRole, openTurn } from "../host/desk-read";
import type { MainSessionLine } from "../records/main-session-wire";
import { askMainSession, hisWordsIn, stopMainSession } from "./main-session";
import { setup } from "./test-desk";

// Steering (Nod's, 3 Dec 2026): his written ask while the main session's turn runs goes into that turn; a runtime that can't steer queues it (`main-session.test.ts`). Made-up words.

let t = setup();
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

/** The steered message: Nod's wrapper sentence, then his words. */
const STEERED =
  /^He sent this while you were working\..*"Tuesday, not Monday"/s;

test("an ask while one runs goes into its turn (steered, his words of it now the turn's), no mark on it; it ends with that turn, answered there", async () => {
  const first = askMainSession(
    t.desk,
    { words: "Book the plumber" },
    () => undefined
  );
  await Bun.sleep(5);
  const ref = t.fake.said[0]?.ref ?? "";
  const queued: MainSessionLine[] = [];
  const second = askMainSession(t.desk, { words: "Tuesday, not Monday" }, (l) =>
    queued.push(l)
  );
  await Bun.sleep(5);
  expect(queued).toEqual([{ kind: "status", state: "received" }]);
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

test("a steered ask's words are the turn's `said` while it runs; Stop under its key, even while the steer is on its way, stops that turn", async () => {
  const first = askMainSession(
    t.desk,
    { words: "Book the plumber" },
    () => undefined
  );
  await Bun.sleep(5);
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
  await Bun.sleep(5);
  // Its words count from before the steer lands; Stop comes while it is on its way.
  expect(hisWordsIn(t.desk, turn, "Tuesday, not Monday")).toBe(
    "Tuesday, not Monday"
  );
  expect(hisWordsIn(t.desk, turn, "Book the plumber")).toBe("Book the plumber");
  expect(await stopMainSession(t.desk, "k-2")).toBeUndefined();
  onItsWay.resolve();
  expect(await first).toMatchObject({ kind: "error" });
  expect(await second).toMatchObject({ kind: "error" });
});
