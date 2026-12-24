import { afterEach, expect, mock, spyOn, test } from "bun:test";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { MIN } from "../../core/clock";
import * as sourcesModule from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import { buildServer } from "./mcp";

// A long chat read through an agent's tool server. Made-up messages.

const Answer = z.object({
  result: z.object({ content: z.array(z.object({ text: z.string() })) }),
});
const READ_BUDGET = 30_000;
const CHAT = "!longchat";
const START = Date.now() - 1000 * MIN;
const ID = /\[id line:!longchat\/(?<n>\d+)\]/gu;
const BEFORE = /`before` (?<cursor>[^\s)]+)/u;

afterEach(() => {
  mock.restore();
});

const messagesOf = (texts: readonly string[]): SourceEvent[] =>
  texts.map((text, i) => ({
    at: new Date(START + i * MIN).toISOString(),
    chat: CHAT,
    chatName: "Test Ana",
    fromMe: false,
    id: `line:${CHAT}/${i}`,
    sender: "+66600000001",
    source: "line",
    text,
  }));

/** `read_chat_history` on the reads server, as an agent calls it, over a chat holding `texts`. */
const readerOver = (texts: readonly string[]) => {
  const events = messagesOf(texts);
  spyOn(sourcesModule, "tables").mockReturnValue({
    ...sourcesModule.tables(),
    CHATS: {
      line: (from: Date, to?: Date) =>
        events.filter(
          (e) =>
            Date.parse(e.at) >= from.getTime() &&
            (to === undefined || Date.parse(e.at) < to.getTime())
        ),
    },
  });
  const handler = createMcpHandler(() => buildServer("reads").mcp);
  return async (before?: string): Promise<string> => {
    const res = await handler.fetch(
      new Request("http://127.0.0.1/mcp", {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: {
              chat: CHAT,
              ...(before === undefined ? {} : { before }),
            },
            name: "read_chat_history",
          },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    const raw = await res.text();
    const data = raw.split("\n").find((l) => l.startsWith("data:"));
    const { result } = Answer.parse(
      JSON.parse(data?.slice("data:".length) ?? raw)
    );
    return result.content.map((c) => c.text).join("");
  };
};

const shownIn = (text: string): number[] =>
  [...text.matchAll(ID)].map((m) => Number(m.groups?.n));

// Regression case `one-chat-shared-context` (24 Dec 2026): the read kept its first 30,000 characters, so a long chat lost
// its newest messages, the ones a reply answers.
test("a chat over an agent's budget keeps its newest messages whole and pages back with no gap or repeat", async () => {
  const total = 200;
  const read = readerOver(
    Array.from({ length: total }, (_, i) => `Note ${i} ${"word ".repeat(60)}`)
  );
  const pages: number[][] = [];
  const page = async (before?: string): Promise<void> => {
    const text = await read(before);
    expect(text.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(text).not.toContain("characters omitted");
    pages.unshift(shownIn(text));
    const cursor = BEFORE.exec(text)?.groups?.cursor;
    if (cursor !== undefined && pages.length < 10) {
      await page(cursor);
    }
  };
  await page();
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.at(-1)?.at(-1)).toBe(total - 1);
  expect(pages.flat()).toEqual(Array.from({ length: total }, (_, i) => i));
});

test("one message longer than the budget is cut with a note, never the whole page lost; a short chat is whole", async () => {
  const long = await readerOver(["Before", "x".repeat(READ_BUDGET * 2)])();
  expect(long.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(long).toContain("too long for this page");
  expect(shownIn(long)).toEqual([1]);
  mock.restore();
  const short = await readerOver(["Before", "After"])();
  expect(shownIn(short)).toEqual([0, 1]);
  expect(short).not.toContain("too long");
});

test("an oversized message is redacted before clipping so a cut through a secret line never exposes the secret", async () => {
  const secret = "s3cr3t-v4lu3-must-never-appear-9999";
  // Put the secret before the identifying keyword on the same line so clipping before redaction would drop the keyword and expose the secret.
  const line = `${secret} ${"a".repeat(READ_BUDGET)} password`;
  const text = await readerOver([line])();
  expect(text.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(text).toContain("[line removed: looked like a secret]");
  expect(text).not.toContain(secret);
});
