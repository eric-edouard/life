import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import {
  LIVE_VOICE_PROVIDERS,
  readLiveVoiceNow,
} from "../../core/live-voice-providers";
import * as logs from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { SECRETS } from "../../core/secret";
import { setSettings } from "../../core/settings";
import * as recentSleep from "../../memory/pages/recent-sleep";
import * as situationReads from "../../memory/pages/situation-reads";
import { nameable, readPeople } from "../../memory/people/read-people";
import { dispatchPluginHostCall } from "../../plugins/host-rpc";
import { isValidPcmBase64, LiveVoiceEvent } from "../../wire/live-voice";
import type { LiveVoiceEvent as LiveVoiceEventType } from "../../wire/live-voice";
import * as macLink from "../connector/mac-link";
import * as lifeThread from "../life-thread/life-thread";
import { isLiveVoiceRunning } from "../status/live-voice-running";
import type { Admitted } from "./auth";
import { liveVoiceRoutes } from "./live-voice-routes";
import type {
  LiveVoiceIO,
  LiveVoiceSessionParams,
} from "./live-voice/contract";
import {
  liveVoiceNewsReader,
  lookUpNameForVoice,
  readThreadForVoice,
  readLiveVoiceContext,
  speechWordsOf,
} from "./live-voice/live-voice-context";
import { createLiveVoiceManager } from "./live-voice/live-voice-conversation";
import type { LiveVoiceDeps } from "./live-voice/live-voice-conversation";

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

type Mode =
  | "crash-on-hear"
  | "normal"
  | "raw-error"
  | "refused-key"
  | "refuses-to-start"
  | "slow-start";

/** A provider whose voice does what the typed words say, and how he set it. */
class FakeVoice {
  apiKey = "test-key";
  isOn = true;
  mode: Mode = "normal";
  provider: "gemini" | "openai" = "openai";
  speed = 1;
  /** The conversations opened with it, and whether each was closed. */
  readonly opened: { isClosed: boolean }[] = [];

  readonly deps: Pick<LiveVoiceDeps, "openSession" | "readVoice"> = {
    openSession: (_provider, params) => this.open(params),
    readVoice: () =>
      this.isOn
        ? {
            apiKey: this.apiKey,
            choices: {
              language: "Automatic",
              softTicks: true,
              speed: "Normal",
              voice: "marin",
            },
            provider: this.provider,
          }
        : { setup: "off" },
  };

  private open({ greets, io }: LiveVoiceSessionParams) {
    const { mode, speed } = this;
    const state = { isClosed: false };
    this.opened.push(state);
    const said = (text: string) => {
      io.report({ kind: "said", text });
    };
    return {
      context: (text: string) => {
        said(`NEWS:${text}`);
      },
      end: () => {
        state.isClosed = true;
      },
      hear: () => {
        if (mode === "crash-on-hear") {
          io.report({ kind: "ended", reason: "failed" });
          return;
        }
        io.report({ kind: "heard", text: "Heard audio" });
        io.report({ kind: "sound", pcm: PCM_ONE_SAMPLE });
      },
      read: (text: string) => {
        void answered(io, text).catch((error: unknown) => {
          said(`ERR:${String(error)}`);
        });
      },
      start: async () => {
        if (mode === "slow-start") await Bun.sleep(400);
        if (mode === "refuses-to-start") throw new Error("socket closed");
        if (mode === "refused-key") {
          io.report({ kind: "ended", reason: "failed", setup: "refused_key" });
          throw new Error("refused_key");
        }
        if (mode === "raw-error") {
          throw new Error("wrong key test-key: secret internal trace");
        }
        if (greets) said("Hello!");
        return { speed };
      },
    };
  }
}

async function answered(io: LiveVoiceIO, text: string): Promise<void> {
  const said = (words: string) => {
    io.report({ kind: "said", text: words });
  };
  const ask = async (words: string, reading?: string) => {
    const answer = await io.askLife({
      ...(reading === undefined ? {} : { reading }),
      words,
    });
    return answer.text ?? answer.error;
  };
  switch (text) {
    case "REFUSE_KEY": {
      io.report({ kind: "ended", reason: "failed", setup: "refused_key" });
      return;
    }
    case "LOSE_VOICE": {
      io.report({
        kind: "ended",
        message: "Session expired.",
        reason: "failed",
      });
      return;
    }
    case "GOODBYE": {
      io.report({ kind: "ended", reason: "goodbye" });
      return;
    }
    case "SPENDS": {
      const usage = {
        audioIn: 100,
        audioOut: 10,
        cachedAudioIn: 0,
        cachedTextIn: 5,
        model: "openai:gpt-realtime-2.1",
        textIn: 20,
        textOut: 1,
      };
      io.report({ kind: "usage", usage });
      io.report({ kind: "usage", usage });
      return;
    }
    case "ASK": {
      said(String(await ask("Did Nora reply?")));
      return;
    }
    case "TIMED_ASK": {
      io.report({ kind: "timing", phase: "speech-stopped" });
      const result = await ask("Which floor?", "Find the floor.");
      io.report({ kind: "timing", phase: "audio-started" });
      said(String(result));
      return;
    }
    case "ASK_READING": {
      await ask("Ask Leif did Nora reply", "Did Nora reply?");
      return;
    }
    case "ASK_TWO": {
      said(
        JSON.stringify(
          await Promise.all([ask("First question"), ask("Second question")])
        )
      );
      return;
    }
    case "EXCHANGES": {
      io.report({ heard: "Thanks", kind: "exchanged", said: "" });
      for (let i = 0; i < 220; i += 1) {
        io.report({ heard: "Thanks", kind: "exchanged", said: "Any time." });
      }
      said("done");
      return;
    }
    default: {
      if (text.startsWith("LOOK_UP ")) {
        said(JSON.stringify(await io.lookUpName(text.slice(8))));
      } else said(`Echo: ${text}`);
    }
  }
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

describe("live-voice routes and conversation manager", () => {
  test("refuses non-owner apps, agents, and calls outside the Mac link; allows phone and Mac app", async () => {
    const voice = new FakeVoice();

    const checkAll = async (extra: Record<string, unknown>) => {
      const { app } = makeApp(voice.deps, extra);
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
        app.request("/live-voice/key", {
          body: JSON.stringify({ key: "made-up", provider: "openai" }),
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
        403, 403, 403, 403, 403, 403, 403, 403,
      ]);
    }
    link.mockReturnValue(false);
    expect(await checkAll(PHONE)).toEqual([
      403, 403, 403, 403, 403, 403, 403, 403,
    ]);
    expect(await checkAll(MAC_APP)).toEqual([
      403, 403, 403, 403, 403, 403, 403, 403,
    ]);

    link.mockReturnValue(true);
    const { app: macApp } = makeApp(voice.deps, MAC_APP);
    const infoRes = await macApp.request("/live-voice");
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toEqual({
      appearance: {
        accent: LIVE_VOICE_PROVIDERS.openai.accent,
        symbol: "wave",
      },
      id: "openai",
      name: "ChatGPT Live",
    });
  });

  test("a key he adds is kept and picks its voice; a refused one is never repeated", async () => {
    const { app } = makeApp({}, PHONE);
    const send = (body: unknown) =>
      app.request("/live-voice/key", {
        body: JSON.stringify(body),
        method: "POST",
      });
    let status = 401;
    const asked = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => Promise.resolve(new Response(null, { status })), {
        preconnect: () => undefined,
      })
    );
    try {
      expect((await send({ key: "made-up", provider: "other" })).status).toBe(
        400
      );
      expect(asked).not.toHaveBeenCalled();
      const refused = await send({ key: "made-up-key", provider: "gemini" });
      expect(refused.ok).toBe(false);
      const said = await refused.text();
      expect(said).toContain("Google refused this key.");
      expect(said).not.toContain("made-up-key");
      expect(existsSync(SECRETS.liveVoiceKeys)).toBe(false);

      status = 200;
      setSettings({ liveVoice: { provider: "off" } });
      expect(
        (await send({ key: "made-up-key", provider: "gemini" })).status
      ).toBe(204);
      expect(readLiveVoiceNow()).toMatchObject({
        apiKey: "made-up-key",
        provider: "gemini",
      });
      // Adding another picks it, replacing one leaves his pick alone.
      await send({ key: "made-up-other", provider: "openai" });
      expect(readLiveVoiceNow()?.provider).toBe("openai");
      await send({ key: "made-up-newer", provider: "gemini" });
      expect(readLiveVoiceNow()?.provider).toBe("openai");
      expect((await send({ key: null, provider: "openai" })).status).toBe(204);
      expect(readLiveVoiceNow()).toBeUndefined();
    } finally {
      asked.mockRestore();
      rmSync(SECRETS.liveVoiceKeys, { force: true });
      setSettings({ liveVoice: null });
    }
  });

  test("a missing choice, a missing selected key, unreadable keys and explicit off stay distinct", async () => {
    const voice = new FakeVoice();
    const { app } = makeApp({ openSession: voice.deps.openSession });
    const ended = async () =>
      readNdjsonEvents(
        await app.request("/live-voice/conversation"),
        (e) => e.length > 0
      );
    const missing = {
      kind: "ended",
      message: "Could not start the voice conversation.",
      reason: "off",
      setup: "missing_key",
    } as const;
    try {
      setSettings({ liveVoice: null });
      rmSync(SECRETS.liveVoiceKeys, { force: true });
      expect(await ended()).toEqual([missing]);
      setSettings({ liveVoice: { provider: "gemini" } });
      writeFileSync(SECRETS.liveVoiceKeys, '{"openai":"other-key"}');
      expect(await ended()).toEqual([{ ...missing, provider: "gemini" }]);
      writeFileSync(SECRETS.liveVoiceKeys, "{ unreadable-key");
      expect(await ended()).toEqual([
        { kind: "ended", message: missing.message, reason: "failed" },
      ]);
      setSettings({ liveVoice: { provider: "off" } });
      expect(await ended()).toMatchObject([
        { kind: "ended", reason: "off", setup: "off" },
      ]);
      expect(voice.opened).toHaveLength(0);
    } finally {
      rmSync(SECRETS.liveVoiceKeys, { force: true });
      setSettings({ liveVoice: null });
    }
  });

  test("returns 204/409/ended-off when live voice is off, and a plugin still can't ask Life through it", async () => {
    const voice = new FakeVoice();
    voice.isOn = false;
    const { app } = makeApp(voice.deps, PHONE);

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
        message: "Live voice is turned off.",
        reason: "off",
        setup: "off",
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

  test("streams conversation, handles input deduplication, a question's steps, voices, and end", async () => {
    const voice = new FakeVoice();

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
      ...voice.deps,
    });

    // Its voices.
    const voicesRes = await app.request("/live-voice/voices");
    expect(voicesRes.status).toBe(200);
    expect(await voicesRes.text()).toContain('"name":"Marin"');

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

    // The voice asks Life.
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

    // A name is looked up inside the conversation, and never counts as an ask.
    const lookUp = async (n: number, text: string) => {
      await app.request("/live-voice/input", {
        body: JSON.stringify({ conversation: convId, n, text }),
        method: "POST",
      });
      return await nextEvent();
    };
    expect(await lookUp(3, "LOOK_UP Norah")).toEqual({
      kind: "said",
      text: '{"names":["Nora Lind"]}',
    });
    expect(await lookUp(4, `LOOK_UP ${"a".repeat(101)}`)).toEqual({
      kind: "said",
      text: '{"error":"Say one name."}',
    });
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

  test("a voice that can't start frees its place; a new setting waits for the next conversation; off ends the one that runs", async () => {
    const voice = new FakeVoice();
    const { app } = makeApp({ ...voice.deps, checkMs: 50 });
    voice.mode = "refuses-to-start";
    const failed = await readNdjsonEvents(
      await app.request("/live-voice/conversation"),
      (e) => e.some((x) => x.kind === "ended")
    );
    expect(failed.at(-1)?.kind).toBe("ended");
    expect(voice.opened).toEqual([{ isClosed: true }]);

    voice.mode = "normal";
    const readyOf = async (res: Response) => {
      const ready = (
        await readNdjsonEvents(res, (e) => e.some((x) => x.kind === "ready"))
      ).find((e) => e.kind === "ready");
      if (ready?.kind !== "ready") throw new Error("expected ready");
      return ready;
    };
    const first = await readyOf(await app.request("/live-voice/conversation"));
    expect(first.speed).toBe(1);
    voice.speed = 1.3;
    const still = await app.request("/live-voice/input", {
      body: JSON.stringify({ conversation: first.conversation, n: 1 }),
      method: "POST",
    });
    expect(still.status).toBe(200);

    const res = await app.request("/live-voice/conversation");
    expect((await readyOf(res)).speed).toBe(1.3);
    expect(voice.opened.map((o) => o.isClosed)).toEqual([true, true, false]);

    voice.isOn = false;
    const ended = await readNdjsonEvents(res, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(ended.at(-1)).toEqual({ kind: "ended", reason: "off" });
    expect(voice.opened.at(-1)).toEqual({ isClosed: true });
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

  test("overlapping live asks, start errors with no word of the provider's or its key, a context that can't be read, and a dead voice that never comes back on input", async () => {
    const voice = new FakeVoice();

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
      ...voice.deps,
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

    // 2. A provider's own words reach neither him nor, with his key in them, the log.
    voice.mode = "raw-error";
    const { app: rawApp } = makeApp(voice.deps);
    const lines = spyOn(logs, "log");
    const rawRes = await rawApp.request("/live-voice/conversation");
    const rawEvents = await readNdjsonEvents(rawRes, (e) =>
      e.some((x) => x.kind === "ended")
    );
    expect(rawEvents.at(-1)).toEqual({
      kind: "ended",
      message: "Could not start the voice conversation.",
      reason: "failed",
    });

    const logged = JSON.stringify(lines.mock.calls);
    lines.mockRestore();
    expect(logged).toContain("live-voice.start-failed");
    expect(logged).not.toContain("test-key");
    expect(logged).not.toContain("secret internal trace");

    // 3. His recent chat can't be read: no voice is opened without it.
    voice.mode = "normal";
    const { app: ctxFailApp } = makeApp({
      ...voice.deps,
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

    // 4. A voice that dies on what it hears ends, and input never opens another.
    voice.mode = "crash-on-hear";
    const { app: crashHearApp } = makeApp(voice.deps);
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
      expect(instructions).toContain(
        "Heard by voice alone: Bye now\nVoice replied (not verified or performed by Life): You too!"
      );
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

  test("restarting a live voice keeps a voice-only claim distinct from a real Life answer and never sends hidden history", async () => {
    const voice = new FakeVoice();
    const openFake = voice.deps.openSession;
    if (openFake === undefined) throw new Error("expected openSession");
    const seenInstructions: string[] = [];
    const readFiltered = (opts?: { isForProvider?: boolean }) =>
      Promise.resolve({
        items: [
          {
            ...entryOf(1, null, "Sure, I sent the draft to Nora."),
            voiceExchange: { heard: "Did you send the draft?" },
          },
          entryOf(
            2,
            "Did you send the draft?",
            'No, [Nora](life:person:nora)\'s draft is still waiting for your approval.\n\n```life:visual\n{"title":"Draft"}\n```'
          ),
          ...(opts?.isForProvider === true
            ? []
            : [entryOf(3, "Hidden note", "Secret garden note")]),
        ],
      });
    const thread = spyOn(lifeThread, "readLifeConversation").mockResolvedValue({
      earlier: null,
      items: [],
      matchedEntryId: null,
      opening: undefined,
      version: "1",
    });
    const { app } = makeApp({
      ...voice.deps,
      openSession: (provider, params) => {
        seenInstructions.push(params.instructions);
        return openFake(provider, params);
      },
      readContext: () =>
        readLiveVoiceContext(() => readFiltered({ isForProvider: true })),
    });
    try {
      await readThreadForVoice();
      expect(thread).toHaveBeenCalledWith({ isForProvider: true });

      // First conversation starts and ends, then a restart opens a fresh session with history.
      const firstReady = (
        await readNdjsonEvents(
          await app.request("/live-voice/conversation"),
          (e) => e.some((x) => x.kind === "ready")
        )
      ).find((e) => e.kind === "ready");
      if (firstReady?.kind !== "ready") throw new Error("expected ready");
      await app.request("/live-voice/end", {
        body: JSON.stringify({ conversation: firstReady.conversation }),
        method: "POST",
      });

      const restartReady = (
        await readNdjsonEvents(
          await app.request("/live-voice/conversation"),
          (e) => e.some((x) => x.kind === "ready")
        )
      ).find((e) => e.kind === "ready");
      if (restartReady?.kind !== "ready") throw new Error("expected ready");
      await app.request("/live-voice/end", {
        body: JSON.stringify({ conversation: restartReady.conversation }),
        method: "POST",
      });

      expect(seenInstructions).toHaveLength(2);
      const restarted = seenInstructions[1] ?? "";
      expect(restarted).toContain(
        "Heard by voice alone: Did you send the draft?\nVoice replied (not verified or performed by Life): Sure, I sent the draft to Nora."
      );
      expect(restarted).toContain(
        "Asked: Did you send the draft?\nAnswered: No, Nora's draft is still waiting for your approval."
      );
      expect(restarted).not.toContain(
        "Asked: Did you send the draft?\nAnswered: Sure, I sent the draft to Nora."
      );
      expect(restarted).not.toContain("life:visual");
      expect(restarted).not.toContain("Secret garden note");
      expect(restarted).not.toContain("Hidden note");
    } finally {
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

  test("a question carries the voice's reading and his latest screen; what the voice answered by itself is kept, bounded; news reach the voice", async () => {
    const voice = new FakeVoice();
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
      ...voice.deps,
      keepExchange: (exchange) => {
        kept.push(exchange);
        return Promise.reject(new Error("the agent service is off"));
      },
      newsMs: 20,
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

  test("a voice switched off, or a client unpaired, while it starts never gets a conversation", async () => {
    const voice = new FakeVoice();
    voice.mode = "slow-start";
    const hasEnded = (e: LiveVoiceEventType[]) =>
      e.some((x) => x.kind === "ended");

    const unpaired = makeApp({ ...voice.deps, isPaired: () => false });
    const unpairedEvents = await readNdjsonEvents(
      await unpaired.app.request("/live-voice/conversation"),
      hasEnded
    );
    expect(unpairedEvents.at(-1)).toMatchObject({
      kind: "ended",
      reason: "owner",
      setup: "unpaired",
    });

    // It says it is alive while the voice starts, so a slow start never reads as a lost connection.
    const { app } = makeApp({ ...voice.deps, aliveMs: 50 });
    const res = await app.request("/live-voice/conversation");
    const starting = await readNdjsonEvents(res, (e) => e.length > 0);
    expect(starting[0]).toEqual({ kind: "alive" });
    voice.isOn = false;
    const events = await readNdjsonEvents(res, hasEnded);
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: "ended", reason: "off" });
  });

  /** One manager behind several paired clients, each with its own requests. */
  const heldVoice = (deps: Partial<LiveVoiceDeps> = {}) => {
    const voice = new FakeVoice();
    let paired = true;
    let expiresAt: number | undefined;
    const manager = createLiveVoiceManager({
      checkMs: 10,
      isPaired: () => paired,
      readContext: () => Promise.resolve({ instructions: "" }),
      ...voice.deps,
      ...deps,
    });
    const appOf = (clientId: string) =>
      new Hono<Admitted>()
        .use((c, next) => {
          c.set("auth", {
            clientId,
            ...(expiresAt === undefined ? {} : { expiresAt }),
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
    const say = (conversation: string, n: number, words: string) =>
      manager.input({ clientId: "phone-1" }, { conversation, n, text: words });
    /** An input post of a device signed in for `seconds` more. */
    const postInput = async (
      conversation: string,
      n: number,
      seconds: number,
      clientId = "phone-1"
    ) => {
      expiresAt = Date.now() / 1000 + seconds;
      const res = await appOf(clientId).request("/live-voice/input", {
        body: JSON.stringify({ conversation, n }),
        method: "POST",
      });
      return res.status;
    };
    const postEnd = (body: Record<string, string>) =>
      appOf("phone-1").request("/live-voice/end", {
        body: JSON.stringify(body),
        method: "POST",
      });
    return {
      manager,
      open,
      openReady,
      postEnd,
      postInput,
      say,
      signInFor: (seconds: number) => {
        expiresAt = Date.now() / 1000 + seconds;
      },
      unpair: () => {
        paired = false;
      },
      voice,
    };
  };

  test("a lost connection taken up again goes on with the same voice, and the old stream can no longer end it", async () => {
    // Lines past the unread limit while nobody reads must end nothing.
    const { openReady, manager, say } = heldVoice({ maxUnreadBytes: 400 });
    const first = await openReady();
    expect(say(first.id, 1, "one")).toBe("taken");
    first.lose();
    for (let n = 2; n < 12; n += 1) {
      expect(say(first.id, n, "a line nobody reads".repeat(9))).toBe("taken");
    }
    await Bun.sleep(100);

    const second = await openReady(`?resume=${first.id}`);
    expect(second.id).toBe(first.id);
    // A second try overtakes a stream still open; its late loss is not the new one's.
    const third = await openReady(`?resume=${first.id}`);
    expect(third.id).toBe(first.id);
    second.lose();
    await Bun.sleep(30);
    expect(say(first.id, 11, "sent twice")).toBe("repeated");
    expect(say(first.id, 12, "back")).toBe("taken");
    expect(await readNdjsonEvents(third.res, (e) => e.length === 1)).toEqual([
      { kind: "said", text: "Echo: back" },
    ]);
    manager.end("phone-1", { conversation: first.id });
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
    expect(say(first.id, 1, "late")).toBe("ended");
    const fresh = await openReady(`?resume=${first.id}`);
    expect(fresh.id).not.toBe(first.id);
    expect((await open("?resume=nonsense")).res.status).toBe(400);
  });

  test("another device's conversation is never taken by coming back; a new start still replaces it", async () => {
    const { open, openReady, say } = heldVoice();
    const phone = await openReady();
    const other = await open(`?resume=${phone.id}`, "mac-1");
    expect(other.first).toEqual({ kind: "ended", reason: "replaced" });
    expect(say(phone.id, 1, "still here")).toBe("taken");
    expect((await open("", "mac-1")).first?.kind).toBe("ready");
    expect(say(phone.id, 2, "gone")).toBe("ended");
  });

  test("a conversation that ended while its phone was away is not started again by its coming back", async () => {
    const goodbye = heldVoice();
    const first = await goodbye.openReady();
    first.lose();
    goodbye.say(first.id, 1, "GOODBYE");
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
    moved.manager.end("mac-1", { conversation: mac.first.conversation });
    expect((await moved.open(`?resume=${phone.id}`)).first).toEqual({
      kind: "ended",
      reason: "replaced",
    });
  });

  test("a muted conversation reports revocation without waiting for input", async () => {
    const voice = heldVoice();
    const live = await voice.openReady();
    voice.unpair();
    const ended = (events: LiveVoiceEventType[]) =>
      events.some((event) => event.kind === "ended");
    expect((await readNdjsonEvents(live.res, ended)).at(-1)).toEqual({
      kind: "ended",
      message: "Your computer doesn’t know this phone right now.",
      reason: "owner",
      setup: "unpaired",
    });
  });

  test("a conversation outlasts the sign-in it began with, and one that runs out gives its phone a new voice", async () => {
    const lines = spyOn(logs, "log");
    const { manager, openReady, postInput, signInFor } = heldVoice();
    try {
      signInFor(0.4);
      const first = await openReady();
      // Another device's sign-in and an older one change nothing.
      expect(await postInput(first.id, 1, 60, "mac-1")).toBe(409);
      expect(await postInput(first.id, 1, 1.2)).toBe(200);
      expect(await postInput(first.id, 2, 0.1)).toBe(200);
      await Bun.sleep(600);
      expect(await postInput(first.id, 3, 0.1)).toBe(200);

      // Nothing renews it any more: the stream closes with no `ended`.
      const rest = await readNdjsonEvents(first.res, () => false);
      expect(rest.filter((event) => event.kind === "ended")).toEqual([]);
      expect(lines.mock.calls).toContainEqual([
        "live-voice.ended",
        { cause: "expired", conversation: first.id, reason: "owner" },
      ]);

      signInFor(60);
      const back = await openReady(`?resume=${first.id}`);
      expect(back.id).not.toBe(first.id);
      expect(lines.mock.calls).toContainEqual([
        "live-voice.resumed",
        { conversation: back.id, from: first.id },
      ]);
      manager.end("phone-1", { conversation: back.id });
    } finally {
      lines.mockRestore();
    }
  });

  test("removing a key during a conversation ends it quietly, including on return", async () => {
    const source = new FakeVoice();
    let removed = false;
    const voice = heldVoice({
      readVoice: () =>
        removed
          ? { provider: "openai", setup: "missing_key" }
          : source.deps.readVoice?.(),
    });
    const live = await voice.openReady();
    removed = true;
    const end = { kind: "ended", reason: "off" } as const;
    expect(
      (await readNdjsonEvents(live.res, (e) => e.length > 0)).at(-1)
    ).toEqual(end);
    expect((await voice.open(`?resume=${live.id}`)).first).toEqual(end);
  });

  test("a refused current key ends startup, resume and a working voice, never blaming a replacement", async () => {
    const refused = {
      kind: "ended",
      message: "Could not start the voice conversation.",
      provider: "openai",
      reason: "failed",
      setup: "refused_key",
    } as const;
    const working = heldVoice({ provenMs: 0 });
    working.voice.mode = "refused-key";
    expect((await working.open()).first).toEqual(refused);
    expect((await working.open("?resume=lv_123456789abc")).first).toEqual(
      refused
    );
    working.voice.mode = "normal";
    const live = await working.openReady();
    working.say(live.id, 1, "REFUSE_KEY");
    expect(await readNdjsonEvents(live.res, (e) => e.length > 0)).toEqual([
      { ...refused, message: "The voice stopped unexpectedly." },
    ]);
    const resume = () => working.open(`?resume=${live.id}`);
    expect((await resume()).first).toMatchObject({ setup: "refused_key" });
    working.voice.apiKey = "another-key";
    expect((await resume()).first).toEqual({ kind: "ended", reason: "failed" });

    const changed = heldVoice();
    const before = await changed.openReady();
    changed.voice.apiKey = "replacement";
    changed.say(before.id, 1, "REFUSE_KEY");
    expect(await readNdjsonEvents(before.res, (e) => e.length > 0)).toEqual([
      { kind: "ended", reason: "failed" },
    ]);
    const switched = await changed.openReady();
    changed.voice.provider = "gemini";
    changed.say(switched.id, 1, "REFUSE_KEY");
    expect(await readNdjsonEvents(switched.res, (e) => e.length > 0)).toEqual([
      { kind: "ended", reason: "off" },
    ]);
  });

  test("a voice that stops by itself after working is started again; one that never worked says why", async () => {
    const working = heldVoice({ provenMs: 0 });
    const first = await working.openReady();
    working.say(first.id, 1, "LOSE_VOICE");
    // The stream closes with no `ended`: its phone takes it for a lost connection.
    expect(await readNdjsonEvents(first.res, () => false, 2000)).toEqual([]);

    // Its provider is still out of reach: the phone hears no end either, and tries again.
    working.voice.mode = "refuses-to-start";
    expect((await working.open(`?resume=${first.id}`)).first).toBeUndefined();
    working.voice.mode = "crash-on-hear";
    const second = await working.openReady(`?resume=${first.id}`);
    expect(second.id).not.toBe(first.id);
    working.manager.input(
      { clientId: "phone-1" },
      {
        conversation: second.id,
        n: 1,
        pcm: PCM_ONE_SAMPLE,
      }
    );
    expect(await readNdjsonEvents(second.res, () => false, 2000)).toEqual([]);

    const broken = heldVoice();
    const { id, res } = await broken.openReady();
    broken.say(id, 1, "LOSE_VOICE");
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
    voice.say(said.id, 1, "GOODBYE");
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
    voice.manager.end("phone-1", { conversation: cut.id });
    expect(voice.say(cut.id, 1, "on its way")).toBe("ended");
    expect((await voice.open(`?resume=${cut.id}`)).first).toEqual({
      kind: "ended",
      reason: "owner",
    });
  });

  test("timing markers stay on the host without words, audio or tool details", async () => {
    const lines = spyOn(logs, "log");
    const voice = heldVoice({
      askLife: (_ask, report) => {
        report({ kind: "words", text: " " });
        report({ kind: "step", verb: "Read", what: "notes" });
        report({ kind: "words", text: "Up" });
        report({ kind: "words", text: "stairs." });
        return Promise.resolve({
          kind: "reply",
          text: "Upstairs.",
          acts: [],
          entry: 1,
          refs: [],
        });
      },
    });
    const call = await voice.openReady();
    try {
      voice.say(call.id, 1, "TIMED_ASK");
      const events = await readNdjsonEvents(call.res, (e) =>
        e.some((x) => x.kind === "said")
      );
      expect(events.map((e) => e.kind)).toEqual([
        "asked",
        "step",
        "answered",
        "said",
      ]);
      expect(
        lines.mock.calls.filter(([kind]) => kind === "live-voice.timing")
      ).toEqual([
        [
          "live-voice.timing",
          { conversation: call.id, phase: "speech-stopped" },
        ],
        [
          "live-voice.timing",
          { conversation: call.id, ask: 1, phase: "dispatched" },
        ],
        [
          "live-voice.timing",
          { conversation: call.id, ask: 1, phase: "first-words" },
        ],
        [
          "live-voice.timing",
          { conversation: call.id, ask: 1, phase: "returned" },
        ],
        [
          "live-voice.timing",
          { conversation: call.id, phase: "audio-started" },
        ],
      ]);
    } finally {
      lines.mockRestore();
      voice.manager.end("phone-1", { conversation: call.id });
    }
  });

  test("the log tells his End from a phone never ready, one no longer paired, a voice that restarts, and what it used", async () => {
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
      voice.manager.end("phone-1", { conversation: ended.id });
      expect(await causeOf(ended.id)).toMatchObject({
        cause: "end-button",
        reason: "owner",
      });

      const cutOff = await voice.openReady();
      await voice.postEnd({ by: "device", conversation: cutOff.id });
      expect(await causeOf(cutOff.id)).toMatchObject({
        cause: "device-sound",
        reason: "owner",
      });

      const lost = await voice.openReady();
      voice.say(lost.id, 1, "LOSE_VOICE");
      expect(await causeOf(lost.id)).toMatchObject({
        cause: "voice-restarts",
        reason: "failed",
      });
      const back = await voice.openReady(`?resume=${lost.id}`);
      expect(lines.mock.calls).toContainEqual([
        "live-voice.resumed",
        { conversation: back.id, from: lost.id },
      ]);

      const said = await voice.openReady();
      voice.say(said.id, 1, "GOODBYE");
      expect(await causeOf(said.id)).toEqual({
        conversation: said.id,
        reason: "goodbye",
      });

      const spent = await voice.openReady();
      voice.say(spent.id, 1, "SPENDS");
      voice.manager.end("phone-1", { conversation: spent.id });
      expect(
        lines.mock.calls.filter(([kind]) => kind === "live-voice.spent")
      ).toEqual([
        [
          "live-voice.spent",
          {
            conversation: spent.id,
            usage: [
              {
                audioIn: 200,
                audioOut: 20,
                cachedAudioIn: 0,
                cachedTextIn: 10,
                model: "openai:gpt-realtime-2.1",
                textIn: 40,
                textOut: 2,
              },
            ],
          },
        ],
      ]);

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
    const voice = heldVoice({ idleWordMs: 3000, provenMs: 0 });
    voice.voice.mode = "crash-on-hear";
    const first = await voice.openReady();
    first.lose();
    await Bun.sleep(2000);
    voice.manager.input(
      { clientId: "phone-1" },
      {
        conversation: first.id,
        n: 1,
        pcm: PCM_ONE_SAMPLE,
      }
    );
    await Bun.sleep(100);
    voice.voice.mode = "normal";
    const second = await voice.openReady(`?resume=${first.id}`);
    expect(second.id).not.toBe(first.id);
    // A fresh limit would leave it 3000 ms more; what is left of the first is under 900.
    await Bun.sleep(1500);
    expect(voice.say(second.id, 1, "anyone?")).toBe("ended");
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

  test("End, sign-out and switching it off still end a conversation nobody is connected to", async () => {
    const lostOne = async () => {
      const voice = heldVoice();
      const { id, lose } = await voice.openReady();
      lose();
      expect(voice.say(id, 1, "held")).toBe("taken");
      return { ...voice, id };
    };
    const ended = await lostOne();
    ended.manager.end("phone-1", { conversation: ended.id });
    expect(ended.say(ended.id, 2, "x")).toBe("ended");

    const signedOut = await lostOne();
    signedOut.unpair();
    await Bun.sleep(60);
    expect(signedOut.say(signedOut.id, 2, "x")).toBe("ended");

    const off = await lostOne();
    off.voice.isOn = false;
    await Bun.sleep(60);
    expect(off.say(off.id, 2, "x")).toBe("ended");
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
    const voice = new FakeVoice();
    const manager = createLiveVoiceManager({
      ...voice.deps,
      isPaired: () => true,
      maxUnreadBytes: 400,
      readContext: () => Promise.resolve({ instructions: "" }),
    });
    const { body, id } = manager.open({ clientId: "phone-1" }, false);
    // An input sent before the voice is ready reads "ended": wait for the first one taken.
    let n = 0;
    const post = () => {
      n += 1;
      return manager.input(
        { clientId: "phone-1" },
        {
          conversation: id,
          n,
          pcm: PCM_ONE_SAMPLE,
        }
      );
    };
    const deadline = Date.now() + 4000;
    while (post() !== "taken" && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    for (let more = 0; more < 30; more += 1) {
      expect(post()).toBe("taken");
      await Bun.sleep(5);
    }
    // Closed with no `ended`, long before all it had to say: a lost connection.
    const unread = await new Response(body).text();
    expect(unread).not.toContain('"ended"');
    expect(unread.length).toBeLessThan(1200);
    expect(manager.open({ clientId: "phone-1" }, false, id).id).toBe(id);
    expect(isLiveVoiceRunning()).toBe(true);
    manager.end("phone-1", { conversation: id });
    expect(isLiveVoiceRunning()).toBe(false);
  });
});
