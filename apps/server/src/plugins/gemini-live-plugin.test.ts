import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  buildSoftTickPcm,
  filterGeminiVoices,
  GeminiLiveSession,
} from "../../../../examples/plugins/gemini-live/server";
import { LIFE_CODE_DIR } from "../core/paths";
import { PluginManifest } from "./contract";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  while (servers.length > 0) {
    void servers.pop()?.stop(true);
  }
});

describe("gemini-live plugin", () => {
  test("manifest parses cleanly and voice filter keeps base + chosen locale without numbered variants", () => {
    const raw: unknown = JSON.parse(
      readFileSync(
        join(LIFE_CODE_DIR, "examples/plugins/gemini-live/plugin.json"),
        "utf8"
      )
    );
    const manifest = PluginManifest.parse(raw);
    expect(manifest.id).toBe("gemini-live");
    expect(manifest.capabilities).toEqual(["live_voice"]);
    expect(manifest.settings?.length).toBe(4);

    const filtered = filterGeminiVoices(
      [
        { description: "Light", displayName: "Aoede", name: "voices/aoede" },
        { description: "Old", displayName: "Aoede 2", name: "voices/aoede-2" },
        { displayName: "French A", name: "voices/fr-fr-amelie" },
        { displayName: "French numbered", name: "voices/fr-fr-amelie-1" },
        { displayName: "German A", name: "voices/de-de-hans" },
      ],
      "French"
    );
    expect(filtered).toEqual([
      { detail: "Light", id: "aoede", name: "Aoede" },
      { id: "fr-fr-amelie", name: "French A" },
    ]);
  });

  test("handles setup, barge-in, heard transcription for ask_life, soft ticks, goAway renewal, and goodbye", async () => {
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

    const notifications: { method: string; params: unknown }[] = [];
    const askedLife: unknown[] = [];
    let resolveAsk: ((v: unknown) => void) | undefined;

    const session = new GeminiLiveSession({
      apiKey: "test-key",
      conversation: "lv_test",
      greets: false,
      instructions: "You are Life.",
      io: {
        callHost: (method, params) => {
          askedLife.push({ method, params });
          return new Promise((resolve) => {
            resolveAsk = resolve;
          });
        },
        notify: (method, params) => {
          notifications.push({ method, params });
        },
        tickIntervalMs: 40,
        wsBase: `ws://127.0.0.1:${server.port}`,
      },
      names: ["Nora", "Sam"],
      settings: {
        language: "English (US)",
        softTicks: true,
        speed: "Faster",
        voice: "aoede",
      },
    });

    const started = await session.start();
    expect(started).toEqual({ speed: 1.15 });
    expect(setups).toHaveLength(1);
    expect(setups[0]).toMatchObject({
      contextWindowCompression: { slidingWindow: {} },
      generationConfig: {
        responseModalities: ["AUDIO"],
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      },
      inputAudioTranscription: { customVocabulary: ["Nora", "Sam"] },
      model: "models/gemini-live-1",
      realtimeInputConfig: {
        activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
        automaticActivityDetection: {
          endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
          prefixPaddingMs: 200,
          silenceDurationMs: 550,
          startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
        },
      },
    });

    const ws1 = sockets[0];
    if (ws1 === undefined) throw new Error("missing socket 1");

    // Piecewise user transcription + ask_life uses heard words, not model paraphrase.
    ws1.send(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "Did Nora " } },
      })
    );
    ws1.send(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "answer?" } },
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

    // Wait for soft tick while ask_life is pending.
    await Bun.sleep(90);
    expect(askedLife).toEqual([
      {
        method: "host.askLife",
        params: { conversation: "lv_test", words: "Did Nora answer?" },
      },
    ]);
    const tickPcm = buildSoftTickPcm();
    expect(
      notifications.some(
        (n) =>
          n.method === "liveVoice.sound" &&
          typeof n.params === "object" &&
          n.params !== null &&
          "pcm" in n.params &&
          n.params.pcm === tickPcm
      )
    ).toBe(true);

    // Resolve ask_life -> sends WHEN_IDLE toolResponse.
    resolveAsk?.({ text: "Yes, she said 7pm." });
    await Bun.sleep(20);
    expect(
      clientMessages.some(
        (m) =>
          "toolResponse" in m &&
          JSON.stringify(m.toolResponse).includes("WHEN_IDLE")
      )
    ).toBe(true);

    // Barge-in emits liveVoice.interrupted.
    ws1.send(JSON.stringify({ serverContent: { interrupted: true } }));
    await Bun.sleep(20);
    expect(
      notifications.some((n) => n.method === "liveVoice.interrupted")
    ).toBe(true);

    // Session resumption + goAway opens a second socket with the handle without ending the conversation.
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
    expect(notifications.some((n) => n.method === "liveVoice.ended")).toBe(
      false
    );

    // Goodbye tool replies SILENT and ends with reason "goodbye" on turnComplete.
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
    ws2.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await Bun.sleep(30);
    expect(
      clientMessages.some(
        (m) =>
          "toolResponse" in m &&
          JSON.stringify(m.toolResponse).includes("SILENT")
      )
    ).toBe(true);
    expect(notifications.at(-1)).toEqual({
      method: "liveVoice.ended",
      params: { conversation: "lv_test", reason: "goodbye" },
    });
  });
});
