import { expect, test } from "bun:test";
import { HOUR, MIN } from "../../core/clock";
import { CONVERSATION_ENDS_AFTER } from "../../core/quiet";
import type { SourceEvent } from "../../records/source";
import {
  EXCHANGE_ENDS_AFTER,
  exchangesOf,
  isFinished,
  isTwoWay,
} from "./exchanges";

const START = Date.parse("2026-10-01T22:00:00.000Z");
const msg = (ms: number, fromMe = false): SourceEvent => ({
  at: new Date(START + ms).toISOString(),
  chat: "+1",
  fromMe,
  id: String(ms),
  sender: fromMe ? "me" : "+1",
  source: "whatsapp",
  text: "x",
});
const sizes = (list: SourceEvent[]) => exchangesOf(list).map((x) => x.length);

test("a talk that crosses midnight is one exchange, in time order whatever the order given", () => {
  const late = [msg(3 * HOUR), msg(0, true), msg(1 * HOUR)];
  expect(exchangesOf(late).map((x) => x.map((e) => e.id))).toEqual([
    ["0", String(HOUR), String(3 * HOUR)],
  ]);
});

test("nothing written for the quiet ends an exchange: the very next message opens a new one", () => {
  expect(sizes([msg(0), msg(EXCHANGE_ENDS_AFTER - 1)])).toEqual([2]);
  expect(sizes([msg(0), msg(EXCHANGE_ENDS_AFTER)])).toEqual([1, 1]);
});

test("an exchange is finished once nothing was written for the quiet, counted from its last message", () => {
  const talk = exchangesOf([msg(0), msg(HOUR, true)])[0] ?? [];
  const at = (ms: number) => new Date(START + HOUR + ms);
  expect(isFinished(talk, at(EXCHANGE_ENDS_AFTER - 60_000))).toBe(false);
  expect(isFinished(talk, at(EXCHANGE_ENDS_AFTER))).toBe(true);
});

test("the quiet counts from the last message, not from the exchange's start", () => {
  expect(sizes([msg(0), msg(5 * HOUR), msg(10 * HOUR)])).toEqual([3]);
});

test("the persona's prompt says the quiet in words: changing one without the other fails here", async () => {
  const prompt = await Bun.file(
    `${import.meta.dir}/../../../../../prompts/memory-persona.v3.md`
  ).text();
  expect(prompt).toContain(`${EXCHANGE_ENDS_AFTER / HOUR} hours`);
});

test("no message, no exchange", () => {
  expect(exchangesOf([])).toEqual([]);
});

test("a chat is two-way when both sides wrote in it", () => {
  expect(isTwoWay([msg(0), msg(1, true)])).toBe(true);
  expect(isTwoWay([msg(0), msg(1)])).toBe(false);
  expect(isTwoWay([msg(0, true)])).toBe(false);
});

test("the conversation quiet is 5 minutes: 4:59 stays one, 5:00 cuts, whoever speaks, from the turn's end", () => {
  expect(CONVERSATION_ENDS_AFTER).toBe(5 * MIN);
  const turn = (from: number, to: number) => ({
    at: new Date(START + from).toISOString(),
    end: new Date(START + to).toISOString(),
  });
  const cut = (list: { at: string; end?: string | null }[]) =>
    exchangesOf(list, CONVERSATION_ENDS_AFTER).map((x) => x.length);
  expect(cut([turn(0, MIN), turn(MIN + 5 * MIN - 1000, 7 * MIN)])).toEqual([2]);
  expect(cut([turn(0, MIN), turn(6 * MIN, 7 * MIN)])).toEqual([1, 1]);
  // An earlier turn that lasts longer holds the next one in; with no end, the start counts.
  expect(
    cut([turn(0, 20 * MIN), turn(MIN, 2 * MIN), turn(24 * MIN, 25 * MIN)])
  ).toEqual([3]);
  expect(cut([{ at: turn(0, 0).at }, { at: turn(5 * MIN, 0).at }])).toEqual([
    1, 1,
  ]);
  const done = exchangesOf([turn(0, MIN)], CONVERSATION_ENDS_AFTER)[0] ?? [];
  const at = (ms: number) => new Date(START + ms);
  expect(isFinished(done, at(6 * MIN - 1), CONVERSATION_ENDS_AFTER)).toBe(
    false
  );
  expect(isFinished(done, at(6 * MIN), CONVERSATION_ENDS_AFTER)).toBe(true);
});
