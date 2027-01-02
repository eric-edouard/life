import { afterEach, describe, expect, test } from "bun:test";

import { z } from "zod";

import { LiveVoiceVoicesResponse } from "../../../wire/live-voice";
import type { LiveVoiceReport } from "./contract";
import { GeminiLiveSession, sampleGeminiVoice } from "./gemini";
import {
  fetchGeminiVoices,
  languageOfVoice,
  listGeminiVoices,
} from "./gemini-voices";
import { buildSoftTickPcm } from "./session";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  while (servers.length > 0) {
    void servers.pop()?.stop(true);
  }
});

describe("Gemini live voice", () => {
  test("soft tick matches spec, and every voice is listed", () => {
    // Item 11: Soft tick is 40 ms @ 24 kHz (960 samples = 1920 bytes), peak ~0.018 of full scale (~590).
    const tickBuf = Buffer.from(buildSoftTickPcm(), "base64");
    expect(tickBuf.byteLength).toBe(960 * 2);
    let peak = 0;
    for (let i = 0; i < tickBuf.byteLength; i += 2) {
      peak = Math.max(peak, Math.abs(tickBuf.readInt16LE(i)));
    }
    expect(peak).toBeGreaterThan(400);
    expect(peak).toBeLessThanOrEqual(600);

    // Named voices speak any language; the numbered ones are named by how they sound, with what the filters need.
    const listed = listGeminiVoices([
      {
        description:
          "Soft, calm voice with a higher pitch. Recommended for quiet storytelling.",
        display_name: "Aoede",
        gender: "female",
        id: "aoede",
        language_code: "en-US",
        pitch: "high",
      },
      { description: "Old", display_name: "Aoede 2", id: "aoede-2" },
      {
        description:
          "53-year-old Advisor from Montreal, Canada. Speaks French. Voice is textured and soothing.",
        display_name: "Authoritative Advisor 7",
        gender: "female",
        id: "fr-ca-advisor-7",
        language_code: "fr-CA",
        pitch: "medium",
      },
      { display_name: "Tutor 9", id: "voices/de-DE-tutor-9" },
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `ja-jp-tutor-${i}`,
        language_code: "ja-JP",
      })),
    ]);
    expect(listed.slice(0, 3)).toEqual([
      {
        detail: "Soft, calm",
        gender: "female",
        id: "aoede",
        name: "Aoede",
        pitch: "high",
      },
      {
        age: 53,
        gender: "female",
        id: "fr-ca-advisor-7",
        language: "fr-CA",
        name: "Textured and soothing",
        pitch: "medium",
        place: "Montreal",
      },
      { id: "de-de-tutor-9", language: "de-de", name: "Tutor 9" },
    ]);
    expect(listed).toHaveLength(43);
    expect(() =>
      LiveVoiceVoicesResponse.parse({ voices: listed })
    ).not.toThrow();
    expect(languageOfVoice("fr-ca-advisor-7")).toBe("French");
    expect(languageOfVoice("aoede")).toBeUndefined();
  });

  test("handles split transcription around ask_life, scheduling on functionResponse, sync binary order, languageCode, quiet ticks, renewal and goodbye", async () => {
    const setups: unknown[] = [];
    const clientMessages: Record<string, unknown>[] = [];
    const sockets: Bun.ServerWebSocket[] = [];

    const server = Bun.serve({
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("not ws", { status: 400 });
      },
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          if (typeof parsed !== "object" || parsed === null) return;
          const msg = Object.fromEntries(Object.entries(parsed));
          clientMessages.push(msg);
          if ("setup" in msg) {
            setups.push(msg.setup);
            ws.send(JSON.stringify({ setupComplete: {} }));
          }
        },
        open(ws) {
          sockets.push(ws);
        },
      },
    });
    servers.push(server);

    const reports: LiveVoiceReport[] = [];
    const askedLife: unknown[] = [];
    let resolveAsk: ((v: Record<string, unknown>) => void) | undefined;
    let fakeNow = 10_000;

    const session = new GeminiLiveSession({
      apiKey: "test-key",
      greets: false,
      instructions: "You are Life.",
      io: {
        askLife: (ask) => {
          askedLife.push(ask);
          return new Promise((resolve) => {
            resolveAsk = resolve;
          });
        },
        lookUpName: () => Promise.resolve({ names: [] }),
        report: (report) => {
          reports.push(report);
        },
      },
      timings: {
        askLifeHeardWaitMs: 200,
        goodbyeTailMs: 0,
        now: () => fakeNow,
        quietBeforeTickMs: 1_500,
        tickIntervalMs: 30,
        wsBase: `ws://127.0.0.1:${server.port}`,
      },
      choices: {
        language: "English (UK)",
        softTicks: true,
        speed: "Faster",
        voice: "aoede",
      },
    });

    const started = await session.start();
    expect(started).toEqual({ speed: 1.15 });
    expect(setups).toHaveLength(1);
    // Item 8: languageCode sent in speechConfig.
    expect(setups[0]).toMatchObject({
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          languageCode: "en-GB",
          voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } },
        },
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      },
      model: "models/gemini-live-1",
    });
    // No list of names a transcriber could write down as his words.
    expect(setups[0]).toMatchObject({ inputAudioTranscription: {} });
    expect(JSON.stringify(setups[0])).not.toContain("customVocabulary");

    const ws1 = sockets[0];
    if (ws1 === undefined) throw new Error("missing socket 1");

    const waitFor = async (ready: () => boolean) => {
      for (let i = 0; i < 400 && !ready(); i += 1) {
        await Bun.sleep(5);
      }
      expect(ready()).toBe(true);
    };

    // Item 5: Transcription split around the ask_life tool call.
    ws1.send(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "Did Nora " } },
      })
    );
    ws1.send(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              args: { words: "model paraphrase" },
              id: "call_1",
              name: "ask_life",
            },
          ],
        },
      })
    );
    await waitFor(() =>
      reports.some((n) => n.kind === "heard" && n.text.trim() === "Did Nora")
    );
    // Trailing piece lands after toolCall (within the 200 ms wait window).
    ws1.send(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "answer?" } },
      })
    );
    await waitFor(() => askedLife.length === 1);
    expect(askedLife).toEqual([
      { reading: "model paraphrase", words: "Did Nora answer?" },
    ]);
    // Same-turn trailing heard pieces stay on the unbroken line (not reset by ask_life).
    ws1.send(
      JSON.stringify({
        serverContent: { inputTranscription: { text: " Please." } },
      })
    );
    await waitFor(() =>
      reports.some(
        (n) => n.kind === "heard" && n.text === "Did Nora answer? Please."
      )
    );
    const heardLines = reports.flatMap((n) =>
      n.kind === "heard" ? [n.text] : []
    );
    expect(heardLines.at(-1)).toBe("Did Nora answer? Please.");

    // Item 11: No soft tick within 1.5 s of last word; emits once quiet > 1.5 s.
    const tickPcm = buildSoftTickPcm();
    const hasTick = () =>
      reports.some((n) => n.kind === "sound" && n.pcm === tickPcm);
    await Bun.sleep(60);
    expect(hasTick()).toBe(false);
    fakeNow += 2_000;
    await waitFor(hasTick);
    expect(hasTick()).toBe(true);

    // Item 6: scheduling is on the functionResponse object itself, beside response (NOT inside response).
    resolveAsk?.({ text: "Yes, she said 7pm." });
    await waitFor(() => clientMessages.some((m) => "toolResponse" in m));
    const askRespMsg = clientMessages.find((m) => "toolResponse" in m);
    expect(askRespMsg).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "call_1",
            name: "ask_life",
            response: { text: "Yes, she said 7pm." },
            scheduling: "WHEN_IDLE",
          },
        ],
      },
    });

    // Item 7: Binary ArrayBuffer messages decode synchronously in strict order.
    const pcmA = Buffer.from([1, 0, 2, 0]).toString("base64");
    const pcmB = Buffer.from([3, 0, 4, 0]).toString("base64");
    ws1.send(
      Buffer.from(
        JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: pcmA } }] },
          },
        })
      )
    );
    ws1.send(
      Buffer.from(
        JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: pcmB } }] },
          },
        })
      )
    );
    await Bun.sleep(30);
    const sounds = reports
      .filter((n) => n.kind === "sound")
      .map((n) => n.pcm)
      .filter((p) => p !== tickPcm && p.length > 0);
    expect(sounds).toEqual([pcmA, pcmB]);

    // Barge-in emits liveVoice.interrupted.
    ws1.send(JSON.stringify({ serverContent: { interrupted: true } }));
    await Bun.sleep(20);
    expect(reports.some((n) => n.kind === "interrupted")).toBe(true);

    // Session resumption + goAway opens a second socket with the handle.
    ws1.send(
      JSON.stringify({
        sessionResumptionUpdate: { newHandle: "handle_abc", resumable: true },
      })
    );
    ws1.send(JSON.stringify({ goAway: { timeLeft: "5s" } }));
    await Bun.sleep(60);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    expect(setups[1]).toMatchObject({
      sessionResumption: { handle: "handle_abc" },
    });

    // Item 6 & 10: Goodbye sends SILENT beside response and resolves on turnComplete.
    const ws2 = sockets[1];
    if (ws2 === undefined) throw new Error("missing socket 2");
    ws2.send(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { args: {}, id: "call_bye", name: "end_conversation" },
          ],
        },
      })
    );
    await Bun.sleep(30);
    expect(reports.some((n) => n.kind === "ended")).toBe(false);
    const byeRespMsg = clientMessages.findLast((m) => "toolResponse" in m);
    expect(byeRespMsg).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "call_bye",
            name: "end_conversation",
            response: { ok: true },
            scheduling: "SILENT",
          },
        ],
      },
    });
    ws2.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await Bun.sleep(30);
    expect(reports.at(-1)).toEqual({
      kind: "ended",
      reason: "goodbye",
    });
  });

  test("only what the voice answered by itself is an exchange: no question to Life, no telling of its answer, no goodbye; a cut one keeps what was spoken; news wait for silence", async () => {
    const sent: Record<string, unknown>[] = [];
    let socket: Bun.ServerWebSocket | undefined;
    const server = Bun.serve({
      fetch: (req, srv) =>
        srv.upgrade(req) ? undefined : new Response("not ws", { status: 400 }),
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          const msg = z.record(z.string(), z.unknown()).parse(parsed);
          if ("setup" in msg) ws.send(JSON.stringify({ setupComplete: {} }));
          else sent.push(msg);
        },
        open(ws) {
          socket = ws;
        },
      },
    });
    servers.push(server);
    const exchanges: unknown[] = [];
    let answer: ((v: Record<string, unknown>) => void) | undefined;
    const session = new GeminiLiveSession({
      apiKey: "test-key",
      greets: false,
      instructions: "You are Life.",
      io: {
        askLife: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
        lookUpName: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
        report: (report) => {
          if (report.kind === "exchanged") exchanges.push(report);
        },
      },
      timings: {
        askLifeHeardWaitMs: 0,
        wsBase: `ws://127.0.0.1:${server.port}`,
      },
      choices: {
        language: "Automatic",
        softTicks: false,
        speed: "Normal",
        voice: "aoede",
      },
    });
    await session.start();
    const says = async (...contents: Record<string, unknown>[]) => {
      for (const serverContent of contents) {
        socket?.send(JSON.stringify({ serverContent }));
      }
      await Bun.sleep(20);
    };
    const heard = (text: string) => ({ inputTranscription: { text } });
    const said = (text: string) => ({ outputTranscription: { text } });
    const sound = {
      modelTurn: {
        parts: [{ inlineData: { data: Buffer.alloc(4).toString("base64") } }],
      },
    };
    const done = { turnComplete: true };
    const calls = async (name: string) => {
      socket?.send(
        JSON.stringify({
          toolCall: {
            functionCalls: [{ args: { words: "q" }, id: "c", name }],
          },
        })
      );
      await Bun.sleep(20);
    };
    const exchange = (h: string, s: string) => ({
      heard: h,
      kind: "exchanged",
      said: s,
    });

    await says(
      heard("Thanks, "),
      heard("you're great."),
      said("Any "),
      said("time."),
      done
    );
    expect(exchanges.splice(0)).toEqual([
      exchange("Thanks, you're great.", "Any time."),
    ]);

    // A greeting answers nothing he said.
    await says(said("Hello!"), done);
    // A question to Life, then the telling of its answer.
    await says(heard("Is Nora in?"), said("Let me look."));
    await calls("ask_life");
    await says(done);
    // He chats while it looks: that is the voice's own.
    await says(heard("Nice day."), said("It is."), done);
    expect(exchanges.splice(0)).toEqual([exchange("Nice day.", "It is.")]);
    answer?.({ text: "She is in." });
    await Bun.sleep(20);
    await says(heard("So?"), said("She is in."), done);
    expect(exchanges).toEqual([]);

    // Cut off by new words, which then open the next turn even when the cut turn completes late.
    await says(
      heard("Tell me a joke."),
      said("A horse walks"),
      heard("Stop."),
      {
        interrupted: true,
      },
      done
    );
    expect(exchanges.splice(0)).toEqual([
      exchange("Tell me a joke.", "A horse walks"),
    ]);
    await says(said("Okay."), done);
    expect(exchanges.splice(0)).toEqual([exchange("Stop.", "Okay.")]);

    // An answer that arrives while it speaks is told after a cut, which completes late: still Life's words, not its own.
    await says(heard("And Tom?"));
    await calls("ask_life");
    await says(done);
    await says(heard("Nice."), sound, said("It is, "));
    answer?.({ text: "Tom is in." });
    await Bun.sleep(20);
    await says(heard("Wait."), { interrupted: true }, done);
    expect(exchanges.splice(0)).toEqual([exchange("Nice.", "It is,")]);
    await says(said("Tom is in."), done);
    expect(exchanges).toEqual([]);

    // A name is looked up inside the turn, which stays the voice's own.
    sent.length = 0;
    await says(heard("Is it Janik?"));
    await calls("look_up_name");
    answer?.({ names: ["Yannick"] });
    await Bun.sleep(20);
    expect(sent).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "c",
              name: "look_up_name",
              response: { names: ["Yannick"] },
            },
          ],
        },
      },
    ]);
    await says(said("Yannick, yes."), done);
    expect(exchanges.splice(0)).toEqual([
      exchange("Is it Janik?", "Yannick, yes."),
    ]);

    // News while it speaks wait for the end of its turn, and never ask for an answer.
    sent.length = 0;
    await says(heard("Hm."), sound);
    session.context("Answered: The report is ready.");
    await Bun.sleep(20);
    expect(sent).toEqual([]);
    await says(done);
    expect(sent).toEqual([
      {
        clientContent: {
          turnComplete: false,
          turns: [
            {
              parts: [{ text: "[Chat]\nAnswered: The report is ready." }],
              role: "user",
            },
          ],
        },
      },
    ]);

    exchanges.length = 0;
    await says(heard("Goodbye."));
    await calls("end_conversation");
    await says(said("Bye!"), done);
    expect(exchanges).toEqual([]);
  });

  test("a sample resolves on turnComplete with chosen languageCode and exact line", async () => {
    const samplePcm = Buffer.from([10, 0, 20, 0]).toString("base64");
    let seenSetup: unknown;
    let seenPrompt = "";
    const server = Bun.serve({
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("not ws", { status: 400 });
      },
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          if (typeof parsed !== "object" || parsed === null) return;
          if ("setup" in parsed) {
            seenSetup = parsed.setup;
            ws.send(JSON.stringify({ setupComplete: {} }));
            return;
          }
          if ("clientContent" in parsed) {
            seenPrompt = JSON.stringify(parsed.clientContent);
            ws.send(
              JSON.stringify({
                serverContent: {
                  modelTurn: { parts: [{ inlineData: { data: samplePcm } }] },
                  turnComplete: true,
                },
              })
            );
          }
        },
      },
    });
    servers.push(server);

    const t0 = performance.now();
    const res = await sampleGeminiVoice({
      apiKey: "test-key",
      choices: {
        language: "French",
        softTicks: false,
        speed: "Normal",
        voice: "aoede",
      },
      timings: { wsBase: `ws://127.0.0.1:${server.port}` },
    });
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(2_000);
    expect(res.toString("base64")).toBe(samplePcm);
    expect(seenSetup).toMatchObject({
      generationConfig: {
        speechConfig: { languageCode: "fr-FR" },
      },
    });
    expect(seenPrompt).toContain(
      "Hi, it's me. Your train is at ten, and there's still time for a coffee."
    );
  });

  test("fetchGeminiVoices refuses HTTP redirects so x-goog-api-key is never forwarded", async () => {
    let targetHit = false;
    const server = Bun.serve({
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/leaked") {
          targetHit = true;
          return Response.json({ voices: [] });
        }
        return new Response(null, {
          headers: { location: `${url.origin}/leaked` },
          status: 302,
        });
      },
      port: 0,
    });
    servers.push(server);

    const voices = await fetchGeminiVoices(
      "secret-gemini-key",
      `http://127.0.0.1:${server.port}`
    );
    expect(targetHit).toBe(false);
    expect(voices.some((v) => v.id === "aoede")).toBe(true);
  });
});
