import { afterAll, expect, test } from "bun:test";
import { setSettings, settings } from "../../core/settings";
import type { MainSessionLine } from "../../records/main-session-wire";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { localKey } from "./local-key";
import { askDesk } from "./tools/agent-tools";

// `ask_main_session`'s relay against a made-up desk on a port of its own (never the live door): the key it shows, each
// streamed line reported, the answer returned, presence (or Stop, or a reaction) as JSON, a desk gone or silent answering an error.

const asks: unknown[] = [];
const desk = Bun.serve({
  async fetch(req) {
    if (req.headers.get("authorization") !== `Bearer ${localKey()}`) {
      return new Response("local only", { status: 401 });
    }
    const ask = (await req.json()) as { words?: string };
    asks.push(ask);
    if (!ask.words) {
      return Response.json({ done: true });
    }
    const lines =
      ask.words === "silent"
        ? [{ kind: "thinking" }]
        : [
            { kind: "thinking" },
            { kind: "step", verb: "Opening", what: "the matter" },
            { kind: "words", text: "In the drawer." },
            {
              answer: {
                acts: [],
                entry: 1,
                kind: "reply",
                refs: [],
                text: "In the drawer.",
              },
              kind: "answer",
            },
          ];
    // Split mid-line, as a stream may arrive.
    const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(text.slice(0, 30)));
          c.enqueue(new TextEncoder().encode(text.slice(30)));
          c.close();
        },
      })
    );
  },
  hostname: "127.0.0.1",
  port: 0,
});
const url = `http://127.0.0.1:${desk.port}/main-session`;
setSettings({ desk: { runtimes: {} } });
afterAll(() => {
  desk.stop(true);
  setSettings({ desk: null });
});

test("his words go to the desk with his key and screen; each streamed line is reported, and the call ends on the answer", async () => {
  const reported: MainSessionLine[] = [];
  const answer = await askDesk(
    { key: "tap-1", screen: { tab: "inbox" }, words: "Where is my passport?" },
    (l) => reported.push(l),
    url
  );
  expect(answer).toMatchObject({ kind: "reply", text: "In the drawer." });
  expect(reported.map((l) => l.kind)).toEqual(["thinking", "step", "words"]);
  expect(asks.at(-1)).toEqual({
    key: "tap-1",
    screen: { tab: "inbox" },
    words: "Where is my passport?",
  });
});

test("keyed Stop relays { key, stop: true } to the desk and returns { done: true }", async () => {
  expect(
    await askDesk({ key: "tap-2", stop: true }, () => undefined, url)
  ).toEqual({ done: true });
  expect(asks.at(-1)).toEqual({ key: "tap-2", stop: true });
});

test("no words is his presence; a desk that is off, ends with no answer, or is gone, answers an error", async () => {
  expect(await askDesk({}, () => undefined, url)).toEqual({ done: true });
  expect(await askDesk({ words: "silent" }, () => undefined, url)).toEqual({
    code: "desk_unreachable",
    kind: "error",
    what: "Life's desk ended with no answer.",
  });
  const gone = await askDesk(
    { words: "Hello" },
    () => undefined,
    "http://127.0.0.1:9/main-session"
  );
  expect(gone).toMatchObject({ code: "desk_unreachable", kind: "error" });
  expect((gone as { what: string }).what).toStartWith(
    "Life's desk can't be reached"
  );
  setSettings({ desk: null });
  expect(await askDesk({ words: "Hello" }, () => undefined, url)).toEqual({
    code: "desk_off",
    kind: "error",
    what: "Desk is off (settings: desk)",
  });
  setSettings({ desk: { runtimes: {} } });
});

test("answer_ask and ask.received refuse his token and any agent but the one `desk.asksAnsweredBy` names", async () => {
  const was = settings();
  setSettings({ ...was, desk: { asksAnsweredBy: "t3-test", runtimes: {} } });
  const bearers = await Promise.all([token({ agent: undefined }), token()]);
  for (const [bearer, args] of bearers.flatMap((b) => [
    [b, { entry: 1, text: "Hi." }] as const,
    // A follow-up too (his yes of 4 Dec 2026): the answerer's alone.
    [b, { entry: 1, follows: true, text: "Found it." }] as const,
  ])) {
    // biome-ignore lint/performance/noAwaitInLoops: each token and word, in turn
    const { json } = await rpc(bearer, "tools/call", {
      arguments: args,
      name: "answer_ask",
    });
    expect(json.result).toMatchObject({ isError: true });
    expect(JSON.stringify(json.result)).toContain("desk.asksAnsweredBy");
    const polled = await rpc(bearer, "events/poll", {
      arguments: {},
      cursor: null,
      name: "ask.received",
    });
    expect(JSON.stringify(polled.json.error)).toContain("desk.asksAnsweredBy");
  }
  setSettings(was);
});
