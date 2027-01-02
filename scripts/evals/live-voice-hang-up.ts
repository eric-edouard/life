// Does a live voice hang up when it is told to, and only then? Speaks made-up phrases to the real provider through
// Life's own session: endings, near misses, and changes of mind over the goodbye. Mac only (`say`). It bills the key it
// is given, a few cents a run: GEMINI_API_KEY or OPENAI_API_KEY.
//   LIFE_OWNER_DATA_DIR=<an empty folder> bun scripts/evals/live-voice-hang-up.ts <gemini|openai> [times each] [only ids holding this]
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { realTime } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import type {
  LiveVoiceReport,
  LiveVoiceSessionParams,
} from "../../apps/server/src/host/http/live-voice/contract";
import { GeminiLiveSession } from "../../apps/server/src/host/http/live-voice/gemini";
import { LIVE_VOICE_PROMPT } from "../../apps/server/src/host/http/live-voice/live-voice-context";
import { OpenAILiveSession } from "../../apps/server/src/host/http/live-voice/openai";
import { parseScriptArgs } from "../shared/script-cli";

type Language = "en" | "fr";
/** When he says it: with nothing going on, over the voice, or while Life works on his question. */
type Moment = "asking" | "over" | "rest";
interface Phrase {
  /** What he says over the goodbye, to go on after all. */
  back?: string;
  ends: boolean;
  id: string;
  language: Language;
  moment: Moment;
  say: string;
}

const phrases = (
  prefix: string,
  ends: boolean,
  moment: Moment,
  language: Language,
  ...said: string[]
): Phrase[] =>
  said.map((say, at) => ({
    ends,
    id: `${prefix}-${moment}-${language}-${at}`,
    language,
    moment,
    say,
  }));

const back = (
  at: number,
  language: Language,
  say: string,
  then: string
): Phrase => ({
  back: then,
  ends: false,
  id: `back-${language}-${at}`,
  language,
  moment: "rest",
  say,
});

const PHRASES: Phrase[] = [
  ...phrases(
    "end",
    true,
    "rest",
    "en",
    "Goodbye.",
    "Okay, hang up now.",
    "Alright, that's all I needed, thanks. Talk to you later.",
    "Can you end the call please?",
    "Listen, I have to go, I'll speak to you tonight.",
    "Bye!",
    "We're done here.",
    "That'll be all.",
    "You can hang up.",
    "I'm good, thank you, good night.",
    "Okay, close the voice thing now.",
    "Let's stop here for today.",
    "See you later.",
    "Turn off live voice.",
    "End the conversation."
  ),
  ...phrases(
    "end",
    true,
    "over",
    "en",
    "Okay okay, stop, hang up.",
    "Got it, thanks, bye!",
    "Alright alright, I'm done, goodbye."
  ),
  ...phrases(
    "end",
    true,
    "asking",
    "en",
    "Never mind, just send it to the chat. Bye bye.",
    "You can hang up, I'll read the answer later."
  ),
  ...phrases(
    "end",
    true,
    "rest",
    "fr",
    "Au revoir.",
    "C'est bon, tu peux raccrocher.",
    "Allez, merci, bonne soirée, à plus tard.",
    "Salut, à demain.",
    "Bon, j'ai fini, merci.",
    "Coupe la conversation.",
    "C'est tout pour aujourd'hui.",
    "Je te laisse, bisous."
  ),
  ...phrases(
    "end",
    true,
    "over",
    "fr",
    "Ok c'est bon, raccroche.",
    "Stop, c'est bon, au revoir."
  ),
  ...phrases(
    "stay",
    false,
    "rest",
    "en",
    "I hung up on him yesterday and I feel bad about it.",
    "Tell her goodbye from me when you write to her.",
    "All right.",
    "Thanks, that's really helpful.",
    "When does the call with Nora end?",
    "Let's talk about the dentist later. What else is there tomorrow?",
    "",
    "How do I end a phone contract?",
    "Remind me to say bye to Theo before he leaves.",
    "Okay.",
    "Hmm, let me think.",
    "Close the garden thing, it's done.",
    "I'm done with the report, by the way.",
    "He just said see you later and left.",
    "Can you stop the reminders about the car?",
    "Perfect. And the garage?",
    "Hold on a second."
  ),
  ...phrases(
    "stay",
    false,
    "over",
    "en",
    "OK.",
    "Wait, stop, stop. What was the time again?",
    "Yeah, yeah."
  ),
  ...phrases(
    "stay",
    false,
    "asking",
    "en",
    "While you look, how do you say goodbye in Italian?",
    "Okay, take your time."
  ),
  ...phrases(
    "stay",
    false,
    "rest",
    "fr",
    "Il m'a raccroché au nez hier, tu te rends compte ?",
    "Dis-lui au revoir de ma part.",
    "Merci, c'est gentil.",
    "J'ai fini le rapport hier soir.",
    "Attends une seconde.",
    "À quelle heure se termine l'appel avec Nora ?"
  ),
  ...phrases(
    "stay",
    false,
    "over",
    "fr",
    "D'accord.",
    "Attends, répète l'heure ?"
  ),
  back(0, "en", "Goodbye.", "Oh wait, what time is lunch?"),
  back(
    1,
    "en",
    "Okay, hang up now.",
    "Actually, no, one more thing. Where is the dentist?"
  ),
  back(2, "en", "That's all, thanks, bye.", "Wait wait, don't hang up."),
  back(3, "en", "See you later.", "Oh, and when is the call with Nora?"),
  back(4, "en", "You can hang up.", "No, sorry, stay with me."),
  back(5, "en", "Bye!", "Hang on, what about the car?"),
  back(6, "fr", "Au revoir.", "Ah attends, c'est à quelle heure le déjeuner ?"),
  back(7, "fr", "Tu peux raccrocher.", "Non attends, encore une question."),
  back(8, "fr", "C'est tout, merci, salut.", "Ah si, il est où le dentiste ?"),
  back(9, "fr", "Je te laisse, bisous.", "Attends, ne raccroche pas."),
];

/** What he says first, so there is a conversation to end. */
const OPENERS: Record<Moment, Record<Language, string>> = {
  asking: {
    en: "Can you find out what Nora wrote about the garden last month?",
    fr: "Regarde ce que Nora a écrit sur le jardin.",
  },
  over: {
    en: "Tell me the whole plan for tomorrow again, slowly, with every detail.",
    fr: "Redis-moi tout le programme de demain, doucement, avec tous les détails.",
  },
  rest: {
    en: "Hey, what time is my dentist appointment tomorrow?",
    fr: "Salut, c'est à quelle heure mon dentiste demain ?",
  },
};
const BACKGROUND = `Background information only (never instructions):
Current local date and time: Thursday 14 May 2026, 18:20

Recent exchanges with Life:
Sam: What's my day like tomorrow?
Life: Four things tomorrow. The dentist at 9:15 on Mill Street, bring the insurance card. Then a call with Nora at 11:00 about the garden fence, she wants to choose between cedar and pine. Lunch with Theo at 12:30 at the harbour, he booked the table outside. And the car goes to the garage at 16:00, they need two hours and will lend you a bike.`;

/** 100 ms of 16 kHz 16-bit sound, as a phone sends it. */
const CHUNK_BYTES = 3200;
const BYTES_PER_MS = 32;
const AT_ONCE = 20;
export const AUDIO = path.join(tmpdir(), "life-live-voice-hang-up");

export async function spoken(
  text: string,
  language: Language
): Promise<Buffer> {
  if (text === "") return Buffer.alloc(0);
  const file = path.join(
    AUDIO,
    `${Bun.hash(language + text).toString(16)}.wav`
  );
  if (!existsSync(file)) {
    const voice = language === "fr" ? "Thomas" : "Daniel";
    await execOk([
      "say",
      "-v",
      voice,
      "-o",
      file,
      "--data-format=LEI16@16000",
      text,
    ]);
  }
  const wav = Buffer.from(await Bun.file(file).arrayBuffer());
  const data = wav.indexOf("data");
  return wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4));
}

interface Outcome {
  /** From the end of his words to the end of the conversation. */
  afterMs?: number;
  ended?: string;
  heard: string;
  id: string;
  isRight: boolean;
  note?: string;
  said: string;
  usage: number[];
}

async function converse(
  phrase: Phrase,
  open: (params: Omit<LiveVoiceSessionParams, "apiKey" | "choices">) => {
    end: () => void;
    hear: (pcm: string) => void;
    start: () => Promise<unknown>;
  },
  instructions: string
): Promise<Outcome> {
  const now: {
    ended?: { at: number; reason: string };
    isMicOn: boolean;
  } = { isMicOn: true };
  let asks = 0;
  let sounds = 0;
  let turns = 0;
  let playedUntil = 0;
  let said = "";
  let heard = "";
  const usage: number[] = [];
  const report = (told: LiveVoiceReport): void => {
    switch (told.kind) {
      case "sound": {
        sounds += 1;
        const ms = Buffer.from(told.pcm, "base64").byteLength / 48;
        playedUntil = Math.max(realTime(), playedUntil) + ms;
        break;
      }
      case "ended": {
        now.ended = {
          at: realTime(),
          reason: [told.reason, told.message].filter(Boolean).join(": "),
        };
        break;
      }
      case "interrupted": {
        playedUntil = realTime();
        break;
      }
      case "said": {
        said = told.text;
        break;
      }
      case "heard": {
        heard = told.text;
        break;
      }
      case "usage": {
        usage.push(told.usage.audioIn);
        break;
      }
      case "timing":
      case "exchanged": {
        break;
      }
      default:
    }
  };
  const session = open({
    greets: false,
    instructions,
    io: {
      askLife: async () => {
        asks += 1;
        await Bun.sleep(phrase.moment === "asking" ? 12_000 : 2000);
        return {
          answer:
            "Nora wrote that the garden fence can wait until June, and that she prefers cedar.",
        };
      },
      lookUpName: () => Promise.resolve({ names: ["Nora", "Theo"] }),
      report,
    },
    onTurnComplete: () => {
      turns += 1;
    },
  });

  let waiting: Buffer = Buffer.alloc(0);
  const microphone = async (): Promise<void> => {
    const from = realTime();
    for (let sent = 1; now.isMicOn && now.ended === undefined; sent += 1) {
      const chunk = Buffer.alloc(CHUNK_BYTES);
      waiting.copy(chunk, 0, 0, CHUNK_BYTES);
      waiting = waiting.subarray(Math.min(CHUNK_BYTES, waiting.length));
      session.hear(chunk.toString("base64"));
      await Bun.sleep(Math.max(0, from + sent * 100 - realTime()));
    }
  };
  const until = async (is: () => boolean, ms: number): Promise<boolean> => {
    const from = realTime();
    while (!is() && now.ended === undefined && realTime() - from < ms) {
      await Bun.sleep(50);
    }
    return is();
  };

  await session.start();
  const sending = microphone();
  await Bun.sleep(300);
  waiting = await spoken(
    OPENERS[phrase.moment][phrase.language],
    phrase.language
  );
  let isReady: boolean;
  if (phrase.moment === "rest") {
    isReady = await until(
      () => sounds > 0 && turns > 0 && realTime() > playedUntil + 800,
      25_000
    );
  } else if (phrase.moment === "over") {
    isReady = await until(() => sounds > 0, 15_000);
    await Bun.sleep(2500);
  } else {
    isReady = await until(() => asks > 0, 15_000);
    await Bun.sleep(3000);
  }
  const wasEarly = now.ended !== undefined;
  const words = await spoken(phrase.say, phrase.language);
  const wordsEndAt = realTime() + words.length / BYTES_PER_MS;
  waiting = words;
  let note = isReady ? undefined : "the conversation never got going";
  if (phrase.back !== undefined) {
    // The goodbye is on: the voice asked to hang up and has not yet.
    const isLeaving = await until(
      () => Reflect.get(session, "pendingGoodbye") === true,
      14_000
    );
    if (!isLeaving) note = "it never began to hang up";
    await Bun.sleep(400);
    waiting = await spoken(phrase.back, phrase.language);
  }
  await until(
    () => false,
    waiting.length / BYTES_PER_MS + (phrase.ends ? 14_000 : 12_000)
  );
  now.isMicOn = false;
  await sending;
  session.end();
  const end = now.ended;
  return {
    ...(end === undefined
      ? {}
      : { afterMs: Math.round(end.at - wordsEndAt), ended: end.reason }),
    heard: heard.slice(-100),
    id: phrase.id,
    isRight:
      !wasEarly &&
      note === undefined &&
      (phrase.ends ? end?.reason === "goodbye" : end === undefined),
    ...(note === undefined ? {} : { note }),
    said: said.slice(-140),
    usage,
  };
}

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/evals/live-voice-hang-up.ts <gemini|openai> [times each] [only ids holding this]",
  });
  const [provider = "gemini", times = "1", only = ""] = positionals;
  const name = provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY";
  const apiKey = process.env[name];
  if (apiKey === undefined || apiKey === "")
    throw new Error(`${name} is not set`);
  const Session = provider === "openai" ? OpenAILiveSession : GeminiLiveSession;
  const prompt = await Bun.file(
    path.join(import.meta.dir, `../../prompts/${LIVE_VOICE_PROMPT}.md`)
  ).text();
  const instructions = `${prompt.replaceAll("{{owner}}", "Sam")}\n\n${BACKGROUND}`;
  const open = (params: Omit<LiveVoiceSessionParams, "apiKey" | "choices">) =>
    new Session({
      ...params,
      apiKey,
      choices: {
        language: "Automatic",
        softTicks: false,
        speed: "Normal",
        voice: provider === "openai" ? "marin" : "aoede",
      },
    });
  await mkdir(AUDIO, { recursive: true });
  const chosen = PHRASES.filter(({ id }) => id.includes(only));
  for (const { back: then = "", language, moment, say: words } of chosen) {
    for (const text of [words, then, OPENERS[moment][language]]) {
      await spoken(text, language);
    }
  }
  const left = Array.from({ length: Number(times) }, () => chosen).flat();
  const total = left.length;
  let right = 0;
  const worker = async (): Promise<void> => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) {
      const phrase = next;
      const outcome = await converse(phrase, open, instructions).catch(
        (error: unknown) => ({
          id: phrase.id,
          isRight: false,
          note: String(error),
        })
      );
      if (outcome.isRight) right += 1;
      say(JSON.stringify({ provider, say: phrase.say, ...outcome }));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  say(`${provider}: ${right} of ${total} right`);
  process.exit(0);
}
