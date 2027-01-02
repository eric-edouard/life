import { afterAll, expect, test } from "bun:test";

import { z } from "zod";

import { setSettings } from "../../core/settings";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { localKey } from "../connector/local-key";
import { askLifeMainSession } from "./tools/agent-tools";

// `ask_life`'s relay against a made-up agent service on a port of its own (never the live agent tool server): the key it shows, each
// streamed line reported, the answer returned, presence (or Stop, or a reaction) as JSON, an agent service gone or silent answering an error.

const AskBody = z
  .object({ key: z.string().optional(), words: z.string().optional() })
  .loose();

const asks: unknown[] = [];
let releaseBrokenStream: (() => void) | undefined;
const agentService = Bun.serve({
  async fetch(req) {
    if (req.headers.get("authorization") !== `Bearer ${localKey()}`) {
      return new Response("local only", { status: 401 });
    }
    const raw: unknown = await req.json();
    const ask = AskBody.parse(raw);
    asks.push(ask);
    if (ask.words === undefined || ask.words === "") {
      if (ask.key === "bad-json") {
        return new Response("not-json", { status: 200 });
      }
      return Response.json({ done: true });
    }
    if (ask.words === "truncated") {
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(
                '{"kind":"thinking"}\n{"kind":"words","text":"cut'
              )
            );
            c.close();
          },
        })
      );
    }
    if (ask.words === "broken-stream") {
      let sent = false;
      const firstLineSeen = new Promise<void>((resolve) => {
        releaseBrokenStream = resolve;
      });
      return new Response(
        new ReadableStream({
          cancel() {
            releaseBrokenStream?.();
          },
          async pull(c) {
            if (!sent) {
              sent = true;
              c.enqueue(new TextEncoder().encode('{"kind":"thinking"}\n'));
              return;
            }
            await firstLineSeen;
            c.error(new Error("socket reset"));
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } }
      );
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
const url = `http://127.0.0.1:${agentService.port}/main-session`;
setSettings({ agentService: {} });
afterAll(() => {
  void agentService.stop(true);
  setSettings({ agentService: null });
});

test("his words go to the agent service with his key and screen; each streamed line is reported, and the call ends on the answer", async () => {
  const reported: MainSessionLine[] = [];
  const answer = await askLifeMainSession(
    {
      key: "tap-1",
      screen: { tab: "messaging" },
      words: "Where is my passport?",
    },
    (l) => {
      reported.push(l);
    },
    url
  );
  expect(answer).toMatchObject({ kind: "reply", text: "In the drawer." });
  expect(reported.map((l) => l.kind)).toEqual(["thinking", "step", "words"]);
  expect(asks.at(-1)).toEqual({
    key: "tap-1",
    screen: { tab: "messaging" },
    words: "Where is my passport?",
  });
});

test("keyed Stop relays { key, stop: true } to the agent service and returns { done: true }", async () => {
  expect(
    await askLifeMainSession({ key: "tap-2", stop: true }, () => undefined, url)
  ).toEqual({ done: true });
  expect(asks.at(-1)).toEqual({ key: "tap-2", stop: true });
});

test("no words is his presence; an agent service that is off, ends with no answer, or is gone, answers an error", async () => {
  expect(await askLifeMainSession({}, () => undefined, url)).toEqual({
    done: true,
  });
  expect(
    await askLifeMainSession({ words: "silent" }, () => undefined, url)
  ).toEqual({
    code: "agent_service_unreachable",
    kind: "error",
    what: "Life’s agent service ended with no answer.",
  });
  const gone = await askLifeMainSession(
    { words: "Hello" },
    () => undefined,
    "http://127.0.0.1:9/main-session"
  );
  expect(gone).toMatchObject({
    code: "agent_service_unreachable",
    kind: "error",
  });
  expect("kind" in gone && gone.kind === "error" ? gone.what : "").toStartWith(
    "Life’s agent service can't be reached"
  );
});

test("only an actual ask with no previous service choice offers setup, and neither off state starts an agent", async () => {
  const count = asks.length;
  try {
    setSettings({ agentService: null });
    const ask = () =>
      askLifeMainSession({ words: "Hello" }, () => undefined, url);
    expect(await ask()).toEqual({
      kind: "error",
      action: "set_up_ai",
      what: "Set up AI to ask Life questions.",
    });
    expect(
      await askLifeMainSession(
        { key: "stop", stop: true },
        () => undefined,
        url
      )
    ).toEqual({
      code: "agent_service_off",
      kind: "error",
      what: "Run agents is off (settings: agentService)",
    });
    setSettings({ agentService: { off: true }, aiDeferred: true });
    expect(await ask()).toEqual({
      kind: "error",
      code: "agent_service_off",
      what: "Automatic work is off, so Life can’t answer.",
    });
    expect(asks).toHaveLength(count);
  } finally {
    setSettings({ agentService: {}, aiDeferred: null });
  }
});

test("truncated NDJSON, broken stream, and unreadable non-ask JSON return MainSessionAnswer errors instead of throwing", async () => {
  const reported: MainSessionLine[] = [];
  const truncated = await askLifeMainSession(
    { words: "truncated" },
    (l) => {
      reported.push(l);
    },
    url
  );
  expect(reported.map((l) => l.kind)).toEqual(["thinking"]);
  expect(truncated).toMatchObject({
    code: "agent_service_unreachable",
    kind: "error",
  });
  expect(
    "kind" in truncated && truncated.kind === "error" ? truncated.what : ""
  ).toStartWith("Life’s agent service stream broke:");

  const brokenReported: MainSessionLine[] = [];
  const broken = await askLifeMainSession(
    { words: "broken-stream" },
    (l) => {
      brokenReported.push(l);
      releaseBrokenStream?.();
    },
    url
  );
  expect(brokenReported.map((l) => l.kind)).toEqual(["thinking"]);
  expect(broken).toMatchObject({
    code: "agent_service_unreachable",
    kind: "error",
  });
  expect(
    "kind" in broken && broken.kind === "error" ? broken.what : ""
  ).toStartWith("Life’s agent service stream broke:");

  const badJson = await askLifeMainSession(
    { key: "bad-json", stop: true },
    () => undefined,
    url
  );
  expect(badJson).toMatchObject({
    code: "agent_service_unreachable",
    kind: "error",
  });
  expect(
    "kind" in badJson && badJson.kind === "error" ? badJson.what : ""
  ).toStartWith("Life’s agent service sent an unreadable response:");
});
