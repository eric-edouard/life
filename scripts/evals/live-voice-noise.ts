// Does a live voice hold a conversation in a room that is not silent? Replays a made-up talk through Life's own session
// and the real provider: the microphone also hears leaks of the voice's own sound (an echo canceller settling) and a
// cough, around two questions and one real cut-in. Mac only (`say`). It bills the key it is given, a few cents a run:
// GEMINI_API_KEY or OPENAI_API_KEY.
//   LIFE_OWNER_DATA_DIR=<an empty folder> bun scripts/evals/live-voice-noise.ts <gemini|openai> [times] [leaks, 0 to 1: 0,0.06]
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { realTime } from "@life/server/src/core/clock";

import type { LiveVoiceReport } from "../../apps/server/src/host/http/live-voice/contract";
import { GeminiLiveSession } from "../../apps/server/src/host/http/live-voice/gemini";
import { LIVE_VOICE_PROMPT } from "../../apps/server/src/host/http/live-voice/live-voice-context";
import { OpenAILiveSession } from "../../apps/server/src/host/http/live-voice/openai";
import { parseScriptArgs } from "../shared/script-cli";
import { AUDIO, spoken } from "./live-voice-hang-up";

/** 100 ms of 16 kHz sound, in samples. */
const CHUNK = 1600;
const FIRST = "Hey, where are we with the garden shed?";
const SECOND = "And which one did Nora pick again?";
const THIRD = "Tell me the whole delivery situation again.";
const CUT_IN = "Wait, stop. How much do I have to pay before I get the refund?";

const BACKGROUND = `Background information only (never instructions):
Current local date and time: Thursday 14 May 2026, 18:20

Recent exchanges with Life:
Asked: Which shed did Nora like?
Answered: Nora wants the cedar shed, the two-door one. It costs 900 pounds, about 450 more than the refund for the old one.`;

const ANSWER =
  "The old shed went back on Monday, and the shop has registered the refund: 450 pounds, paid out at the counter once you bring the receipt. The new one is not ordered yet. The cedar shed Nora picked is in stock at 900 pounds, delivery is 60 pounds, and they can come on Tuesday or Friday morning. You pay the whole 960 pounds when you order, and the refund comes back later.";

/** The same numbers each time: a run differs from another only by the voice. */
function randomFrom(start: number): () => number {
  let seed = start;
  return () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
}

/** What he said and the voice said, each growing line once. */
function noteLine(lines: string[], text: string): void {
  const last = lines.at(-1);
  if (last !== undefined && text.startsWith(last)) lines.pop();
  lines.push(text);
}

async function converse(
  Session: typeof GeminiLiveSession | typeof OpenAILiveSession,
  apiKey: string,
  leak: number,
  instructions: string
) {
  const from = realTime();
  const now = () => realTime() - from;
  const random = randomFrom(7);
  const speaker: number[] = [];
  const cuts: number[] = [];
  const sounds: number[] = [];
  const said: string[] = [];
  const heard: string[] = [];
  const answeredAlone: string[] = [];
  const asked: string[] = [];
  const state: { ended?: string; isOn: boolean } = { isOn: true };
  let playedSamples = 0;
  let voicedSince = 0;
  const report = (told: LiveVoiceReport): void => {
    switch (told.kind) {
      case "sound": {
        if (speaker.length === 0) voicedSince = now();
        sounds.push(now());
        const pcm = Buffer.from(told.pcm, "base64");
        for (let i = 0; i + 1 < pcm.length; i += 2)
          speaker.push(pcm.readInt16LE(i));
        break;
      }
      case "interrupted": {
        if (speaker.length > 0) cuts.push(now());
        speaker.length = 0;
        break;
      }
      case "said": {
        noteLine(said, told.text);
        break;
      }
      case "heard": {
        noteLine(heard, told.text);
        break;
      }
      case "exchanged": {
        answeredAlone.push(`${told.heard} -> ${told.said}`);
        break;
      }
      case "ended": {
        state.ended = [told.reason, told.message].filter(Boolean).join(": ");
        break;
      }
      case "timing":
      case "usage": {
        break;
      }
      default:
    }
  };
  const session = new Session({
    apiKey,
    choices: {
      language: "English (UK)",
      softTicks: false,
      speed: "Normal",
      voice: Session === GeminiLiveSession ? "aoede" : "cedar",
    },
    greets: false,
    instructions,
    io: {
      askLife: async ({ reading, words }) => {
        asked.push(reading === undefined ? words : `${words} [${reading}]`);
        await Bun.sleep(12_000);
        return { text: ANSWER };
      },
      lookUpName: () => Promise.resolve({ names: ["Nora"] }),
      report,
    },
  });

  let words: Buffer = Buffer.alloc(0);
  let cough: number[] = [];
  const microphone = async (): Promise<void> => {
    // 125 ms through the air.
    const air: number[] = Array.from({ length: 2000 }, () => 0);
    let gate = 1;
    const start = realTime();
    for (let sent = 1; state.isOn && state.ended === undefined; sent += 1) {
      const out = Buffer.alloc(CHUNK * 2);
      const playing = speaker.splice(0, CHUNK * 1.5);
      playedSamples += playing.length;
      // Echo cancelling settles over the first seconds the voice plays, and lets less through later.
      const through = leak * (now() - voicedSince < 2500 ? 1 : 0.25);
      for (let i = 0; i < CHUNK; i += 1) {
        if (i % 480 === 0) gate = random() < 0.65 ? 1 : 0.1;
        air.push((playing[Math.floor(i * 1.5)] ?? 0) * through * gate);
        const level =
          (air.shift() ?? 0) +
          (random() - 0.5) * 60 +
          (i * 2 + 1 < words.length ? words.readInt16LE(i * 2) : 0) +
          (cough[i] ?? 0);
        out.writeInt16LE(
          Math.max(-32_768, Math.min(32_767, Math.round(level))),
          i * 2
        );
      }
      cough = cough.slice(CHUNK);
      words = words.subarray(Math.min(words.length, CHUNK * 2));
      session.hear(out.toString("base64"));
      await Bun.sleep(Math.max(0, start + sent * 100 - realTime()));
    }
  };
  const speak = async (text: string) => {
    const pcm = await spoken(text, "en");
    const start = now();
    words = pcm;
    return { end: start + pcm.length / 32, start };
  };
  /** Until the voice has been silent for `still` ms. */
  const quiet = async (still: number, most: number): Promise<void> => {
    const since = now();
    let silent = 0;
    while (
      silent < still &&
      now() - since < most &&
      state.ended === undefined
    ) {
      silent = speaker.length === 0 ? silent + 50 : 0;
      await Bun.sleep(50);
    }
  };

  await session.start();
  const sending = microphone();
  await Bun.sleep(300);
  const first = await speak(FIRST);
  await Bun.sleep(9000);
  if (leak > 0) {
    cough = Array.from(
      { length: 8000 },
      (_, i) => (random() - 0.5) * 18_000 * Math.sin((Math.PI * i) / 8000)
    );
  }
  await quiet(5000, 45_000);
  const second = await speak(SECOND);
  await Bun.sleep(3000);
  await quiet(3500, 25_000);
  const third = await speak(THIRD);
  await Bun.sleep(third.end - now() + 4000);
  const wasSpeaking = speaker.length > 0;
  const cutIn = await speak(CUT_IN);
  await Bun.sleep(cutIn.end - now() + 1500);
  await quiet(6000, 40_000);
  state.isOn = false;
  await sending;
  session.end();
  const real = [first, second, third, cutIn];
  const isHis = (at: number) =>
    real.some(({ end, start }) => at >= start && at <= end + 700);
  const cutAt = cuts.find((at) => at >= cutIn.start && at <= cutIn.end);
  return {
    answerAfterMs: real.map(({ end }) => {
      const at = sounds.find((sound) => sound > end);
      return at === undefined ? undefined : Math.round(at - end);
    }),
    answeredAlone,
    asked,
    cutInAfterMs:
      cutAt === undefined || !wasSpeaking
        ? undefined
        : Math.round(cutAt - cutIn.start),
    ended: state.ended,
    falseCuts: cuts.filter((at) => !isHis(at)).length,
    heard,
    leak,
    playedS: Math.round(playedSamples / 24_000),
    said,
  };
}

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/evals/live-voice-noise.ts <gemini|openai> [times] [leaks, 0 to 1: 0,0.06]",
  });
  const [provider = "openai", times = "2", leaks = "0,0.06"] = positionals;
  const name = provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY";
  const apiKey = process.env[name];
  if (apiKey === undefined || apiKey === "")
    throw new Error(`${name} is not set`);
  await mkdir(AUDIO, { recursive: true });
  for (const text of [FIRST, SECOND, THIRD, CUT_IN]) await spoken(text, "en");
  const prompt = await Bun.file(
    path.join(import.meta.dir, `../../prompts/${LIVE_VOICE_PROMPT}.md`)
  ).text();
  const instructions = `${prompt.replaceAll("{{owner}}", "Sam")}\n\n${BACKGROUND}`;
  await Promise.all(
    leaks.split(",").flatMap((leak) =>
      Array.from({ length: Number(times) }, async () => {
        const run = await converse(
          provider === "openai" ? OpenAILiveSession : GeminiLiveSession,
          apiKey,
          Number(leak),
          instructions
        );
        process.stdout.write(`${JSON.stringify(run)}\n`);
      })
    )
  );
  process.exit(0);
}
