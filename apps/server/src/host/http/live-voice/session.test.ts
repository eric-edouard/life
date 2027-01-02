import { afterEach, describe, expect, spyOn, test } from "bun:test";

import * as logs from "../../../core/log";
import type {
  LiveVoiceReport,
  LiveVoiceSessionParams,
  LiveVoiceTimings,
} from "./contract";
import { GeminiLiveSession } from "./gemini";
import { OpenAILiveSession } from "./openai";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
});

type Provider = "gemini" | "openai";

const PROVIDERS: readonly Provider[] = ["gemini", "openai"];

const READY = {
  gemini: { setupComplete: {} },
  openai: { type: "session.updated" },
};

/** A provider that sets up at once, unless `answers` is false, and says what the test makes it say. */
function opened(
  provider: Provider,
  options: {
    answer?: Promise<Record<string, unknown>>;
    answers?: boolean;
    report?: (report: LiveVoiceReport) => void;
    setupReply?: Record<string, unknown>;
    timings?: LiveVoiceTimings;
  } = {}
) {
  const reports: LiveVoiceReport[] = [];
  const asks: unknown[] = [];
  const sent: string[] = [];
  const sockets: Bun.ServerWebSocket[] = [];
  const drains: (() => void)[] = [];
  const flushDrains = () => {
    for (const done of drains.splice(0)) done();
  };
  const server = Bun.serve({
    fetch: (req, srv) =>
      srv.upgrade(req) ? undefined : new Response("not ws", { status: 400 }),
    port: 0,
    websocket: {
      close() {
        flushDrains();
      },
      message(ws, raw) {
        const text = String(raw);
        sent.push(text);
        if (options.answers === false) return;
        if (text.includes('"setup"') || text.includes("session.update")) {
          ws.send(JSON.stringify(options.setupReply ?? READY[provider]));
        }
      },
      open(ws) {
        sockets.push(ws);
        if (provider === "openai") {
          ws.send(JSON.stringify({ type: "session.created" }));
        }
      },
      pong() {
        flushDrains();
      },
    },
  });
  servers.push(server);
  const params: LiveVoiceSessionParams = {
    apiKey: "test-key",
    choices: {
      language: "Automatic",
      softTicks: false,
      speed: "Normal",
      voice: "marin",
    },
    greets: false,
    instructions: "You are Life.",
    io: {
      askLife: (ask) => {
        asks.push(ask);
        return options.answer ?? Promise.resolve({ text: "Yes." });
      },
      lookUpName: () => Promise.resolve({ names: [] }),
      report: (report) => {
        reports.push(report);
        options.report?.(report);
      },
    },
    timings: {
      askLifeHeardWaitMs: 0,
      goodbyeHoldMs: 120,
      goodbyeTailMs: 60,
      wsBase: `ws://127.0.0.1:${server.port}`,
      ...options.timings,
    },
  };
  const session =
    provider === "gemini"
      ? new GeminiLiveSession(params)
      : new OpenAILiveSession(params);
  const ping = (ws: Bun.ServerWebSocket) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      drains.push(() => {
        clearTimeout(timer);
        resolve();
      });
      ws.ping();
    });
  const isWsOpen = (ws: Bun.ServerWebSocket | undefined) =>
    ws?.readyState === 1;
  const says = async (...messages: unknown[]): Promise<void> => {
    const ws = sockets.at(-1);
    for (const message of messages) {
      ws?.send(typeof message === "string" ? message : JSON.stringify(message));
    }
    if (ws !== undefined && isWsOpen(ws)) {
      await ping(ws);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (isWsOpen(ws)) await ping(ws);
    } else {
      await Bun.sleep(20);
    }
  };
  return {
    asks,
    sent,
    ended: () => reports.filter((r) => r.kind === "ended"),
    reports,
    says,
    session,
    sockets,
  };
}

const SAYS_GOODBYE: Record<Provider, unknown[]> = {
  gemini: [
    { serverContent: { inputTranscription: { text: "Okay, goodbye." } } },
    {
      toolCall: {
        functionCalls: [{ args: {}, id: "bye", name: "end_conversation" }],
      },
    },
    {
      serverContent: {
        outputTranscription: { text: "Bye!" },
        turnComplete: true,
      },
    },
  ],
  openai: [
    { item_id: "i1", type: "input_audio_buffer.committed" },
    { type: "response.created" },
    { delta: "Bye!", type: "response.output_audio_transcript.delta" },
    {
      arguments: "{}",
      call_id: "bye",
      name: "end_conversation",
      type: "response.function_call_arguments.done",
    },
    { response: { status: "completed" }, type: "response.done" },
  ],
};

/** The voice hangs up before it says a word of its goodbye. */
const HANGS_UP_FIRST: Record<Provider, unknown[]> = {
  gemini: SAYS_GOODBYE.gemini.slice(0, 2),
  openai: SAYS_GOODBYE.openai.filter((_, i) => i !== 2),
};

const STARTS_SPEAKING: Record<Provider, unknown> = {
  gemini: { voiceActivity: { type: "ACTIVITY_START" } },
  openai: { type: "input_audio_buffer.speech_started" },
};
const STOPS_SPEAKING: Record<Provider, unknown> = {
  gemini: { voiceActivity: { type: "ACTIVITY_END" } },
  openai: { type: "input_audio_buffer.speech_stopped" },
};

/** The rest of the words he said goodbye with. */
const LATE_GOODBYE: Record<Provider, unknown[]> = {
  gemini: [{ serverContent: { inputTranscription: { text: " Bye." } } }],
  openai: [
    {
      item_id: "i1",
      transcript: "Okay, goodbye.",
      type: "conversation.item.input_audio_transcription.completed",
    },
  ],
};

const SAYS_WAIT: Record<Provider, unknown[]> = {
  gemini: [{ serverContent: { inputTranscription: { text: "Oh wait." } } }],
  openai: [
    { item_id: "i2", type: "input_audio_buffer.committed" },
    {
      item_id: "i2",
      transcript: "Oh wait.",
      type: "conversation.item.input_audio_transcription.completed",
    },
  ],
};

describe.each(PROVIDERS)("a %s conversation", (provider) => {
  const ask = (id: string, words = "Change the pickup point.") =>
    provider === "gemini"
      ? [
          {
            toolCall: {
              functionCalls: [{ args: { words }, id, name: "ask_life" }],
            },
          },
        ]
      : [
          { type: "response.created" },
          {
            arguments: JSON.stringify({ words }),
            call_id: id,
            name: "ask_life",
            type: "response.function_call_arguments.done",
          },
          { response: { status: "completed" }, type: "response.done" },
        ];

  test("no invented request from room noise or an empty transcript, and no reuse after a real question", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(...ask("missing"));
    expect(live.asks).toEqual([]);
    expect(
      live.sent.some((line) => line.includes("No words to ask Life."))
    ).toBe(true);
    await live.says(
      ...(provider === "openai"
        ? [
            { item_id: "partial", type: "input_audio_buffer.committed" },
            {
              item_id: "partial",
              delta: "Change it",
              type: "conversation.item.input_audio_transcription.delta",
            },
            {
              item_id: "partial",
              transcript: " ",
              type: "conversation.item.input_audio_transcription.completed",
            },
          ]
        : [{ serverContent: { inputTranscription: { text: " " } } }]),
      ...ask("blank")
    );
    expect(live.asks).toEqual([]);
    await live.says(
      STARTS_SPEAKING[provider],
      STOPS_SPEAKING[provider],
      ...SAYS_WAIT[provider],
      ...ask("short", "Wait.")
    );
    expect(live.asks).toEqual([{ reading: "Wait.", words: "Oh wait." }]);
    await live.says(...ask("repeated"));
    expect(live.asks).toHaveLength(1);
    await live.says(
      ...(provider === "gemini"
        ? [
            { serverContent: { turnComplete: true } },
            { serverContent: { inputTranscription: { text: "Which door?" } } },
          ]
        : [
            { type: "input_audio_buffer.committed", item_id: "another" },
            {
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "another",
              transcript: "Which door?",
            },
          ]),
      ...ask("again", "Which door?")
    );
    expect(live.asks.at(-1)).toEqual({ words: "Which door?" });
    live.session.end();
  });

  test("invalid tool arguments cannot dispatch even with a transcript", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(...SAYS_WAIT[provider], ...ask("invalid", " "));
    expect(live.asks).toEqual([]);
    live.session.end();
  });

  test("closing or cancelling an unconfirmed tool call never dispatches it", async () => {
    const live = opened(provider, { timings: { askLifeHeardWaitMs: 120 } });
    await live.session.start();
    if (provider === "gemini") {
      await live.says(...SAYS_WAIT[provider], ...ask("old"), {
        toolCallCancellation: { ids: ["old"] },
      });
    } else {
      await live.says(
        { item_id: "unfinished", type: "input_audio_buffer.committed" },
        ...ask("old")
      );
      live.session.end();
    }
    await Bun.sleep(160);
    expect(live.asks).toEqual([]);
    live.session.end();
  });

  if (provider === "gemini") {
    test("a rejected typed request cannot replace later speech", async () => {
      const live = opened(provider);
      await live.session.start();
      live.session.read("Which entrance?");
      await live.says(
        ...ask("invalid", " "),
        { serverContent: { turnComplete: true } },
        ...SAYS_WAIT[provider],
        ...ask("next", "Oh wait.")
      );
      expect(live.asks).toEqual([{ words: "Oh wait." }]);
      live.session.end();
    });

    test("an old tool call gets an error and a correction can be asked as soon as the voice is interrupted", async () => {
      const live = opened(provider);
      await live.session.start();
      await live.says({
        serverContent: { outputTranscription: { text: "Take the stairs." } },
      });
      live.session.read("Find the ramp.");
      await live.says(
        ...ask("old"),
        { serverContent: { interrupted: true } },
        ...ask("next", "Find the ramp.")
      );
      expect(
        live.sent.some(
          (line) => line.includes('"id":"old"') && line.includes('"error"')
        )
      ).toBe(true);
      expect(live.asks).toEqual([{ words: "Find the ramp." }]);
      live.session.end();
    });
  }

  test("a typed correction stays separate when old audio arrives late", async () => {
    const live = opened(provider);
    await live.session.start();
    live.session.read("Which entrance?");
    await live.says(
      ...LATE_GOODBYE[provider],
      ...ask("typed", "Which entrance?")
    );
    expect(live.asks).toEqual([{ words: "Which entrance?" }]);
    live.session.end();
  });

  test("a typed correction survives the prior turn's interruption, then speech works again", async () => {
    const live = opened(provider);
    await live.session.start();
    const says = (text: string) =>
      provider === "gemini"
        ? { serverContent: { outputTranscription: { text } } }
        : { type: "response.output_audio_transcript.delta", delta: text };
    if (provider === "openai") await live.says({ type: "response.created" });
    await live.says(says("Take the "));
    live.session.read("Find the ramp.");
    await live.says(
      says("stairs."),
      ...(provider === "gemini"
        ? [
            { serverContent: { interrupted: true } },
            { serverContent: { turnComplete: true } },
          ]
        : [{ type: "response.done", response: { status: "cancelled" } }]),
      ...ask("typed", "Find the ramp.")
    );
    expect(live.asks).toEqual([{ words: "Find the ramp." }]);
    if (provider === "gemini")
      await live.says({ serverContent: { turnComplete: true } });
    await live.says(...SAYS_WAIT[provider], ...ask("spoken", "Oh wait."));
    expect(live.asks).toEqual([
      { words: "Find the ramp." },
      { words: "Oh wait." },
    ]);
    live.session.end();
  });

  test("a cut while waiting for transcription cannot borrow the next question", async () => {
    const live = opened(provider, { timings: { askLifeHeardWaitMs: 40 } });
    await live.session.start();
    await live.says(
      ...ask("old"),
      STARTS_SPEAKING[provider],
      ...SAYS_WAIT[provider]
    );
    await Bun.sleep(60);
    expect(live.asks).toEqual([]);
    await live.says(...ask("next", "Wait."));
    await Bun.sleep(60);
    expect(live.asks).toEqual([{ reading: "Wait.", words: "Oh wait." }]);
    live.session.end();
  });

  test("a cut drops trailing audio and transcript but preserves the next reply", async () => {
    const live = opened(provider);
    await live.session.start();
    const speak = (text: string, pcm: string) =>
      provider === "gemini"
        ? [
            {
              serverContent: {
                outputTranscription: { text },
                modelTurn: { parts: [{ inlineData: { data: pcm } }] },
              },
            },
          ]
        : [
            { type: "response.output_audio.delta", delta: pcm },
            { type: "response.output_audio_transcript.delta", delta: text },
          ];
    const start = provider === "gemini" ? [] : [{ type: "response.created" }];
    await live.says(
      ...start,
      ...speak("Turn left", "AQI="),
      STARTS_SPEAKING[provider],
      ...(provider === "gemini"
        ? [{ serverContent: { interrupted: true } }]
        : []),
      ...speak("at the stairs", "AwQ="),
      provider === "gemini"
        ? { serverContent: { turnComplete: true } }
        : { type: "response.done", response: { status: "cancelled" } },
      STOPS_SPEAKING[provider],
      ...SAYS_WAIT[provider],
      ...start,
      ...speak("Ramp ahead", "BQY=")
    );
    expect(live.reports.filter((r) => r.kind === "interrupted")).toHaveLength(
      1
    );
    expect(
      live.reports.filter((r) => r.kind === "sound").map((r) => r.pcm)
    ).toEqual(["AQI=", "BQY="]);
    expect(
      live.reports.flatMap((r) => (r.kind === "said" ? [r.text] : []))
    ).toEqual(["Turn left", "Ramp ahead"]);
    live.session.end();
  });

  if (provider === "openai") {
    const creates = (live: ReturnType<typeof opened>) =>
      live.sent.filter((line) => line.includes('"type":"response.create"'));
    const moving = async () => {
      const result = Promise.withResolvers<Record<string, unknown>>();
      const live = opened(provider, {
        answer: result.promise,
        timings: { responseHoldMs: 120 },
      });
      await live.session.start();
      const words =
        "Walking through the crowd. Last shuttle in two minutes. Find the stop and save my receipt.";
      await live.says(
        { type: "input_audio_buffer.committed", item_id: "first" },
        {
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "first",
          transcript: words,
        },
        ...ask("directions", words)
      );
      expect(live.asks).toEqual([{ words }]);
      return {
        live,
        finish: () =>
          result.resolve({
            text: "Stop moved to the east ramp. Receipt saved.",
          }),
      };
    };

    test("a noisy cut cannot replay a queued result or borrow the next request", async () => {
      const { live, finish } = await moving();
      await live.says(
        { type: "response.created" },
        {
          type: "response.output_audio_transcript.delta",
          delta: "The old stop",
        }
      );
      finish();
      await live.says();
      expect(creates(live)).toHaveLength(0);
      await live.says(STARTS_SPEAKING.openai, {
        type: "response.done",
        response: { status: "cancelled" },
      });
      expect(creates(live)).toHaveLength(0);
      await live.says(
        STOPS_SPEAKING.openai,
        { type: "input_audio_buffer.committed", item_id: "noise" },
        ...ask("noise", "Move the pickup.")
      );
      expect(live.asks).toHaveLength(1);
      expect(
        live.sent.some((line) => line.includes("No words to ask Life."))
      ).toBe(true);
      await live.says(
        STARTS_SPEAKING.openai,
        STOPS_SPEAKING.openai,
        ...SAYS_WAIT.openai,
        { type: "response.created" },
        { type: "response.output_audio_transcript.delta", delta: "East ramp." },
        { type: "response.done", response: { status: "completed" } }
      );
      expect(
        live.reports.flatMap((r) => (r.kind === "said" ? [r.text] : []))
      ).toEqual(["The old stop", "East ramp."]);
      live.session.end();
    });

    test("a result arriving during speech joins the automatic answer once", async () => {
      const { live, finish } = await moving();
      await live.says(STARTS_SPEAKING.openai);
      finish();
      await live.says();
      expect(
        live.sent.filter((line) => line.includes("east ramp"))
      ).toHaveLength(1);
      expect(creates(live)).toHaveLength(0);
      await live.says(
        STOPS_SPEAKING.openai,
        ...SAYS_WAIT.openai,
        { type: "response.created" },
        { type: "response.done", response: { status: "completed" } }
      );
      await Bun.sleep(150);
      expect(creates(live)).toHaveLength(0);
      live.session.end();
    });

    test("a late old response cannot stop or speak over a new one", async () => {
      const live = opened(provider);
      await live.session.start();
      await live.says(
        { type: "response.created", response: { id: "old" } },
        STARTS_SPEAKING.openai,
        STOPS_SPEAKING.openai,
        ...SAYS_WAIT.openai,
        { type: "response.created", response: { id: "next" } },
        {
          type: "response.output_audio.delta",
          response_id: "old",
          delta: "AQI=",
        },
        { type: "response.done", response: { id: "old", status: "cancelled" } },
        {
          type: "response.output_audio.delta",
          response_id: "next",
          delta: "AwQ=",
        },
        { type: "response.done", response: { id: "next", status: "completed" } }
      );
      expect(live.reports.filter((r) => r.kind === "sound")).toEqual([
        { kind: "sound", pcm: "AwQ=" },
      ]);
      live.session.end();
    });

    test("overlapping response errors leave just one pending reply", async () => {
      const live = opened(provider);
      await live.session.start();
      const overlap = {
        type: "error",
        error: { code: "conversation_already_has_active_response" },
      };
      await live.says({ type: "response.created" }, overlap, overlap, {
        type: "response.done",
        response: { status: "completed" },
      });
      expect(creates(live)).toHaveLength(1);
      live.session.end();
    });

    test("a muted microphone cannot strand a result", async () => {
      const { live, finish } = await moving();
      await live.says(STARTS_SPEAKING.openai);
      finish();
      await live.says();
      expect(creates(live)).toHaveLength(0);
      live.session.hear("AQI=");
      await Bun.sleep(150);
      expect(creates(live)).toHaveLength(1);
      live.session.end();
    });
  }

  test("hangs up after its goodbye", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(...SAYS_GOODBYE[provider]);
    expect(live.ended()).toEqual([]);
    await Bun.sleep(100);
    expect(live.ended()).toEqual([{ kind: "ended", reason: "goodbye" }]);
  });

  test("goes on when he speaks again before it hung up", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(...SAYS_GOODBYE[provider]);
    await live.says(STARTS_SPEAKING[provider]);
    // He speaks far longer than the hang-up would have waited, and his words come only once he stopped.
    await Bun.sleep(200);
    await live.says(STOPS_SPEAKING[provider], ...SAYS_WAIT[provider]);
    await Bun.sleep(200);
    expect(live.ended()).toEqual([]);
    // A second goodbye still ends it.
    await live.says(...SAYS_GOODBYE[provider]);
    await Bun.sleep(150);
    expect(live.ended()).toEqual([{ kind: "ended", reason: "goodbye" }]);
  });

  test("goes on when he speaks again before the voice said its goodbye", async () => {
    const live = opened(provider, { timings: { goodbyeDrainMs: 100 } });
    await live.session.start();
    await live.says(...HANGS_UP_FIRST[provider]);
    await live.says(STARTS_SPEAKING[provider], STOPS_SPEAKING[provider]);
    await live.says(...SAYS_WAIT[provider]);
    await Bun.sleep(200);
    expect(live.ended()).toEqual([]);
    expect(live.reports.findLast((r) => r.kind === "heard")).toEqual({
      kind: "heard",
      text: "Oh wait.",
    });
  });

  test("a goodbye transcribed late still hangs up", async () => {
    const live = opened(provider, { timings: { goodbyeDrainMs: 100 } });
    await live.session.start();
    await live.says(...HANGS_UP_FIRST[provider]);
    await live.says(...LATE_GOODBYE[provider]);
    await Bun.sleep(150);
    expect(live.ended()).toEqual([{ kind: "ended", reason: "goodbye" }]);
  });

  test("hangs up all the same when the sound was no words", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(...SAYS_GOODBYE[provider]);
    await live.says(STARTS_SPEAKING[provider], STOPS_SPEAKING[provider]);
    expect(live.ended()).toEqual([]);
    await Bun.sleep(200);
    expect(live.ended()).toEqual([{ kind: "ended", reason: "goodbye" }]);
  });

  test("timing markers cover detected speech end and only the first audio frame per reply", async () => {
    const live = opened(provider);
    await live.session.start();
    const audio =
      provider === "openai"
        ? { type: "response.output_audio.delta", delta: "AQI=" }
        : {
            serverContent: {
              modelTurn: { parts: [{ inlineData: { data: "AQI=" } }] },
            },
          };
    await live.says(
      STARTS_SPEAKING[provider],
      STOPS_SPEAKING[provider],
      ...(provider === "openai" ? [{ type: "response.created" }] : []),
      audio,
      audio
    );
    expect(live.reports.filter((r) => r.kind === "timing")).toEqual([
      { kind: "timing", phase: "speech-stopped" },
      { kind: "timing", phase: "audio-started" },
    ]);
    live.session.end();
  });

  test("survives frames that are not what the provider promised", async () => {
    const live = opened(provider);
    await live.session.start();
    await live.says(
      "not json",
      "[]",
      "null",
      { toolCall: { functionCalls: [null, 3, { name: 4 }] } },
      { serverContent: { modelTurn: { parts: [null, { inlineData: 1 }] } } },
      { type: "response.done" },
      { delta: 5, type: "response.output_audio.delta" }
    );
    expect(live.ended()).toEqual([]);
    live.session.end();
  });

  test("a failure inside it ends this conversation, and nothing else", async () => {
    const live = opened(provider, {
      report: (report) => {
        if (report.kind === "heard") throw new Error("broken listener");
      },
    });
    await live.session.start();
    await live.says(...SAYS_WAIT[provider]);
    expect(live.ended()).toEqual([
      {
        kind: "ended",
        message: "The voice stopped unexpectedly.",
        reason: "failed",
      },
    ]);
  });

  test("only the provider's structured key refusal ends setup or a running session for key repair", async () => {
    const frame = (code: string) => {
      const message = "Invalid API key test-key";
      if (provider === "openai")
        return { error: { code, message }, type: "error" };
      return {
        error: {
          code: 400,
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              domain: "googleapis.com",
              metadata: { service: "generativelanguage.googleapis.com" },
              reason: code,
            },
          ],
          message,
        },
      };
    };
    const refused = frame(
      provider === "openai" ? "invalid_api_key" : "API_KEY_INVALID"
    );
    const ended = [
      { kind: "ended", reason: "failed", setup: "refused_key" } as const,
    ];
    const starting = opened(provider, { setupReply: refused });
    await expect(starting.session.start()).rejects.toThrow("refused_key");
    expect(starting.ended()).toEqual(ended);
    const running = opened(provider);
    await running.session.start();
    await running.says(refused);
    expect(running.ended()).toEqual(ended);

    for (const code of [
      "authentication_error",
      "insufficient_quota",
      "API_KEY_SERVICE_BLOCKED",
      "",
    ]) {
      const live = opened(provider);
      await live.session.start();
      await live.says(frame(code));
      expect(live.ended().some((r) => r.setup !== undefined)).toBe(false);
      expect(JSON.stringify(live.ended())).not.toContain("test-key");
      live.session.end();
    }
  });

  test("a provider that never answers gives up", async () => {
    const live = opened(provider, {
      answers: false,
      timings: { setupTimeoutMs: 50 },
    });
    await expect(live.session.start()).rejects.toThrow("setup timed out");
    await Bun.sleep(100);
    expect(live.ended()).toEqual([]);
  });

  test("a socket that closes ends it once, and one closed while opening never starts", async () => {
    const live = opened(provider);
    await live.session.start();
    const lines = spyOn(logs, "log");
    const lost = () =>
      lines.mock.calls.filter(([kind]) => kind === "live-voice.provider-lost");
    try {
      live.sockets.at(-1)?.close(4001, "private words");
      await Bun.sleep(30);
      live.session.end();
      expect(live.ended()).toEqual([{ kind: "ended", reason: "provider" }]);
      expect(lost()).toEqual([
        ["live-voice.provider-lost", { code: 4001, how: "closed" }],
      ]);
    } finally {
      lines.mockRestore();
    }

    const slow = opened(provider, { answers: false });
    const starting = slow.session.start().then(
      () => "started",
      () => "refused"
    );
    await Bun.sleep(30);
    slow.session.end();
    expect(await starting).toBe("refused");
    expect(slow.ended()).toEqual([]);
  });
});

test("the log keeps a provider error's code, never its words", async () => {
  const lines = spyOn(logs, "log");
  try {
    const live = opened("openai");
    await live.session.start();
    await live.says({
      error: { code: "session_expired", message: "private words" },
      type: "error",
    });
    expect(
      lines.mock.calls.filter(([kind]) => kind === "live-voice.provider-lost")
    ).toEqual([
      ["live-voice.provider-lost", { code: "session_expired", how: "error" }],
    ]);
  } finally {
    lines.mockRestore();
  }
});
