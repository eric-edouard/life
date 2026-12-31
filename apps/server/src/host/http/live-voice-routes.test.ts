import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import * as logs from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import * as recentSleep from "../../memory/pages/recent-sleep";
import * as situationReads from "../../memory/pages/situation-reads";
import { nameable, readPeople } from "../../memory/people/read-people";
import { dispatchPluginHostCall } from "../../plugins/host-rpc";
import { isValidPcmBase64 } from "../../plugins/plugin-process";
import { writePluginSetting } from "../../plugins/plugin-settings";
import {
  installPluginFromDir,
  setPluginEnabled,
} from "../../plugins/plugin-state";
import { LiveVoiceEvent } from "../../wire/live-voice";
import type { LiveVoiceEvent as LiveVoiceEventType } from "../../wire/live-voice";
import * as macLink from "../connector/mac-link";
import * as lifeThread from "../life-thread/life-thread";
import { isLiveVoiceRunning } from "../status/live-voice-running";
import type { Admitted } from "./auth";
import {
  liveVoiceNewsReader,
  lookUpNameForVoice,
  readThreadForVoice,
  readLiveVoiceContext,
  speechWordsOf,
} from "./live-voice-context";
import { createLiveVoiceManager } from "./live-voice-conversation";
import type { LiveVoiceDeps } from "./live-voice-conversation";
import { liveVoiceRoutes } from "./live-voice-routes";

const ACCENT = ["#", "8A", "B4", "F8"].join("");

const PHONE = { phone: true };
const MAC_APP = { macApp: true };
const PCM_ONE_SAMPLE = Buffer.from([1, 0, 2, 0]).toString("base64");

/** One entry of his chat as `readLifeConversation` gives it. */
const entryOf = (
  id: number,
  words: string | null,
  answer: string | null,
  answeredAt: string | null = "2026-12-01T10:00:00.000Z"
) => ({ answer, answeredAt, id, kind: "entry" as const, words });

const FAKE_PLUGIN_SCRIPT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
let mode = "normal";
let settings = {};
let nextReqId = 1;
const pending = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

function callHost(method, params) {
  const id = "p_" + (nextReqId++);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
    return;
  }
  if (msg.method === "initialize") {
    settings = msg.params?.settings ?? {};
    mode = settings.mode ?? "normal";
    send({ jsonrpc: "2.0", id: msg.id, result: { id: msg.params.id, name: "Fake Voice" } });
    return;
  }
  if (msg.method === "liveVoice.voices") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { voices: [{ id: "aoede", name: "Aoede", detail: "Light" }] },
    });
    return;
  }
  if (msg.method === "liveVoice.sample") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { pcm: ${JSON.stringify(PCM_ONE_SAMPLE)}, sampleRate: 24000 },
    });
    return;
  }
  if (msg.method === "liveVoice.start") {
    if (mode === "hang") return;
    if (mode === "slow-start") await new Promise((r) => setTimeout(r, 400));
    if (mode === "crash-on-start") process.exit(1);
    if (mode === "missing-key") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "PROVIDER_API_KEY is not set." } });
      return;
    }
    if (mode === "raw-error") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "upstream 500 secret internal trace" } });
      return;
    }
    const speed = typeof settings.speed === "number" ? settings.speed : 1.0;
    send({ jsonrpc: "2.0", id: msg.id, result: { speed } });
    if (msg.params?.greets) {
      send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: msg.params.conversation, text: "Hello!" } });
    }
    return;
  }
  if (msg.method === "liveVoice.hear") {
    if (mode === "crash-on-hear") process.exit(1);
    send({ jsonrpc: "2.0", method: "liveVoice.heard", params: { conversation: msg.params.conversation, text: "Heard audio" } });
    send({ jsonrpc: "2.0", method: "liveVoice.sound", params: { conversation: msg.params.conversation, pcm: ${JSON.stringify(PCM_ONE_SAMPLE)} } });
    return;
  }
  if (msg.method === "liveVoice.context") {
    send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: msg.params.conversation, text: "NEWS:" + msg.params.text } });
    return;
  }
  if (msg.method === "liveVoice.read") {
    const conv = msg.params.conversation;
    const text = msg.params.text;
    if (text === "LOSE_VOICE") {
      send({ jsonrpc: "2.0", method: "liveVoice.ended", params: { conversation: conv, message: "Session expired.", reason: "failed" } });
      return;
    }
    if (text === "GOODBYE") {
      send({ jsonrpc: "2.0", method: "liveVoice.ended", params: { conversation: msg.params.conversation, reason: "goodbye" } });
      return;
    }
    if (text === "ASK") {
      try {
        const res = await callHost("host.askLife", { conversation: conv, words: "Did Nora reply?" });
        send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: res.text ?? res.error ?? "" } });
      } catch (err) {
        send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: "ERR:" + err.message } });
      }
      return;
    }
    if (text.startsWith("LOOK_UP ")) {
      const [, conversation, name] = text.split(" ");
      try {
        const res = await callHost("host.lookUpName", { conversation, name });
        send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: res.names.join(", ") } });
      } catch (err) {
        send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: "ERR:" + err.message } });
      }
      return;
    }
    if (text === "ASK_READING") {
      await callHost("host.askLife", { conversation: conv, reading: "Did Nora reply?", words: "Ask Leif did Nora reply" });
      return;
    }
    if (text === "EXCHANGES") {
      const exchanged = (heard, said) => send({ jsonrpc: "2.0", method: "liveVoice.exchanged", params: { conversation: conv, heard, said } });
      exchanged("Thanks", "");
      for (let i = 0; i < 220; i += 1) exchanged("Thanks", "Any time.");
      send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: "done" } });
      return;
    }
    if (text === "ASK_TWO") {
      Promise.all([
        callHost("host.askLife", { conversation: conv, words: "First question" }),
        callHost("host.askLife", { conversation: conv, words: "Second question" }),
      ]).then(([r1, r2]) => {
        send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: JSON.stringify([r1.text, r2.text]) } });
      });
      return;
    }
    if (text === "BYE") {
      send({ jsonrpc: "2.0", method: "liveVoice.ended", params: { conversation: conv, reason: "goodbye" } });
      return;
    }
    if (text === "INTERRUPT") {
      send({ jsonrpc: "2.0", method: "liveVoice.interrupted", params: { conversation: conv } });
      return;
    }
    send({ jsonrpc: "2.0", method: "liveVoice.said", params: { conversation: conv, text: "Echo: " + text } });
    return;
  }
  if (msg.method === "liveVoice.end") {
    return;
  }
});
`;

const tempDirs: string[] = [];
function makeTempDir(prefix = "life-lv-route-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function installFakeVoicePlugin(
  pluginsDir: string,
  enabled = true,
  id = "fake-voice"
) {
  const src = makeTempDir("life-lv-src-");
  writeFileSync(
    join(src, "plugin.json"),
    JSON.stringify({
      appearance: { accent: ACCENT, symbol: "wave" },
      capabilities: ["live_voice"],
      command: ["bun", "plugin.mjs"],
      description: "Fake live voice plugin.",
      id,
      name: "Fake Voice",
      settings: [
        { default: "normal", key: "mode", label: "Mode", type: "string" },
        { default: 1, key: "speed", label: "Speed", type: "number" },
        { default: "aoede", key: "voice", label: "Voice", type: "voice" },
      ],
    })
  );
  writeFileSync(join(src, "plugin.mjs"), FAKE_PLUGIN_SCRIPT);
  return installPluginFromDir(src, { dir: pluginsDir, enabled });
}

function makeApp(
  deps: LiveVoiceDeps,
  extra: Record<string, unknown> = PHONE,
  clientId = "phone-1",
  expiresAt?: number
) {
  const manager = createLiveVoiceManager({
    isPaired: () => true,
    readContext: () => Promise.resolve({ instructions: "Be helpful." }),
    ...deps,
  });
  const app = new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        extra,
        scopes: [],
        token: "t",
      } as AuthInfo);
      return next();
    })
    .route("/", liveVoiceRoutes(manager));
  return { app, manager };
}

async function readNdjsonEvents(
  res: Response,
  until: (events: LiveVoiceEventType[]) => boolean,
  timeoutMs = 5_000
): Promise<LiveVoiceEventType[]> {
  const events: LiveVoiceEventType[] = [];
  const reader = res.body?.getReader();
  if (reader === undefined) return events;
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(10, deadline - Date.now());
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => {
          setTimeout(() => {
            resolve({ done: true, value: undefined });
          }, remaining);
        }),
      ]);
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          events.push(LiveVoiceEvent.parse(JSON.parse(line)));
          if (until(events)) return events;
        }
        nl = buf.indexOf("\n");
      }
    }
    return events;
  } finally {
    reader.releaseLock();
  }
}

const link = spyOn(macLink, "isOverMacLink");

beforeEach(() => {
  link.mockReturnValue(true);
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { force: true, recursive: true });
  }
});

describe("live-voice routes and conversation manager", () => {
  test("refuses non-owner apps, agents, and calls outside the Mac link; allows phone and Mac app", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    installFakeVoicePlugin(pluginsDir, true);

    const checkAll = async (extra: Record<string, unknown>) => {
      const { app } = makeApp({ dataRoot, pluginsDir }, extra);
      const responses = await Promise.all([
        app.request("/live-voice"),
        app.request("/live-voice/conversation"),
        app.request("/live-voice/input", {
          body: JSON.stringify({ conversation: "lv_1", n: 1 }),
          method: "POST",
        }),
        app.request("/live-voice/screen", {
          body: JSON.stringify({ conversation: "lv_1", screen: {} }),
          method: "POST",
        }),
        app.request("/live-voice/end", {
          body: JSON.stringify({ conversation: "lv_1" }),
          method: "POST",
        }),
        app.request("/live-voice/voices"),
        app.request("/live-voice/voices/aoede/sample"),
      ]);
      return responses.map((r) => r.status);
    };

    for (const extra of [
      {},
      { agent: "coder" },
      { agent: "coder", ...PHONE },
    ]) {
      expect(await checkAll(extra)).toEqual([
        403, 403, 403, 403, 403, 403, 403,
      ]);
    }
    link.mockReturnValue(false);
    expect(await checkAll(PHONE)).toEqual([403, 403, 403, 403, 403, 403, 403]);
    expect(await checkAll(MAC_APP)).toEqual([
      403, 403, 403, 403, 403, 403, 403,
    ]);

    link.mockReturnValue(true);
    const { app: macApp } = makeApp({ dataRoot, pluginsDir }, MAC_APP);
    const infoRes = await macApp.request("/live-voice");
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toEqual({
      appearance: { accent: ACCENT, symbol: "wave" },
      id: "fake-voice",
      name: "Fake Voice",
    });
  });

  test("returns 204/409/ended-off when no plugin is installed or enabled, and refuses host.askLife outside a conversation", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const { app } = makeApp({ dataRoot, pluginsDir }, PHONE);

    expect((await app.request("/live-voice")).status).toBe(204);
    expect((await app.request("/live-voice/voices")).status).toBe(409);
    expect((await app.request("/live-voice/voices/aoede/sample")).status).toBe(
      409
    );

    const convRes = await app.request("/live-voice/conversation");
    const events = await readNdjsonEvents(convRes, (all) =>
      all.some((e) => e.kind === "ended")
    );
    expect(events).toEqual([
      {
        kind: "ended",
        message: "Live voice plugin is not enabled.",
        reason: "off",
      },
    ]);

    // Another plugin calling host.askLife is refused.
    await expect(
      dispatchPluginHostCall("other-plugin", undefined, "host.askLife", {
        words: "hi",
      })
    ).rejects.toThrow(/live voice conversation/);
    await expect(
      dispatchPluginHostCall("other-plugin", undefined, "host.lookUpName", {
        name: "Nora",
      })
    ).rejects.toThrow(/live voice conversation/);
  });

  test("a name he said is looked up among all he knows, but those he hid, and none when what he hid can't be read", async () => {
    const marks = join(LIFE_STATE_DIR, "chat-marks.json");
    const people = await readPeople();
    const [someone, other] = nameable(people).filter(
      (p) => p.id !== "me" && p.name.length > 4
    );
    if (someone === undefined || other === undefined)
      throw new Error("fewer than two people in the made-up truth");
    try {
      rmSync(marks, { force: true });
      expect(await lookUpNameForVoice(someone.name)).toContain(someone.name);
      writeFileSync(
        marks,
        JSON.stringify({
          changed: [],
          chats: {},
          filters: [],
          people: {
            [people.refOf(`person:${someone.id}`)]: {
              hiddenInLife: true,
            },
          },
          seq: 1,
          sources: {},
        })
      );
      expect(await lookUpNameForVoice(someone.name)).not.toContain(
        someone.name
      );
      // The marks were read: the others are still found.
      expect(await lookUpNameForVoice(other.name)).toContain(other.name);
      writeFileSync(marks, "{ cut off");
      expect(await lookUpNameForVoice(someone.name)).toEqual([]);
    } finally {
      rmSync(marks, { force: true });
    }
  });

  test("streams conversation, handles input deduplication, host.askLife steps, voices, sample WAV, and end", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    installFakeVoicePlugin(pluginsDir, true);

    const askedInputs: unknown[] = [];
    const lookedUp: string[] = [];
    const { app } = makeApp({
      lookUpName: (said) => {
        lookedUp.push(said);
        return Promise.resolve(["Nora Lind"]);
      },
      askLife: (ask, report) => {
        askedInputs.push(ask);
        report({ kind: "step", verb: "Reading", what: "your messages" });
        return Promise.resolve({
          acts: [],
          entry: 1,
          kind: "reply",
          refs: [],
          text: "Nora said yes to dinner.",
        });
      },
      dataRoot,
      pluginsDir,
    });

    // Voices and WAV sample.
    const voicesRes = await app.request("/live-voice/voices");
    expect(voicesRes.status).toBe(200);
    expect(await voicesRes.json()).toEqual({
      voices: [{ detail: "Light", id: "aoede", name: "Aoede" }],
    });
    const sampleRes = await app.request("/live-voice/voices/aoede/sample");
    expect(sampleRes.status).toBe(200);
    expect(sampleRes.headers.get("content-type")).toBe("audio/wav");
    const wavBytes = new Uint8Array(await sampleRes.arrayBuffer());
    expect(Buffer.from(wavBytes.slice(0, 4)).toString("ascii")).toBe("RIFF");
    expect(Buffer.from(wavBytes.slice(8, 12)).toString("ascii")).toBe("WAVE");

    // Start conversation with greets=1.
    const convRes = await app.request("/live-voice/conversation?greets=1");
    expect(convRes.status).toBe(200);
    const body = convRes.body;
    if (body === null) throw new Error("expected response body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const nextEvent = async (): Promise<LiveVoiceEventType> => {
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.length > 0) return LiveVoiceEvent.parse(JSON.parse(line));
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("stream ended early");
        buf += decoder.decode(chunk.value, { stream: true });
      }
    };

    const ready = await nextEvent();
    expect(ready.kind).toBe("ready");
    if (ready.kind !== "ready") throw new Error("expected ready");
    const convId = ready.conversation;
    expect(ready.speed).toBe(1);

    expect(await nextEvent()).toEqual({ kind: "said", text: "Hello!" });

    // Send audio input, then repeat same n.
    const in1 = await app.request("/live-voice/input", {
      body: JSON.stringify({
        conversation: convId,
        n: 1,
        pcm: PCM_ONE_SAMPLE,
      }),
      method: "POST",
    });
    expect(in1.status).toBe(200);
    expect(await in1.json()).toEqual({ taken: "taken" });
    expect(await nextEvent()).toEqual({ kind: "heard", text: "Heard audio" });
    expect(await nextEvent()).toEqual({ kind: "sound", pcm: PCM_ONE_SAMPLE });

    const in1Dup = await app.request("/live-voice/input", {
      body: JSON.stringify({
        conversation: convId,
        n: 1,
        pcm: PCM_ONE_SAMPLE,
      }),
      method: "POST",
    });
    expect(await in1Dup.json()).toEqual({ taken: "repeated" });

    // Invalid PCM rejected with 400.
    const badPcm = await app.request("/live-voice/input", {
      body: JSON.stringify({ conversation: convId, n: 2, pcm: "not-base64!" }),
      method: "POST",
    });
    expect(badPcm.status).toBe(400);

    // Trigger host.askLife via text input.
    const inAsk = await app.request("/live-voice/input", {
      body: JSON.stringify({ conversation: convId, n: 2, text: "ASK" }),
      method: "POST",
    });
    expect(inAsk.status).toBe(200);
    expect(await nextEvent()).toEqual({
      ask: 1,
      kind: "asked",
      words: "Did Nora reply?",
    });
    expect(await nextEvent()).toEqual({
      ask: 1,
      kind: "step",
      text: "Reading your messages",
    });
    expect(await nextEvent()).toEqual({ ask: 1, kind: "answered" });
    expect(await nextEvent()).toEqual({
      kind: "said",
      text: "Nora said yes to dinner.",
    });
    expect(askedInputs).toEqual([
      {
        input: "live",
        key: `live:${convId}:1`,
        words: "Did Nora reply?",
      },
    ]);

    // A name is looked up inside its own conversation alone, and never counts as an ask.
    const lookUp = async (n: number, text: string) => {
      await app.request("/live-voice/input", {
        body: JSON.stringify({ conversation: convId, n, text }),
        method: "POST",
      });
      return await nextEvent();
    };
    expect(await lookUp(3, `LOOK_UP ${convId} Norah`)).toEqual({
      kind: "said",
      text: "Nora Lind",
    });
    expect(JSON.stringify(await lookUp(4, "LOOK_UP lv_other Norah"))).toContain(
      "only inside its own open conversation"
    );
    expect(lookedUp).toEqual(["Norah"]);
    expect(askedInputs).toHaveLength(1);

    // End by owner -> 204, stream closes with reason "owner", subsequent input -> 409.
    const endRes = await app.request("/live-voice/end", {
      body: JSON.stringify({ conversation: convId }),
      method: "POST",
    });
    expect(endRes.status).toBe(204);
    expect(await nextEvent()).toEqual({ kind: "ended", reason: "owner" });

    const afterEnd = await app.request("/live-voice/input", {
      body: JSON.stringify({ conversation: convId, n: 5 }),
      method: "POST",
    });
    expect(afterEnd.status).toBe(409);
  });

  test("crash, hang, setting change during conversation, and plugin disable each behave as specified", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const installed = installFakeVoicePlugin(pluginsDir, true);
    const fields = installed.settings ?? [];

    // 1. Hang on start times out and frees the slot.
    writePluginSetting("fake-voice", fields, "mode", "hang", dataRoot);
    const { app: hangApp } = makeApp({
      aliveMs: 100,
      checkMs: 50,
      dataRoot,
      noInputMs: 500,
      pluginsDir,
      startTimeoutMs: 250,
    });
    const hangRes = await hangApp.request("/live-voice/conversation");
    const hangEvents = await readNdjsonEvents(hangRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(hangEvents.at(-1)?.kind).toBe("ended");

    // 2. Crash on start frees the slot (use default startTimeoutMs so CI load never flakes step 3).
    const { app } = makeApp({
      aliveMs: 100,
      checkMs: 50,
      dataRoot,
      noInputMs: 500,
      pluginsDir,
    });
    writePluginSetting(
      "fake-voice",
      fields,
      "mode",
      "crash-on-start",
      dataRoot
    );
    const crashRes = await app.request("/live-voice/conversation");
    const crashEvents = await readNdjsonEvents(crashRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(crashEvents.at(-1)?.kind).toBe("ended");

    // 3. Normal start -> setting changed mid-conversation keeps it running, next conversation sees new speed.
    writePluginSetting("fake-voice", fields, "mode", "normal", dataRoot);
    writePluginSetting("fake-voice", fields, "speed", 1, dataRoot);
    const res1 = await app.request("/live-voice/conversation");
    const ev1 = await readNdjsonEvents(res1, (e) =>
      e.some((x) => x.kind === "ready")
    );
    const ready1 = ev1.find((e) => e.kind === "ready");
    expect(ready1?.kind === "ready" && ready1.speed).toBe(1);
    if (ready1?.kind !== "ready") throw new Error("expected ready");

    // Change speed mid-conversation: still accepts input!
    writePluginSetting("fake-voice", fields, "speed", 1.3, dataRoot);
    const aliveInput = await app.request("/live-voice/input", {
      body: JSON.stringify({ conversation: ready1.conversation, n: 1 }),
      method: "POST",
    });
    expect(aliveInput.status).toBe(200);

    // Opening a second conversation replaces the first and picks up speed 1.3.
    const res2 = await app.request("/live-voice/conversation");
    const ev2 = await readNdjsonEvents(res2, (e) =>
      e.some((x) => x.kind === "ready")
    );
    const ready2 = ev2.find((e) => e.kind === "ready");
    expect(ready2?.kind === "ready" && ready2.speed).toBe(1.3);

    // Disabling the plugin ends the running conversation with reason "off".
    await setPluginEnabled("fake-voice", false, pluginsDir);
    const endEvents = await readNdjsonEvents(res2, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(
      endEvents.some((e) => e.kind === "ended" && e.reason === "off")
    ).toBe(true);
  });

  test("speechWordsOf strips life blocks, converts Markdown links to plain words, and appends open draft note", () => {
    const raw = [
      "I checked with [Nora](life:person:nora) on [WhatsApp](https://example.com).",
      "",
      "```life:visual",
      '{"title":"Dinner"}',
      "```",
      "",
      "Dinner is at 7.",
    ].join("\n");

    expect(
      speechWordsOf(
        String.raw`- [Call bank \(urgent\) \[today\]](life:matter_aaaaaaaaaaaa): Pick \[one\]`
      )
    ).toBe("- Call bank (urgent) [today]: Pick [one]");
    const plain = speechWordsOf(raw);
    expect(plain).toBe("I checked with Nora on WhatsApp.\n\nDinner is at 7.");
    expect(plain).not.toContain("life:visual");
    expect(plain).not.toContain("https://example.com");

    const withDraft = speechWordsOf(
      "Prepared a reply to [Nora](life:person:nora).",
      [{ kind: "requestForOwner", requestForOwner: "dec_open_draft" }],
      (id) => id === "dec_open_draft"
    );
    expect(withDraft).toBe(
      "Prepared a reply to Nora.\nA message is ready on the screen, not sent."
    );
  });

  test("overlapping live asks, fixed start errors, readContext failure cleanup, and dead process never respawns on notify", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const installed = installFakeVoicePlugin(pluginsDir, true);
    const fields = installed.settings ?? [];

    // 1. Overlapping live asks: one with no words of its own names the ask holding the answer.
    let callCount = 0;
    const { app: overlapApp } = makeApp({
      askLife: async (_ask, report) => {
        const n = ++callCount;
        if (n === 1) {
          report({ entry: 10, kind: "thinking" });
          await Bun.sleep(30);
          return {
            acts: [],
            entry: 10,
            kind: "reply",
            refs: [],
            text: "Nora said yes, and [Sam](life:person:sam) is free.",
          };
        }
        report({ entry: 11, kind: "thinking" });
        await Bun.sleep(30);
        return {
          acts: [],
          entry: 11,
          kind: "reply",
          refs: [],
          replyEntry: 10,
          text: "",
        };
      },
      dataRoot,
      pluginsDir,
    });
    const convRes = await overlapApp.request("/live-voice/conversation");
    const firstBatch = await readNdjsonEvents(convRes, (e) =>
      e.some((x) => x.kind === "ready")
    );
    const ready = firstBatch.find((e) => e.kind === "ready");
    if (ready?.kind !== "ready") throw new Error("expected ready");

    await overlapApp.request("/live-voice/input", {
      body: JSON.stringify({
        conversation: ready.conversation,
        n: 1,
        text: "ASK_TWO",
      }),
      method: "POST",
    });
    const afterAsk = await readNdjsonEvents(convRes, (e) =>
      e.some((x) => x.kind === "said")
    );
    const said = afterAsk.find((e) => e.kind === "said");
    expect(said?.kind === "said" ? JSON.parse(said.text) : null).toEqual([
      "Nora said yes, and Sam is free.",
      "Answered together with the other question.",
    ]);
    await overlapApp.request("/live-voice/end", {
      body: JSON.stringify({ conversation: ready.conversation }),
      method: "POST",
    });

    // 2. Missing provider key maps to exact user-facing message.
    writePluginSetting("fake-voice", fields, "mode", "missing-key", dataRoot);
    const { app: keyApp } = makeApp({ dataRoot, pluginsDir });
    const keyRes = await keyApp.request("/live-voice/conversation");
    const keyEvents = await readNdjsonEvents(keyRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(keyEvents.at(-1)).toEqual({
      kind: "ended",
      message: "This plugin needs its API key.",
      reason: "failed",
    });

    // 3. Raw provider errors never leak raw text.
    writePluginSetting("fake-voice", fields, "mode", "raw-error", dataRoot);
    const { app: rawApp } = makeApp({ dataRoot, pluginsDir });
    const rawRes = await rawApp.request("/live-voice/conversation");
    const rawEvents = await readNdjsonEvents(rawRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(rawEvents.at(-1)).toEqual({
      kind: "ended",
      message: "Could not start the voice conversation.",
      reason: "failed",
    });

    // 4. readContext rejection closes the spawned process cleanly and ends conversation.
    writePluginSetting("fake-voice", fields, "mode", "normal", dataRoot);
    const { app: ctxFailApp } = makeApp({
      dataRoot,
      pluginsDir,
      readContext: () => Promise.reject(new Error("boom")),
    });
    const ctxRes = await ctxFailApp.request("/live-voice/conversation");
    const ctxEvents = await readNdjsonEvents(ctxRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(ctxEvents.at(-1)).toEqual({
      kind: "ended",
      message: "Could not start the voice conversation.",
      reason: "failed",
    });

    // 5. Dead conversation process ends conversation on crash-on-hear and never respawns on subsequent input.
    writePluginSetting("fake-voice", fields, "mode", "crash-on-hear", dataRoot);
    const { app: crashHearApp } = makeApp({ dataRoot, pluginsDir });
    const crashRes = await crashHearApp.request("/live-voice/conversation");
    const crashReady = (
      await readNdjsonEvents(crashRes, (e) => e.some((x) => x.kind === "ready"))
    ).find((e) => e.kind === "ready");
    if (crashReady?.kind !== "ready") throw new Error("expected ready");
    await crashHearApp.request("/live-voice/input", {
      body: JSON.stringify({
        conversation: crashReady.conversation,
        n: 1,
        pcm: PCM_ONE_SAMPLE,
      }),
      method: "POST",
    });
    const crashEnd = await readNdjsonEvents(crashRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(crashEnd.at(-1)?.kind).toBe("ended");
    const afterCrash = await crashHearApp.request("/live-voice/input", {
      body: JSON.stringify({
        conversation: crashReady.conversation,
        n: 2,
        pcm: PCM_ONE_SAMPLE,
      }),
      method: "POST",
    });
    expect(afterCrash.status).toBe(409);
  });

  test("a voice is told its prompt and his last exchanges whole: never his contacts or situation, nor what he hid", async () => {
    const situation = spyOn(situationReads, "readOwnerSituationNow");
    const sleep = spyOn(recentSleep, "readRecentSleep");
    const long = `The whole list: ${"apples, ".repeat(200)}and pears.`;
    const thread = spyOn(lifeThread, "readLifeConversation");
    const items = [
      ...Array.from({ length: 6 }, (_, i) => entryOf(i + 1, `Old ${i}`, "Ok")),
      entryOf(7, "What should I buy?", long),
      { ...entryOf(8, null, "You too!"), voiceExchange: { heard: "Bye now" } },
    ];
    try {
      await readThreadForVoice();
      expect(thread).toHaveBeenCalledWith({ isForProvider: true });
      const context = await readLiveVoiceContext(() =>
        Promise.resolve({ items })
      );
      expect(Object.keys(context)).toEqual(["instructions"]);
      const { instructions } = context;
      expect(instructions).toContain("ask_life");
      expect(instructions).toContain(
        `Asked: What should I buy?\nAnswered: ${long}`
      );
      expect(instructions).toContain("Asked: Bye now\nAnswered: You too!");
      expect(instructions).not.toContain("Old 1");
      expect(instructions).toContain("Old 2");
      expect(situation).not.toHaveBeenCalled();
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      situation.mockRestore();
      sleep.mockRestore();
      thread.mockRestore();
    }
  });

  test("news of his chat: what others left since, once, never this conversation's own, read only when an entry changed", async () => {
    const past = "2000-01-01T00:00:00.000Z";
    const later = () => new Date(Date.now() + 1000).toISOString();
    const stamp = (
      id: number,
      ask_key: string | null,
      answered_at: string | null
    ) => ({
      answered_at,
      ask_key,
      deleted_at: null,
      id,
    });
    let stamps = [stamp(1, "typed-old", past)];
    let items = [entryOf(1, "Old", "Old answer", past)];
    let reads = 0;
    const readNews = liveVoiceNewsReader(
      "lv_a",
      () => ({ state: "ok", value: stamps }),
      () => {
        reads += 1;
        return Promise.resolve({ items });
      }
    );
    expect(await readNews()).toBeUndefined();
    expect(await readNews()).toBeUndefined();
    expect(reads).toBe(1);
    // His typed ask still runs: nothing to tell yet. This voice's own question and small talk are already answered.
    stamps = [
      stamp(4, "live:lv_a:said:1", later()),
      stamp(3, "live:lv_a:1", later()),
      stamp(2, "typed-new", null),
      ...stamps,
    ];
    items = [
      ...items,
      entryOf(2, "Is Nora in?", null, null),
      entryOf(3, "Own question", "Own answer", later()),
      entryOf(4, null, "Own small talk", later()),
    ];
    expect(await readNews()).toBeUndefined();
    // The same row answered, no new one: told once.
    stamps = stamps.map((e) =>
      e.id === 2 ? stamp(2, "typed-new", later()) : e
    );
    items = items.map((e) =>
      e.id === 2
        ? entryOf(2, "Is Nora in?", "[Nora](life:person:nora) is in.", later())
        : e
    );
    expect(await readNews()).toBe("Asked: Is Nora in?\nAnswered: Nora is in.");
    stamps = [stamp(5, null, later()), ...stamps];
    items = [...items, entryOf(5, null, "The report is ready.", later())];
    expect(await readNews()).toBe("Answered: The report is ready.");
    expect(await readNews()).toBeUndefined();
    expect(reads).toBe(4);
  });

  test("a question carries the voice's reading and his latest screen; what the voice answered by itself is kept, bounded; news reach the plugin", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    installFakeVoicePlugin(pluginsDir, true);
    const asked: unknown[] = [];
    const kept: unknown[] = [];
    let news: string | undefined = "Answered: The report is ready.";
    const { app } = makeApp({
      askLife: (ask) => {
        asked.push(ask);
        return Promise.resolve({
          acts: [],
          entry: 1,
          kind: "reply",
          refs: [],
          text: "Yes.",
        });
      },
      dataRoot,
      keepExchange: (exchange) => {
        kept.push(exchange);
        return Promise.reject(new Error("the agent service is off"));
      },
      newsMs: 20,
      pluginsDir,
      readNews: () => () => {
        const now = news;
        news = undefined;
        return Promise.resolve(now);
      },
    });
    const post = (path: string, body: unknown) =>
      app.request(path, { body: JSON.stringify(body), method: "POST" });
    const res = await app.request("/live-voice/conversation");
    const [ready] = await readNdjsonEvents(res, (e) => e.length === 1);
    if (ready?.kind !== "ready") throw new Error("expected ready");
    const { conversation } = ready;
    const told = await readNdjsonEvents(res, (e) =>
      e.some((x) => x.kind === "said")
    );
    expect(told.at(-1)).toEqual({
      kind: "said",
      text: "NEWS:Answered: The report is ready.",
    });

    const screen = { open: "life:person:nora", tab: "messaging" };
    const status = async (body: unknown) =>
      (await post("/live-voice/screen", body)).status;
    expect(await status({ conversation, screen: { tab: "life" } })).toBe(204);
    expect(await status({ conversation, screen })).toBe(204);
    expect(await status({ conversation: "lv_other", screen })).toBe(409);
    expect(await status({ conversation, screen: { pixels: "x" } })).toBe(400);

    await post("/live-voice/input", {
      conversation,
      n: 1,
      text: "ASK_READING",
    });
    await readNdjsonEvents(res, (e) => e.some((x) => x.kind === "answered"));
    expect(asked).toEqual([
      {
        input: "live",
        key: `live:${conversation}:1`,
        reading: "Did Nora reply?",
        screen,
        words: "Ask Leif did Nora reply",
      },
    ]);

    // An exchange that can't be kept never ends the conversation; one with nothing said is none.
    await post("/live-voice/input", { conversation, n: 2, text: "EXCHANGES" });
    await readNdjsonEvents(res, (e) => e.some((x) => x.kind === "said"));
    expect(kept).toHaveLength(199);
    expect(kept[0]).toEqual({
      heard: "Thanks",
      key: `live:${conversation}:said:2`,
      said: "Any time.",
    });
    await post("/live-voice/end", { conversation });
    expect(await status({ conversation, screen })).toBe(409);
  });

  test("a plugin switched off, or a client unpaired, while it starts never gets a conversation", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const { settings = [] } = installFakeVoicePlugin(pluginsDir, true);
    writePluginSetting("fake-voice", settings, "mode", "slow-start", dataRoot);
    const hasEnded = (e: LiveVoiceEventType[]) =>
      e.some((x) => x.kind === "ended");

    const unpaired = makeApp({ dataRoot, isPaired: () => false, pluginsDir });
    const unpairedEvents = await readNdjsonEvents(
      await unpaired.app.request("/live-voice/conversation"),
      hasEnded
    );
    expect(unpairedEvents).toEqual([{ kind: "ended", reason: "owner" }]);

    // It says it is alive while the voice starts, so a slow start never reads as a lost connection.
    const { app } = makeApp({ aliveMs: 50, dataRoot, pluginsDir });
    const res = await app.request("/live-voice/conversation");
    const starting = await readNdjsonEvents(res, (e) => e.length > 0);
    expect(starting[0]).toEqual({ kind: "alive" });
    await setPluginEnabled("fake-voice", false, pluginsDir);
    const events = await readNdjsonEvents(res, hasEnded);
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: "ended", reason: "off" });
  });

  /** One manager behind several paired clients, each with its own requests. */
  const heldVoice = (deps: Partial<LiveVoiceDeps> = {}) => {
    const pluginsDir = makeTempDir();
    const { settings = [] } = installFakeVoicePlugin(pluginsDir, true);
    let paired = true;
    const manager = createLiveVoiceManager({
      checkMs: 10,
      dataRoot: makeTempDir(),
      isPaired: () => paired,
      pluginsDir,
      readContext: () => Promise.resolve({ instructions: "" }),
      ...deps,
    });
    const appOf = (clientId: string) =>
      new Hono<Admitted>()
        .use((c, next) => {
          c.set("auth", {
            clientId,
            extra: PHONE,
            scopes: [],
            token: "t",
          } as AuthInfo);
          return next();
        })
        .route("/", liveVoiceRoutes(manager));
    const open = async (query = "", clientId = "phone-1") => {
      const lost = new AbortController();
      const res = await appOf(clientId).request(
        `/live-voice/conversation${query}`,
        { signal: lost.signal }
      );
      const [first] =
        res.status === 200
          ? await readNdjsonEvents(res, (e) => e.length === 1)
          : [];
      return {
        first,
        lose: () => {
          lost.abort();
        },
        res,
      };
    };
    const openReady = async (query = "") => {
      const opened = await open(query);
      if (opened.first?.kind !== "ready") throw new Error("expected ready");
      return { ...opened, id: opened.first.conversation };
    };
    const say = async (conversation: string, n: number, words: string) =>
      await manager.input("phone-1", { conversation, n, text: words });
    return {
      manager,
      open,
      openReady,
      pluginsDir,
      say,
      settings,
      unpair: () => {
        paired = false;
      },
    };
  };

  test("a lost connection taken up again goes on with the same voice, and the old stream can no longer end it", async () => {
    // Lines past the unread limit while nobody reads must end nothing.
    const { openReady, manager, say } = heldVoice({ maxUnreadBytes: 400 });
    const first = await openReady();
    expect(await say(first.id, 1, "one")).toBe("taken");
    first.lose();
    for (let n = 2; n < 12; n += 1) {
      expect(await say(first.id, n, "a line nobody reads".repeat(9))).toBe(
        "taken"
      );
    }
    await Bun.sleep(100);

    const second = await openReady(`?resume=${first.id}`);
    expect(second.id).toBe(first.id);
    // A second try overtakes a stream still open; its late loss is not the new one's.
    const third = await openReady(`?resume=${first.id}`);
    expect(third.id).toBe(first.id);
    second.lose();
    await Bun.sleep(30);
    expect(await say(first.id, 11, "sent twice")).toBe("repeated");
    expect(await say(first.id, 12, "back")).toBe("taken");
    expect(await readNdjsonEvents(third.res, (e) => e.length === 1)).toEqual([
      { kind: "said", text: "Echo: back" },
    ]);
    manager.end("phone-1", first.id);
  });

  test("silence detaches a conversation, then ends it; back too late, a new one starts", async () => {
    const { open, openReady, say } = heldVoice({
      detachMs: 100,
      noInputMs: 400,
    });
    const first = await openReady();
    // The stream closes with no `ended`: a lost connection, not an end.
    expect(await readNdjsonEvents(first.res, () => false, 2000)).toEqual([]);
    const again = await openReady(`?resume=${first.id}`);
    expect(again.id).toBe(first.id);
    await Bun.sleep(700);
    expect(await say(first.id, 1, "late")).toBe("ended");
    const fresh = await openReady(`?resume=${first.id}`);
    expect(fresh.id).not.toBe(first.id);
    expect((await open("?resume=nonsense")).res.status).toBe(400);
  });

  test("another device's conversation is never taken by coming back; a new start still replaces it", async () => {
    const { open, openReady, say } = heldVoice();
    const phone = await openReady();
    const other = await open(`?resume=${phone.id}`, "mac-1");
    expect(other.first).toEqual({ kind: "ended", reason: "replaced" });
    expect(await say(phone.id, 1, "still here")).toBe("taken");
    expect((await open("", "mac-1")).first?.kind).toBe("ready");
    expect(await say(phone.id, 2, "gone")).toBe("ended");
  });

  test("a conversation that ended while its phone was away is not started again by its coming back", async () => {
    const goodbye = heldVoice();
    const first = await goodbye.openReady();
    first.lose();
    await goodbye.say(first.id, 1, "GOODBYE");
    await Bun.sleep(100);
    const back = await goodbye.open(`?resume=${first.id}`);
    expect(back.first).toEqual({ kind: "ended", reason: "goodbye" });
    // A tap on the voice button starts one as ever.
    expect((await goodbye.open()).first?.kind).toBe("ready");

    // Moved to another device and hung up there.
    const moved = heldVoice();
    const phone = await moved.openReady();
    phone.lose();
    const mac = await moved.open("", "mac-1");
    if (mac.first?.kind !== "ready") throw new Error("expected ready");
    moved.manager.end("mac-1", mac.first.conversation);
    expect((await moved.open(`?resume=${phone.id}`)).first).toEqual({
      kind: "ended",
      reason: "replaced",
    });
  });

  test("a voice that stops by itself after working is started again; one that never worked says why", async () => {
    const dataRoot = makeTempDir();
    const working = heldVoice({ dataRoot, provenMs: 0 });
    const setMode = (mode: string) => {
      writePluginSetting(
        "fake-voice",
        working.settings,
        "mode",
        mode,
        dataRoot
      );
    };
    const first = await working.openReady();
    await working.say(first.id, 1, "LOSE_VOICE");
    // The stream closes with no `ended`: its phone takes it for a lost connection.
    expect(await readNdjsonEvents(first.res, () => false, 2000)).toEqual([]);

    // Its provider is still out of reach: the phone hears no end either, and tries again.
    setMode("crash-on-start");
    expect((await working.open(`?resume=${first.id}`)).first).toBeUndefined();
    setMode("crash-on-hear");
    const second = await working.openReady(`?resume=${first.id}`);
    expect(second.id).not.toBe(first.id);
    await working.manager.input("phone-1", {
      conversation: second.id,
      n: 1,
      pcm: PCM_ONE_SAMPLE,
    });
    expect(await readNdjsonEvents(second.res, () => false, 2000)).toEqual([]);

    const broken = heldVoice();
    const { id, res } = await broken.openReady();
    await broken.say(id, 1, "LOSE_VOICE");
    const ended = {
      kind: "ended" as const,
      message: "Session expired.",
      reason: "failed" as const,
    };
    expect(await readNdjsonEvents(res, (e) => e.length === 1)).toEqual([ended]);
    expect((await broken.open(`?resume=${id}`)).first).toEqual(ended);
  });

  test("a real end stays an end: goodbye after working, and End while a post is on its way", async () => {
    const voice = heldVoice({ provenMs: 0 });
    const said = await voice.openReady();
    await voice.say(said.id, 1, "GOODBYE");
    const goodbye = {
      kind: "ended" as const,
      reason: "goodbye" as const,
    };
    // The closing sound is the last thing the phone plays.
    const [sound, ...rest] = await readNdjsonEvents(
      said.res,
      (e) => e.at(-1)?.kind === "ended"
    );
    if (sound?.kind !== "sound") throw new Error("expected the closing sound");
    expect(isValidPcmBase64(sound.pcm)).toBe(true);
    const samples = new Int16Array(
      new Uint8Array(Buffer.from(sound.pcm, "base64")).buffer
    );
    const peak = Math.max(...samples.map(Math.abs));
    expect(peak).toBeGreaterThan(1000);
    expect(peak).toBeLessThan(6000);
    expect(rest).toEqual([goodbye]);
    expect((await voice.open(`?resume=${said.id}`)).first).toEqual(goodbye);

    const cut = await voice.openReady();
    // Two writes to the voice: End closes it between them, so the second fails.
    const post = voice.manager.input("phone-1", {
      conversation: cut.id,
      n: 1,
      pcm: PCM_ONE_SAMPLE,
      text: "on its way",
    });
    voice.manager.end("phone-1", cut.id);
    expect(await post).toBe("ended");
    expect((await voice.open(`?resume=${cut.id}`)).first).toEqual({
      kind: "ended",
      reason: "owner",
    });
  });

  test("the log tells his End from a phone never ready, one no longer paired, and a voice that restarts", async () => {
    const lines = spyOn(logs, "log");
    const causeOf = async (id: string) => {
      await Bun.sleep(100);
      return lines.mock.calls.find(
        ([kind, line]) =>
          kind === "live-voice.ended" && line?.conversation === id
      )?.[1];
    };
    try {
      const voice = heldVoice({ checkMs: 20, provenMs: 0 });
      const ended = await voice.openReady();
      voice.manager.end("phone-1", ended.id);
      expect(await causeOf(ended.id)).toMatchObject({
        cause: "end-button",
        reason: "owner",
      });

      const lost = await voice.openReady();
      await voice.say(lost.id, 1, "LOSE_VOICE");
      expect(await causeOf(lost.id)).toMatchObject({
        cause: "voice-restarts",
        reason: "failed",
      });

      const said = await voice.openReady();
      await voice.say(said.id, 1, "GOODBYE");
      expect(await causeOf(said.id)).toEqual({
        conversation: said.id,
        reason: "goodbye",
      });

      const early = voice.manager.open({ clientId: "phone-1" }, false);
      early.detach();
      expect(await causeOf(early.id)).toMatchObject({ cause: "never-ready" });

      const unpaired = await voice.openReady();
      voice.unpair();
      expect(await causeOf(unpaired.id)).toMatchObject({ cause: "unpaired" });
    } finally {
      lines.mockRestore();
    }
  });

  test("a voice lost while its phone is away is replaced, and starting again never restarts the idle limit", async () => {
    const dataRoot = makeTempDir();
    const voice = heldVoice({ dataRoot, idleWordMs: 3000, provenMs: 0 });
    const setMode = (mode: string) => {
      writePluginSetting("fake-voice", voice.settings, "mode", mode, dataRoot);
    };
    setMode("crash-on-hear");
    const first = await voice.openReady();
    first.lose();
    await Bun.sleep(2000);
    await voice.manager.input("phone-1", {
      conversation: first.id,
      n: 1,
      pcm: PCM_ONE_SAMPLE,
    });
    await Bun.sleep(100);
    setMode("normal");
    const second = await voice.openReady(`?resume=${first.id}`);
    expect(second.id).not.toBe(first.id);
    // A fresh limit would leave it 3000 ms more; what is left of the first is under 900.
    await Bun.sleep(1500);
    expect(await voice.say(second.id, 1, "anyone?")).toBe("ended");
    expect((await voice.open(`?resume=${second.id}`)).first).toEqual({
      kind: "ended",
      reason: "quiet",
    });
  });

  test("a phone away past the no-input limit comes back to what is left of the idle limit", async () => {
    const voice = heldVoice({ idleWordMs: 3000, noInputMs: 2000 });
    const first = await voice.openReady();
    first.lose();
    await Bun.sleep(2200);
    const second = await voice.openReady(`?resume=${first.id}`);
    expect(second.id).not.toBe(first.id);
    await Bun.sleep(1400);
    expect((await voice.open(`?resume=${second.id}`)).first).toEqual({
      kind: "ended",
      reason: "quiet",
    });
  });

  test("End, sign-out and switching the plugin off still end a conversation nobody is connected to", async () => {
    const lostOne = async () => {
      const voice = heldVoice();
      const { id, lose } = await voice.openReady();
      lose();
      expect(await voice.say(id, 1, "held")).toBe("taken");
      return { ...voice, id };
    };
    const ended = await lostOne();
    ended.manager.end("phone-1", ended.id);
    expect(await ended.say(ended.id, 2, "x")).toBe("ended");

    const signedOut = await lostOne();
    signedOut.unpair();
    await Bun.sleep(60);
    expect(await signedOut.say(signedOut.id, 2, "x")).toBe("ended");

    const off = await lostOne();
    await setPluginEnabled("fake-voice", false, off.pluginsDir);
    await Bun.sleep(60);
    expect(await off.say(off.id, 2, "x")).toBe("ended");
  });

  test("a stream left before the voice is ready ends it: its phone has no id to come back with", () => {
    const { manager } = heldVoice();
    const opened = manager.open({ clientId: "phone-1" }, false);
    const isHeld = () =>
      manager.screen("phone-1", { conversation: opened.id, screen: {} });
    expect(isHeld()).toBe(true);
    opened.detach();
    expect(isHeld()).toBe(false);
  });

  test("a phone that stops reading loses its stream instead of filling memory, and can come back", async () => {
    const pluginsDir = makeTempDir();
    installFakeVoicePlugin(pluginsDir, true);
    const manager = createLiveVoiceManager({
      dataRoot: makeTempDir(),
      isPaired: () => true,
      maxUnreadBytes: 400,
      pluginsDir,
      readContext: () => Promise.resolve({ instructions: "" }),
    });
    const { body, id } = manager.open({ clientId: "phone-1" }, false);
    // An input sent before the plugin is ready reads "ended": wait for the first one taken.
    let n = 0;
    const post = async () => {
      n += 1;
      return await manager.input("phone-1", {
        conversation: id,
        n,
        pcm: PCM_ONE_SAMPLE,
      });
    };
    const deadline = Date.now() + 4000;
    while ((await post()) !== "taken" && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    for (let more = 0; more < 30; more += 1) {
      expect(await post()).toBe("taken");
      await Bun.sleep(5);
    }
    // Closed with no `ended`, long before all it had to say: a lost connection.
    const unread = await new Response(body).text();
    expect(unread).not.toContain('"ended"');
    expect(unread.length).toBeLessThan(1200);
    expect(manager.open({ clientId: "phone-1" }, false, id).id).toBe(id);
    expect(isLiveVoiceRunning()).toBe(true);
    manager.end("phone-1", id);
    expect(isLiveVoiceRunning()).toBe(false);
  });
});
