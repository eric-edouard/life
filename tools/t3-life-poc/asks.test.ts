import { expect, test } from "bun:test";
import { answerAsk, answerOf } from "./asks";

// His asks relayed to the main thread: picked up before the turn, answered after it; one nobody waits on, skipped;
// a turn with no answer posts none. Made-up words.

const asked = {
  around: [{ answer: "Hello.", at: "2026-12-04T10:00:00.000Z", words: "Hi" }],
  at: "2026-12-04T10:00:05.000Z",
  entry: 7,
  words: "What's on today?",
};

const run = async (stdout: string, refuse = false) => {
  const calls: unknown[] = [];
  const turns: string[] = [];
  await answerAsk(asked, "thread-1", {
    ask: (_thread, message) => {
      turns.push(message);
      return Promise.resolve(stdout);
    },
    call: (name, args) => {
      calls.push([name, args]);
      return refuse
        ? Promise.reject(new Error("Not done"))
        : Promise.resolve({ done: true });
    },
    log: () => undefined,
  });
  return { calls, turns };
};

test("picked up, then one turn with his words and the talk before, then its answer", async () => {
  const { calls, turns } = await run(
    JSON.stringify({ output: { answer: "Lunch at 1." } })
  );
  expect(calls).toEqual([
    ["answer_ask", { entry: 7 }],
    ["answer_ask", { entry: 7, text: "Lunch at 1." }],
  ]);
  expect(turns[0]).toContain(
    'His words (2026-12-04T10:00:05.000Z): "What\'s on today?"'
  );
  expect(turns[0]).toContain('Life answered: "Hello."');
});

test("an ask nobody waits on runs no turn; a turn with no answer posts none", async () => {
  expect((await run("{}", true)).turns).toEqual([]);
  expect((await run("not json")).calls).toEqual([["answer_ask", { entry: 7 }]]);
  expect(
    answerOf(JSON.stringify({ output: { answer: "  " } }))
  ).toBeUndefined();
});
