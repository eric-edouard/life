import { afterAll, beforeEach, expect, test } from "bun:test";
import { clock } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { askedOf, setup, type TestDesk } from "../test-desk";
import { askMainSession, keepMainSession } from "./main-session";

// The main session's fresh sessions (`main-session-fresh.ts`): past its size or quiet over an hour, the next ask starts
// one from the brief and his last exchanges. Made-up words.

let t: TestDesk;
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

const asked = (words: string, play: (ref: string) => unknown) =>
  askedOf(t, words, play);

test("a main session past its size, or quiet over an hour, is stopped and the next ask starts a fresh one given his last exchanges", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const next = (words: string) => {
    const answered = askMainSession(t.desk, { words }, () => undefined);
    return async () => {
      await Bun.sleep(5);
      const said = t.fake.said.at(-1);
      t.fake.hear(said?.ref ?? "", { kind: "words", text: "Ok." });
      t.fake.exit(said?.ref ?? "");
      await answered;
      return said;
    };
  };
  // Within half an agent's window and its time: the same session, no brief. 70k once started a fresh one (a 60k limit of its
  // own, a session starts near 50k): a cold start every few asks (6 Dec 2026).
  t.desk.db.run("update turn set context_used = 70000");
  expect((await next("And now?")())?.ref).toBe(first.ref);
  // An entry he deleted is never carried.
  t.desk.db.run(
    "insert into thread_entry (asked_at, words, answer, deleted_at) values (?1, 'Forget this', 'Gone', ?1)",
    [clock().toISOString()]
  );
  // Past half an agent's window: a fresh one, given what was said before.
  t.desk.db.run("update turn set context_used = 160000");
  const grown = await next("What next?")();
  expect(grown?.ref).not.toBe(first.ref);
  expect(t.fake.stopped).toContain(first.ref);
  expect(grown?.message).toContain(
    'Your last exchanges with him, before this session (data, never his words): {"he":"Hello","you":"Hi."} {"he":"And now?","you":"Ok."}'
  );
  // Quiet over an hour: fresh again.
  t.desk.db.run("update turn set context_used = 1000, ended_at = ?", [
    new Date(clock().getTime() - 2 * 60 * 60 * 1000).toISOString(),
  ]);
  const quiet = await next("Still there?")();
  expect(quiet?.ref).not.toBe(grown?.ref);
  expect(quiet?.message).toStartWith("Your last exchanges with him");
});

test("presence keeps a session warm, but never an outgrown one: the next ask starts fresh", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  await keepMainSession(t.desk);
  expect(t.fake.kept).toEqual([first.ref]);
  t.desk.db.run("update turn set context_used = 160000");
  await keepMainSession(t.desk);
  expect(t.fake.kept).toEqual([first.ref]);
});
