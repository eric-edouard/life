import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  buildSoftTickPcm,
  ChatGPTLiveSession,
  OPENAI_REALTIME_VOICES,
  REALTIME_MODEL,
  synthesizeOpenAISample,
  upsample16kTo24k,
} from "../../../../examples/plugins/chatgpt-live/server";
import { LIFE_CODE_DIR } from "../core/paths";
import { LiveVoiceVoicesResponse } from "../wire/live-voice";
import { PluginManifest } from "./contract";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  while (servers.length > 0) {
    void servers.pop()?.stop(true);
  }
});

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = v;
  }
  return out;
}

async function waitFor(
  condition: () => boolean,
  timeoutMs = 2_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await Bun.sleep(5);
  }
}

describe("chatgpt-live plugin", () => {
  test("manifest parses cleanly, voices validate, soft tick and 16k->24k upsampling match spec", () => {
    const raw: unknown = JSON.parse(
      readFileSync(
        join(LIFE_CODE_DIR, "examples/plugins/chatgpt-live/plugin.json"),
        "utf8"
      )
    );
    const manifest = PluginManifest.parse(raw);
    expect(manifest.id).toBe("chatgpt-live");
    expect(manifest.capabilities).toEqual(["live_voice"]);
    expect(manifest.permissions?.network).toEqual(["api.openai.com"]);
    expect(manifest.permissions?.secrets).toEqual(["OPENAI_API_KEY"]);
    expect(manifest.settings?.length).toBe(4);

    expect(() =>
      LiveVoiceVoicesResponse.parse({ voices: [...OPENAI_REALTIME_VOICES] })
    ).not.toThrow();
    expect(OPENAI_REALTIME_VOICES.map((v) => v.id)).toContain("marin");
    expect(OPENAI_REALTIME_VOICES.map((v) => v.id)).toContain("cedar");
    // A voice with no gender is found by no filter in the picker.
    expect(OPENAI_REALTIME_VOICES.filter((v) => !v.gender)).toEqual([]);
    for (const gender of ["female", "male"]) {
      expect(
        OPENAI_REALTIME_VOICES.filter((v) => v.gender === gender).length
      ).toBeGreaterThan(1);
    }

    const tickBuf = Buffer.from(buildSoftTickPcm(), "base64");
    expect(tickBuf.byteLength).toBe(960 * 2);
    let peak = 0;
    for (let i = 0; i < tickBuf.byteLength; i += 2) {
      peak = Math.max(peak, Math.abs(tickBuf.readInt16LE(i)));
    }
    expect(peak).toBeGreaterThan(400);
    expect(peak).toBeLessThanOrEqual(600);

    // 4 samples @ 16 kHz -> 6 samples @ 24 kHz (exact 2:3 ratio).
    const src = Buffer.alloc(8);
    src.writeInt16LE(0, 0);
    src.writeInt16LE(300, 2);
    src.writeInt16LE(600, 4);
    src.writeInt16LE(900, 6);
    const up = upsample16kTo24k(src.toString("base64"));
    const dst = Buffer.from(up.pcm24kBase64, "base64");
    expect(dst.byteLength).toBe(12);
    expect(dst.readInt16LE(0)).toBe(0);
    expect(dst.readInt16LE(2)).toBe(200);
    expect(dst.readInt16LE(4)).toBe(400);
    expect(dst.readInt16LE(6)).toBe(600);
    expect(dst.readInt16LE(8)).toBe(800);
    expect(dst.readInt16LE(10)).toBe(900);
    expect(up.lastSample).toBe(900);

    expect(upsample16kTo24k("").pcm24kBase64).toBe("");
  });

  test("handles GA handshake, hear upsampling, transcript preservation across response.done, cancelled/malformed calls, buffered interruption + truncate, soft ticks, context, exchanged, and goodbye", async () => {
    const authHeaders: string[] = [];
    const requestUrls: string[] = [];
    const clientMessages: Record<string, unknown>[] = [];
    const sockets: Bun.ServerWebSocket[] = [];

    const server = Bun.serve({
      fetch(req, srv) {
        authHeaders.push(req.headers.get("authorization") ?? "");
        requestUrls.push(req.url);
        if (srv.upgrade(req)) return undefined;
        return new Response("not ws", { status: 400 });
      },
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          if (typeof parsed !== "object" || parsed === null) return;
          const msg = asRecord(parsed);
          clientMessages.push(msg);
          if (msg.type === "session.update") {
            ws.send(
              JSON.stringify({ session: msg.session, type: "session.updated" })
            );
          }
        },
        open(ws) {
          sockets.push(ws);
          ws.send(
            JSON.stringify({
              session: { id: "sess_1" },
              type: "session.created",
            })
          );
        },
      },
    });
    servers.push(server);

    const notifications: { method: string; params: unknown }[] = [];
    const askedLife: unknown[] = [];
    let resolveAsk: ((v: unknown) => void) | undefined;
    let fakeNow = 10_000;

    const session = new ChatGPTLiveSession({
      apiKey: "sk-test-key",
      conversation: "lv_oai",
      greets: false,
      instructions: "You are Life.",
      io: {
        askLifeHeardWaitMs: 30,
        callHost: (method, params) => {
          askedLife.push({ method, params });
          return new Promise((resolve) => {
            resolveAsk = resolve;
          });
        },
        goodbyeDrainMs: 8_000,
        notify: (method, params) => {
          notifications.push({ method, params });
        },
        now: () => fakeNow,
        quietBeforeTickMs: 1_500,
        tickIntervalMs: 20,
        wsBase: `ws://127.0.0.1:${server.port}`,
      },
      settings: {
        language: "French",
        softTicks: true,
        speed: "Faster",
        voice: "cedar",
      },
    });

    const started = await session.start();
    expect(started).toEqual({ speed: 1.15 });
    expect(authHeaders).toEqual(["Bearer sk-test-key"]);
    expect(requestUrls[0]).toContain(`/v1/realtime?model=${REALTIME_MODEL}`);

    const updateMsg = clientMessages.find((m) => m.type === "session.update");
    expect(updateMsg).toBeDefined();
    const sessionCfg = asRecord(updateMsg?.session);
    expect(sessionCfg.type).toBe("realtime");
    expect(sessionCfg.model).toBe(REALTIME_MODEL);
    const audioCfg = asRecord(sessionCfg.audio);
    expect(asRecord(audioCfg.output).voice).toBe("cedar");
    expect(asRecord(audioCfg.input).transcription).toEqual({
      language: "fr",
      model: "gpt-4o-mini-transcribe",
    });

    const ws = sockets[0];
    expect(ws).toBeDefined();

    // hear() upsamples 16 kHz -> 24 kHz and sends input_audio_buffer.append.
    session.hear(Buffer.alloc(160).toString("base64"));
    await waitFor(() =>
      clientMessages.some((m) => m.type === "input_audio_buffer.append")
    );
    const appendMsg = clientMessages.find(
      (m) => m.type === "input_audio_buffer.append"
    );
    expect(Buffer.from(String(appendMsg?.audio), "base64").byteLength).toBe(
      240
    );

    // 1) Standalone small talk -> emits liveVoice.exchanged once; context() queues while speaking.
    ws?.send(
      JSON.stringify({
        item_id: "item_1",
        transcript: "How are you?",
        type: "conversation.item.input_audio_transcription.completed",
      })
    );
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        delta: "Doing great!",
        type: "response.output_audio_transcript.delta",
      })
    );
    await waitFor(() =>
      notifications.some((n) => n.method === "liveVoice.said")
    );
    session.context("Nora sent a message.");
    expect(
      clientMessages.some(
        (m) =>
          m.type === "conversation.item.create" &&
          JSON.stringify(m).includes("Nora sent a message.")
      )
    ).toBe(false);

    ws?.send(
      JSON.stringify({
        response: { status: "completed" },
        type: "response.done",
      })
    );
    await waitFor(() =>
      notifications.some((n) => n.method === "liveVoice.exchanged")
    );
    expect(
      notifications.filter((n) => n.method === "liveVoice.exchanged")
    ).toEqual([
      {
        method: "liveVoice.exchanged",
        params: {
          conversation: "lv_oai",
          heard: "How are you?",
          said: "Doing great!",
        },
      },
    ]);
    await waitFor(() =>
      clientMessages.some(
        (m) =>
          m.type === "conversation.item.create" &&
          JSON.stringify(m).includes("[Chat]\\nNora sent a message.")
      )
    );

    // 2) Cancelled response must NOT dispatch ask_life.
    ws?.send(
      JSON.stringify({
        item_id: "item_cancel",
        transcript: "Delete everything",
        type: "conversation.item.input_audio_transcription.completed",
      })
    );
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        arguments: JSON.stringify({ words: "delete everything" }),
        call_id: "call_cancelled",
        name: "ask_life",
        type: "response.function_call_arguments.done",
      })
    );
    ws?.send(
      JSON.stringify({
        response: { status: "cancelled" },
        type: "response.done",
      })
    );

    // 3) Malformed JSON and schema-invalid arguments ({ words: 42 }) return tool errors and never call host.askLife.
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        arguments: "{not valid json",
        call_id: "call_bad_json",
        name: "ask_life",
        type: "response.function_call_arguments.done",
      })
    );
    ws?.send(
      JSON.stringify({
        arguments: JSON.stringify({ words: 42 }),
        call_id: "call_bad_type",
        name: "ask_life",
        type: "response.function_call_arguments.done",
      })
    );
    ws?.send(
      JSON.stringify({
        response: { status: "completed" },
        type: "response.done",
      })
    );
    await waitFor(
      () =>
        clientMessages.some(
          (m) =>
            m.type === "conversation.item.create" &&
            asRecord(m.item).call_id === "call_bad_json"
        ) &&
        clientMessages.some(
          (m) =>
            m.type === "conversation.item.create" &&
            asRecord(m.item).call_id === "call_bad_type"
        )
    );
    expect(askedLife).toHaveLength(0);

    // 4) Two-turn out-of-order transcription:
    // Commit B, receive stale A transcript ("Cancel my train"), finish B's response, then receive B's transcript
    // ("Do not cancel my train") within wait window -> stale A never overwrites B!
    ws?.send(
      JSON.stringify({
        item_id: "item_2",
        type: "input_audio_buffer.committed",
      })
    );
    ws?.send(
      JSON.stringify({
        item_id: "item_stale_a",
        transcript: "Cancel my train",
        type: "conversation.item.input_audio_transcription.completed",
      })
    );
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        arguments: JSON.stringify({ words: "Cancel my train" }),
        call_id: "call_1",
        name: "ask_life",
        type: "response.function_call_arguments.done",
      })
    );
    ws?.send(
      JSON.stringify({
        response: { status: "completed" },
        type: "response.done",
      })
    );
    ws?.send(
      JSON.stringify({
        item_id: "item_2",
        transcript: "Do not cancel my train",
        type: "conversation.item.input_audio_transcription.completed",
      })
    );
    await waitFor(() => askedLife.length === 1);
    expect(askedLife).toEqual([
      {
        method: "host.askLife",
        params: {
          conversation: "lv_oai",
          reading: "Cancel my train",
          words: "Do not cancel my train",
        },
      },
    ]);

    // Advance past quiet window so a soft tick fires while Life is thinking.
    fakeNow += 2_000;
    await waitFor(() =>
      notifications.some(
        (n) =>
          n.method === "liveVoice.sound" &&
          asRecord(n.params).pcm === buildSoftTickPcm()
      )
    );

    const createsBefore = clientMessages.filter(
      (m) => m.type === "response.create"
    ).length;
    resolveAsk?.({ answer: "Your train is still booked for 10:15." });
    await waitFor(
      () =>
        clientMessages.filter((m) => m.type === "response.create").length ===
        createsBefore + 1
    );
    expect(
      clientMessages.some(
        (m) =>
          m.type === "conversation.item.create" &&
          asRecord(m.item).call_id === "call_1" &&
          asRecord(m.item).type === "function_call_output"
      )
    ).toBe(true);

    // 5) Model finishes generating 1 second of audio (48,000 bytes @ 24 kHz) and sends response.done
    // while playback is still buffered; interrupting 300 ms later notifies liveVoice.interrupted
    // AND sends conversation.item.truncate!
    const exchangedBefore = notifications.filter(
      (n) => n.method === "liveVoice.exchanged"
    ).length;
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        content_index: 0,
        delta: Buffer.alloc(48_000).toString("base64"),
        item_id: "item_audio_1",
        type: "response.output_audio.delta",
      })
    );
    ws?.send(
      JSON.stringify({
        delta: "Your train is still booked for 10:15.",
        type: "response.output_audio_transcript.delta",
      })
    );
    ws?.send(
      JSON.stringify({
        response: { status: "completed" },
        type: "response.done",
      })
    );
    await waitFor(() =>
      notifications.some(
        (n) =>
          n.method === "liveVoice.said" &&
          asRecord(n.params).text === "Your train is still booked for 10:15."
      )
    );
    // Advance 300 ms into the ~870 ms playback (at 1.15x speed): still buffered!
    fakeNow += 300;
    ws?.send(JSON.stringify({ type: "input_audio_buffer.speech_started" }));
    await waitFor(() =>
      notifications.some((n) => n.method === "liveVoice.interrupted")
    );
    await waitFor(() =>
      clientMessages.some((m) => m.type === "conversation.item.truncate")
    );
    const truncateMsg = clientMessages.find(
      (m) => m.type === "conversation.item.truncate"
    );
    expect(truncateMsg).toEqual({
      audio_end_ms: 345, // floor(300 * 1.15)
      content_index: 0,
      item_id: "item_audio_1",
      type: "conversation.item.truncate",
    });
    expect(
      notifications.filter((n) => n.method === "liveVoice.exchanged").length
    ).toBe(exchangedBefore);

    // 6) end_conversation triggers goodbye after speaking.
    ws?.send(JSON.stringify({ type: "response.created" }));
    ws?.send(
      JSON.stringify({
        delta: "See you later!",
        type: "response.output_audio_transcript.delta",
      })
    );
    ws?.send(
      JSON.stringify({
        arguments: "{}",
        call_id: "call_bye",
        name: "end_conversation",
        type: "response.function_call_arguments.done",
      })
    );
    ws?.send(
      JSON.stringify({
        response: { status: "completed" },
        type: "response.done",
      })
    );
    await waitFor(() =>
      notifications.some((n) => n.method === "liveVoice.ended")
    );
    const ended = notifications.find((n) => n.method === "liveVoice.ended");
    expect(ended?.params).toEqual({
      conversation: "lv_oai",
      reason: "goodbye",
    });

    session.end();
  });

  test("synthesizeOpenAISample returns 24 kHz PCM and surfaces setup errors", async () => {
    const sampleChunk = Buffer.alloc(480, 7).toString("base64");
    const okServer = Bun.serve({
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("not ws", { status: 400 });
      },
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          const msg = asRecord(parsed);
          if (msg.type === "session.update") {
            ws.send(JSON.stringify({ type: "session.updated" }));
          } else if (msg.type === "response.create") {
            ws.send(JSON.stringify({ type: "response.created" }));
            ws.send(
              JSON.stringify({
                delta: sampleChunk,
                type: "response.output_audio.delta",
              })
            );
            ws.send(
              JSON.stringify({
                response: { status: "completed" },
                type: "response.done",
              })
            );
          }
        },
        open(ws) {
          ws.send(JSON.stringify({ type: "session.created" }));
        },
      },
    });
    servers.push(okServer);

    const sample = await synthesizeOpenAISample(
      "sk-test",
      "marin",
      "Automatic",
      `ws://127.0.0.1:${okServer.port}`
    );
    expect(sample.sampleRate).toBe(24_000);
    expect(sample.pcm).toBe(sampleChunk);

    const errServer = Bun.serve({
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("not ws", { status: 400 });
      },
      port: 0,
      websocket: {
        message(ws, raw) {
          const parsed: unknown = JSON.parse(String(raw));
          const msg = asRecord(parsed);
          if (msg.type === "session.update") {
            ws.send(
              JSON.stringify({
                error: { message: "Invalid API key" },
                type: "error",
              })
            );
          }
        },
        open(ws) {
          ws.send(JSON.stringify({ type: "session.created" }));
        },
      },
    });
    servers.push(errServer);

    await expect(
      synthesizeOpenAISample(
        "bad-key",
        "marin",
        "Automatic",
        `ws://127.0.0.1:${errServer.port}`
      )
    ).rejects.toThrow("Invalid API key");
  });

  test("an unclear name is looked up inside the turn: his words still reach Life with the ask that follows", async () => {
    const sent: Record<string, unknown>[] = [];
    let socket: Bun.ServerWebSocket | undefined;
    const server = Bun.serve({
      fetch: (req, srv) =>
        srv.upgrade(req) ? undefined : new Response("not ws", { status: 400 }),
      port: 0,
      websocket: {
        message(ws, raw) {
          const msg = asRecord(JSON.parse(String(raw)));
          sent.push(msg);
          if (msg.type === "session.update") {
            ws.send(JSON.stringify({ type: "session.updated" }));
          }
        },
        open(ws) {
          socket = ws;
          ws.send(JSON.stringify({ type: "session.created" }));
        },
      },
    });
    servers.push(server);
    const asked: unknown[] = [];
    const told: { method: string; params: unknown }[] = [];
    const session = new ChatGPTLiveSession({
      apiKey: "sk-test",
      conversation: "lv_name",
      greets: false,
      instructions: "You are Life.",
      io: {
        askLifeHeardWaitMs: 0,
        callHost: (method, params) => {
          asked.push({ method, params });
          return Promise.resolve(
            method === "host.lookUpName"
              ? { names: ["Yannick Kowalczyk"] }
              : { text: "He said yes." }
          );
        },
        notify: (method, params) => {
          told.push({ method, params });
        },
        wsBase: `ws://127.0.0.1:${server.port}`,
      },
      settings: {
        language: "Automatic",
        softTicks: false,
        speed: "Normal",
        voice: "marin",
      },
    });
    await session.start();
    const says = async (...events: Record<string, unknown>[]) => {
      for (const event of events) socket?.send(JSON.stringify(event));
      await Bun.sleep(20);
    };
    const call = (name: string, args: unknown) => ({
      arguments: JSON.stringify(args),
      call_id: `c_${name}`,
      name,
      type: "response.function_call_arguments.done",
    });
    const done = { response: { status: "completed" }, type: "response.done" };
    const said = (delta: string) => ({
      delta,
      type: "response.output_audio_transcript.delta",
    });
    const heard = "Did Janik Kovalchik reply?";
    await says(
      { item_id: "i1", type: "input_audio_buffer.committed" },
      {
        item_id: "i1",
        transcript: heard,
        type: "conversation.item.input_audio_transcription.completed",
      },
      { type: "response.created" },
      said("Let me see."),
      call("look_up_name", { name: "Janik Kovalchik" }),
      done
    );
    expect(asked).toEqual([
      {
        method: "host.lookUpName",
        params: { conversation: "lv_name", name: "Janik Kovalchik" },
      },
    ]);
    const output = sent
      .map((m) => (typeof m.item === "object" ? asRecord(m.item) : {}))
      .find((i) => i.type === "function_call_output");
    expect(output?.output).toBe('{"names":["Yannick Kowalczyk"]}');
    expect(sent.at(-1)?.type).toBe("response.create");

    await says(
      { type: "response.created" },
      said("One second."),
      call("ask_life", { words: "Did Yannick Kowalczyk reply?" }),
      done
    );
    expect(asked.at(-1)).toEqual({
      method: "host.askLife",
      params: {
        conversation: "lv_name",
        reading: "Did Yannick Kowalczyk reply?",
        words: heard,
      },
    });
    expect(told.findLast((t) => t.method === "liveVoice.said")?.params).toEqual(
      { conversation: "lv_name", text: "Let me see. One second." }
    );
    // Looked up for an ask, never kept as an answer of the voice's own.
    expect(told.some((t) => t.method === "liveVoice.exchanged")).toBe(false);

    // Two names in one breath: both found before the voice goes on, once.
    const before = sent.length;
    await says(
      { type: "response.created" },
      call("look_up_name", { name: "Janik" }),
      call("look_up_name", { name: "Kovalchik" }),
      done
    );
    expect(sent.slice(before).map((m) => m.type)).toEqual([
      "conversation.item.create",
      "conversation.item.create",
      "response.create",
    ]);
    session.end();
  });
});
