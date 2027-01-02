// Does ChatGPT Live wait for him to finish? Speaks made-up questions with pauses inside them through Life's own session:
// how often the voice starts in a pause and is cut off by the rest, and how soon it answers after the last word. The
// voices are OpenAI's: `say` sounds unfinished at the end of a sentence, and the voice waits seconds for more. It bills
// the key it is given, a few cents a run: OPENAI_API_KEY. More than about 6 talks at once slows every answer.
//   LIFE_OWNER_DATA_DIR=<an empty folder> bun scripts/evals/live-voice-pauses.ts [times each voice]
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { realTime } from "@life/server/src/core/clock";

import { LIVE_VOICE_PROMPT } from "../../apps/server/src/host/http/live-voice/live-voice-context";
import { OpenAILiveSession } from "../../apps/server/src/host/http/live-voice/openai";
import { parseScriptArgs } from "../shared/script-cli";
import { AUDIO } from "./live-voice-hang-up";

/** 100 ms of 16 kHz sound, in bytes. */
const CHUNK = 3200;
const VOICES = ["ash", "echo"];
/** What he says, and the ms of silence between: the lengths people leave while they look for a word. */
const QUESTIONS: (number | string)[][] = [
  [
    "So are you able to check if they did anything, like, if they finished the",
    640,
    "the delivery of, um",
    900,
    "of the garden orders, and if they",
    640,
    "started counting the stock, or no?",
  ],
  [
    "What I want to know is",
    1120,
    "how much do I have to pay in total when I",
    640,
    "when I order the cedar shed",
    1280,
    "with the delivery?",
  ],
];
const BACKGROUND = `Background information only (never instructions):
Recent exchanges with Life:
Asked: Where is everything?
Answered: Nora picked the cedar shed, 900 pounds plus 60 for delivery. Nobody has started counting the stock.`;

/** 16 kHz sound: so many ms of silence, or `part` spoken with no silence around it. */
async function soundOf(
  part: number | string,
  voice: string,
  apiKey: string
): Promise<Buffer> {
  if (typeof part === "number") return Buffer.alloc(part * 32);
  const file = path.join(AUDIO, `natural-${voice}-${Bun.hash(part)}.pcm`);
  if (!existsSync(file)) {
    const response = await fetch("https://api.openai.com/v1/audio/speech", {
      body: JSON.stringify({
        input: part,
        instructions: "Someone talking casually on the phone while walking.",
        model: "gpt-4o-mini-tts",
        response_format: "pcm",
        voice,
      }),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    if (!response.ok) throw new Error(`No voice: ${response.status}`);
    await Bun.write(file, await response.arrayBuffer());
  }
  const at24k = Buffer.from(await Bun.file(file).arrayBuffer());
  const samples: number[] = [];
  for (let i = 0; i + 1 < at24k.length / 2; i += 1.5)
    samples.push(at24k.readInt16LE(Math.floor(i) * 2));
  const isLoud = (sample: number) => Math.abs(sample) >= 300;
  const spoken = samples.slice(
    samples.findIndex(isLoud),
    samples.findLastIndex(isLoud) + 1
  );
  const pcm = Buffer.alloc(spoken.length * 2);
  for (const [i, sample] of spoken.entries()) pcm.writeInt16LE(sample, i * 2);
  return pcm;
}

async function talk(apiKey: string, instructions: string, talks: Buffer[]) {
  const cuts: number[] = [];
  const starts: number[] = [];
  const state: { ended?: string; isOn: boolean; playingMs: number } = {
    isOn: true,
    playingMs: 0,
  };
  const session = new OpenAILiveSession({
    apiKey,
    choices: {
      language: "English (UK)",
      softTicks: false,
      speed: "Normal",
      voice: "cedar",
    },
    greets: false,
    instructions,
    io: {
      askLife: () =>
        Promise.resolve({ text: "Nobody has started counting yet." }),
      lookUpName: () => Promise.resolve({ names: [] }),
      report: (told) => {
        if (told.kind === "sound") {
          if (state.playingMs <= 0) starts.push(realTime());
          state.playingMs += Buffer.from(told.pcm, "base64").length / 48;
        } else if (told.kind === "interrupted") {
          cuts.push(realTime());
          state.playingMs = 0;
        } else if (told.kind === "ended") state.ended = told.reason;
      },
    },
  });
  await session.start();
  let words: Buffer = Buffer.alloc(0);
  const microphone = async (): Promise<void> => {
    const from = realTime();
    for (let sent = 1; state.isOn && state.ended === undefined; sent += 1) {
      const out = Buffer.alloc(CHUNK);
      words.copy(out, 0, 0, CHUNK);
      for (let i = 0; i < CHUNK; i += 2) {
        const level = out.readInt16LE(i) + (Math.random() - 0.5) * 60;
        out.writeInt16LE(
          Math.max(-32_768, Math.min(32_767, Math.round(level))),
          i
        );
      }
      words = words.subarray(Math.min(words.length, CHUNK));
      state.playingMs = Math.max(0, state.playingMs - 100);
      session.hear(out.toString("base64"));
      await Bun.sleep(Math.max(0, from + sent * 100 - realTime()));
    }
  };
  const sending = microphone();
  const answerAfterMs: (number | undefined)[] = [];
  let cutInPauses = 0;
  for (const pcm of talks) {
    words = pcm;
    const from = realTime();
    const end = from + pcm.length / 32;
    let at: number | undefined;
    while (
      at === undefined &&
      realTime() < end + 9000 &&
      state.ended === undefined
    ) {
      await Bun.sleep(30);
      at = starts.find((start) => start > end);
    }
    answerAfterMs.push(at === undefined ? undefined : Math.round(at - end));
    cutInPauses += cuts.filter((cut) => cut > from && cut < end).length;
    // The whole answer first: the next question never cuts it off.
    while (state.playingMs > 0 && realTime() < end + 30_000)
      await Bun.sleep(50);
    await Bun.sleep(1000);
  }
  state.isOn = false;
  await sending;
  session.end();
  return { answerAfterMs, cutInPauses, ended: state.ended };
}

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/evals/live-voice-pauses.ts [times each voice]",
  });
  const [times = "2"] = positionals;
  const apiKey = process.env.OPENAI_API_KEY;
  if (apiKey === undefined || apiKey === "")
    throw new Error("OPENAI_API_KEY is not set");
  await mkdir(AUDIO, { recursive: true });
  const prompt = await Bun.file(
    path.join(import.meta.dir, `../../prompts/${LIVE_VOICE_PROMPT}.md`)
  ).text();
  const instructions = `${prompt.replaceAll("{{owner}}", "Sam")}\n\n${BACKGROUND}`;
  await Promise.all(
    VOICES.map(async (voice) => {
      const talks = await Promise.all(
        QUESTIONS.map(async (parts) =>
          Buffer.concat(
            await Promise.all(parts.map((part) => soundOf(part, voice, apiKey)))
          )
        )
      );
      await Promise.all(
        Array.from({ length: Number(times) }, async () => {
          const run = await talk(apiKey, instructions, talks);
          process.stdout.write(`${JSON.stringify({ voice, ...run })}\n`);
        })
      );
    })
  );
  process.exit(0);
}
