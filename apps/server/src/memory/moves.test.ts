import { expect, test } from "bun:test";
import { ReadReply } from "../records/read-reply";
import { eventKey, type SourceEvent } from "../records/source";
import { callOf } from "./exchange-reads";
import { checkedMoves, checkedOf } from "./moves";

const START = Date.parse("2026-10-01T12:00:00.000Z");
const msg = (
  min: number,
  fromMe: boolean,
  text: string,
  chat = "+1"
): SourceEvent => ({
  at: new Date(START + min * 60_000).toISOString(),
  chat,
  fromMe,
  id: `${chat}:${min}`,
  sender: fromMe ? "me" : chat,
  source: "whatsapp",
  text,
});
const talk = [
  msg(0, false, "j'ai eu le poste, je commence lundi prochain à Lyon !"),
  msg(1, true, "bravo"),
  msg(2, true, "je vais lui demander de me prêter 200 euros vendredi"),
];
const replyOf = (moves: unknown[], exchange = 0) => ({
  exchanges: [{ exchange, moves }],
});
const INTENDS = {
  code: "intends",
  line: 2,
  quote: "je vais lui demander de me prêter 200 euros",
};

test("a move is kept with the words of its line, who wrote it and when; what is not in the words is dropped", () => {
  const { dropped, exchanges, missing, offLine } = checkedMoves(
    replyOf([
      {
        code: "feels",
        line: 0,
        quote: "J'AI EU LE POSTE",
        valence: "positive",
      },
      // A quote too short for the quote check holds when it is on its short line, which is then quoted whole.
      { code: "feels", line: 1, quote: "Bravo", valence: "positive" },
      INTENDS,
      // Dropped: words not in the exchange, words not on a short line, a code that is none, a line that is none.
      { code: "wants", line: 0, quote: "merci beaucoup pour tout" },
      { code: "wants", line: 1, quote: "well done" },
      { code: "flatters", line: 0, quote: "j'ai eu le poste" },
      { code: "wants", line: 9, quote: "bravo" },
      { code: "believes", line: 2, quote: "je vais lui demander de me prêter" },
    ]),
    talk,
    [0]
  );
  expect(exchanges[0]?.moves as unknown).toEqual([
    {
      at: talk[0]?.at,
      by: "them",
      code: "feels",
      line: 0,
      quote: "j'ai eu le poste",
      valence: "positive",
    },
    {
      at: talk[1]?.at,
      by: "me",
      code: "feels",
      line: 1,
      quote: "bravo",
      valence: "positive",
    },
    { ...INTENDS, at: talk[2]?.at, by: "me" },
    // A second move on one line by one person is kept: every move counts.
    {
      at: talk[2]?.at,
      by: "me",
      code: "believes",
      line: 2,
      quote: "je vais lui demander de me prêter",
    },
  ]);
  expect([dropped, missing, offLine]).toEqual([4, 0, 0]);
});

test("a quote found on another line of its exchange moves there and is counted", () => {
  const { exchanges, offLine } = checkedMoves(
    replyOf([{ ...INTENDS, line: 0, quote: "prêter 200 euros" }]),
    talk,
    [0]
  );
  expect(exchanges[0]?.moves.map((m) => [m.line, m.by])).toEqual([[2, "me"]]);
  expect(offLine).toBe(1);
});

test("a move stays inside its exchange; an exchange the batch does not hold is missing; a call line carries no move; a reply that is not one throws", () => {
  const call: SourceEvent = {
    ...msg(3, false, ""),
    phoneCall: { seconds: 0, video: false },
  };
  // Two exchanges: lines 0 to 1, then 2 to 3.
  const batch = [...talk, call];
  const { exchanges, missing } = checkedMoves(
    {
      exchanges: [
        // Its quote is in the other exchange: dropped, not moved there.
        { exchange: 0, moves: [{ ...INTENDS, line: 1 }] },
        {
          exchange: 2,
          moves: [INTENDS, { code: "wants", line: 3, quote: "audio call" }],
        },
        { exchange: 7, moves: [] },
      ],
    },
    batch,
    [0, 2]
  );
  expect(exchanges.map((x) => x.moves.map((m) => m.code))).toEqual([
    [],
    ["intends"],
  ]);
  expect(missing).toBe(0);
  expect(checkedMoves(replyOf([], 7), batch, [0, 2]).missing).toBe(2);
  expect(() => checkedMoves({ moves: [] }, talk, [0])).toThrow();
});

test("two people talked about on one line are two mentions", () => {
  const line = [msg(0, false, "Marc et Julie ont annulé au dernier moment")];
  const mention = (who: string) => ({
    code: "mention",
    kind: "fact",
    line: 0,
    purpose: "complains",
    quote: "Marc et Julie ont annulé",
    reported: false,
    scope: "act",
    tone: "negative",
    who,
  });
  const { exchanges } = checkedMoves(
    replyOf([mention("Marc"), mention("Julie"), mention("Marc")]),
    line,
    [0]
  );
  expect(exchanges[0]?.moves.map((m) => m.who)).toEqual(["Marc", "Julie"]);
});

const SECOND_LINE = /^\[1\] \d\d:\d\d me: bravo$/;

test("a call shows the exchange as numbered lines; a stored reply is checked against the messages it read", () => {
  const call = callOf([talk], { name: "Ana", relation: "friend" });
  expect(call.input.lines[0]).toBe("## Exchange 0 · 2026-10-01");
  expect(call.input.lines[2]).toMatch(SECOND_LINE);
  expect(call.starts).toEqual([0]);

  const lineOf = (read: string) =>
    ReadReply.parse({
      at: "2026-10-02T00:00:00.000Z",
      madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
      messages: call.keys,
      promptDigest: "a".repeat(16),
      read,
      reply: replyOf([INTENDS]),
      schemaVersion: 1,
      starts: call.starts,
    });
  const line = lineOf("mentions");
  expect(line.messages).toEqual([
    "whatsapp|+1:0",
    "whatsapp|+1:1",
    "whatsapp|+1:2",
  ]);
  const events = new Map(talk.map((e) => [eventKey(e), e]));
  const checked = checkedOf([line], events);
  expect([...checked.keys()]).toEqual(["whatsapp|+1:0"]);
  expect(checked.get("whatsapp|+1:0")?.moves.map((m) => m.code)).toEqual([
    "intends",
  ]);
  // A line that read a message no longer there is left out; a retired read's line is never read.
  expect(checkedOf([line], new Map()).size).toBe(0);
  expect(checkedOf([lineOf("connection")], events).size).toBe(0);
});
