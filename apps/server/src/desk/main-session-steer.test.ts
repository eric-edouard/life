import { afterAll, beforeEach, expect, test } from "bun:test";
import { setSettings } from "../core/settings";
import type { MainSessionLine } from "../records/main-session-wire";
import { askMainSession } from "./main-session";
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

test("an ask while one runs goes into its turn (steered, his words of it now the turn's), Life's eyes on it; it ends with that turn, answered there", async () => {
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
  expect(queued).toEqual([{ kind: "reaction", with: "👀" }]);
  expect(t.fake.steered).toEqual([
    { ref, text: expect.stringMatching(STEERED) },
  ]);
  t.fake.hear(ref, { kind: "words", text: "Booked for Tuesday." });
  t.fake.exit(ref);
  expect(await first).toMatchObject({
    kind: "reply",
    text: "Booked for Tuesday.",
  });
  expect(await second).toMatchObject({
    kind: "reply",
    reaction: "👀",
    text: "",
  });
  expect(t.fake.said).toHaveLength(1);
});
