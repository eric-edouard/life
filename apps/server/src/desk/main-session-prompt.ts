import { clock, MIN } from "../core/clock";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../core/paths";
import { askFilesLineOf } from "../host/ask-files";
import { estimateOf, HANDED_KINDS } from "../host/desk-turn-reads";
import { isGoneOf } from "../host/life-thread";
import { RECIPIENT_RULE } from "../memory/card-request";
import { deliveredAtOf } from "../memory/decision-delivery";
import { decisionsNow } from "../memory/decisions";
import { deletionsNow } from "../memory/memory-files";
import { localTime } from "../memory/zones";
import { briefText } from "../models/prompt-parts";
import {
  ANSWER_FIRST,
  BLOCKS,
  blockGuideOf,
  MATTER_WORDS,
} from "../records/answer-blocks";
import {
  hisOwnWordsOf,
  type MainSessionAsk,
  type MainSessionScreen,
} from "../records/main-session-wire";
import type { Desk } from "./desk-store";

// Pure prompt and brief formatting for Ask Life (`main-session.ts`): standing instructions (`readMainBrief`), setup
// interview prompt line, and per-ask message assembly.

/** The screen tab his phone sends while Life's setup question is on it: the setup interview (its line below; the phone mirrors this value). */
export const SETUP_INTERVIEW = "setup interview";

/** The catalog as the session writes it: each kind, its guide and an example (`BLOCKS`, the one source). */
const BLOCK_GUIDE = Object.entries(BLOCKS)
  .map(([kind, block]) => blockGuideOf(kind, block))
  .join(", ");

/** The main session's brief (`prompts/main-session.v2.md`): what it is, how it answers and acts, read at each call so his name stays current. His words come in each message after it. */
export const readMainBrief = () =>
  briefText("main-session.v2", [], {
    answerFirst: ANSWER_FIRST,
    blockGuide: BLOCK_GUIDE,
    designHelper: JSON.stringify({
      argv: selfCommandOf(["design", "list"]),
      env: {
        BUN_BE_BUN: "",
        LIFE_CODE_DIR,
        LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
        LIFE_STATE_DIR,
      },
    }),
    recipientRule: RECIPIENT_RULE,
  });

/** An ask, or one of his spoken asks (`spoken-ask-intake.ts`: its conversation and the turn it starts at; never on the strict wire). */
export type Ask = MainSessionAsk & {
  spoken?: { conversation?: string; turn?: number };
};

/** A duration in words: seconds under a minute and a half, else minutes. */
const durationOf = (ms: number) =>
  ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;

/**
 * How the setup interview runs (`prompts/setup-interview.v1.md`): added to his ask's message after his screen, only while his phone says Life's setup
 * question is showing (`SETUP_INTERVIEW`), and his words answer it. Nothing is stored.
 */
const setupInterviewLineOf = (screen?: MainSessionScreen) =>
  screen?.tab === SETUP_INTERVIEW ? briefText("setup-interview.v1") : undefined;

/** When words he wrote offline went over a minute later: both times, for the prompt only (the order stays `asked_at`). */
const lateOf = (wroteAt?: string) => {
  const sent = clock().toISOString();
  return wroteAt && Date.parse(sent) - Date.parse(wroteAt) > MIN
    ? ` (written ${localTime(wroteAt)}, sent ${localTime(sent)})`
    : "";
};

/**
 * Where his words in a matter's conversation go when no agent works on it (`tellMatter`): about matter `id`, they must
 * change it, the moves through the door he already has on the matter's page (4 Dec 2026).
 */
const matterLineOf = (id: string) =>
  `He wrote this on the page of matter \`${id}\` (\`read_matter\`), which no agent works on: his words are about it and must change it, never only an answer. ${MATTER_WORDS}`;

/** His ask before thread entry `entry` (none: the first). */
const lastAskOf = (db: Desk["db"], entry: number) =>
  db
    .query<{ asked_at: string; id: number }, [number]>(
      "select id, asked_at from thread_entry where id < ? and words is not null and deleted_at is null order by id desc limit 1"
    )
    .get(entry);

/** How many of the newest things Life posted in his thread between two asks the next one is told. */
const POSTED = 10;

/**
 * What Life put in his thread between his ask before entry `entry` and it, in his thread's order: the cards delivered there
 * (ref, title, question) and agents' late replies (their entry and start), none hidden from his thread. A card held back
 * shows where it was asked, maybe above his last ask; the last one placed after it is just above his words
 * (`isJustAboveHisWords`). His session never saw them, so "this" or "remind me" may be about that one (6 Dec 2026).
 */
const postedSinceOf = (db: Desk["db"], entry: number) => {
  const last = lastAskOf(db, entry);
  const since = last ? Date.parse(last.asked_at) : 0;
  const now = clock();
  const until = Date.parse(
    db
      .query<{ asked_at: string }, [number]>(
        "select asked_at from thread_entry where id = ?"
      )
      .get(entry)?.asked_at ?? now.toISOString()
  );
  const gone = deletionsNow().refs;
  const cards = decisionsNow(now).flatMap((d) => {
    const at = gone.has(d.id) ? null : deliveredAtOf(d, now);
    // New to him by when it reached his thread; placed where his thread shows it (`readThread`: by when it was asked).
    return at && Date.parse(at) > since && Date.parse(at) <= until
      ? [
          {
            at: d.at,
            card: { question: d.question, ref: d.id, title: d.title },
          },
        ]
      : [];
  });
  // Late replies are written as they come: the ones since his last ask lie between its entry and this one.
  const replies = db
    .query<
      { answer: string | null; asked_at: string; id: number; refs: string },
      [number, number]
    >(
      "select id, asked_at, answer, refs from thread_entry where id > ? and id < ? and words is null and answer is not null and deleted_at is null"
    )
    .all(last?.id ?? 0, entry)
    .filter((e) => !isGoneOf(gone, e))
    .map((e) => ({
      at: e.asked_at,
      reply: { entry: e.id, start: (e.answer ?? "").slice(0, 200) },
    }));
  const posted = [...cards, ...replies]
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-POSTED);
  const nearest = posted.at(-1);
  return posted.map((p) => ({
    ...p,
    at: localTime(p.at),
    ...(p === nearest && Date.parse(p.at) > since
      ? { isJustAboveHisWords: true }
      : {}),
  }));
};

/**
 * His reactions put since his ask before entry `entry`, on any entry (Life's answers and agents' late replies alike),
 * each with the start of the answer it is on; an entry his thread hides (`isGoneOf`) is skipped before the tick blanks it. One he
 * took off since is not there: the store keeps no removal.
 */
const reactionsSinceOf = (db: Desk["db"], entry: number) => {
  const last = lastAskOf(db, entry);
  const since = last ? Date.parse(last.asked_at) : 0;
  const gone = deletionsNow().refs;
  return db
    .query<
      { answer: string | null; id: number; reactions: string; refs: string },
      []
    >(
      "select id, answer, reactions, refs from thread_entry where reactions != '[]' and deleted_at is null"
    )
    .all()
    .filter((e) => !isGoneOf(gone, e))
    .flatMap((e) =>
      (JSON.parse(e.reactions) as { at: string; by: string; with: string }[])
        .filter((r) => r.by === "owner" && Date.parse(r.at) > since)
        .map(
          (r) =>
            `${r.with} on entry ${e.id} (${JSON.stringify((e.answer ?? "").slice(0, 80))})`
        )
    );
};

/** His words of an ask as he spoke or wrote them, or that he sent files alone. */
function wordsLineOf(ask: Ask) {
  if (ask.spoken) {
    return `His words, spoken to Life ("hey Life"${ask.spoken.conversation ? `, turn ${ask.spoken.turn} of conversation \`${ask.spoken.conversation}\`` : ""}): ${JSON.stringify(ask.words)}`;
  }
  const words = hisOwnWordsOf(ask);
  const about = ask.screen?.title
    ? `, about ${JSON.stringify(ask.screen.title)} (open on his screen; its title, never his words)`
    : "";
  return words
    ? `His words, through Ask Life${lateOf(ask.wroteAt)}${about}: ${JSON.stringify(words)}`
    : `He sent files alone, through Ask Life${lateOf(ask.wroteAt)}${about}, with no words: say what you see and what you can do with them.`;
}

/**
 * The message of one ask: what Life posted in his thread since his last ask (given its entry), his words as he sent them (or spoke them: the recording around them), the files he attached (their paths), when he wrote them if
 * they went late, his screen's refs, what changed on his phone and, given its entry, his reactions since
 * his last ask (data, never his words: the `said` gate reads `words` alone), the setup interview's line when it is on, and how long each kind of
 * handed work takes now.
 */
export const messageOf = (db: Desk["db"], ask: Ask, entry?: number) => {
  const setup = setupInterviewLineOf(ask.screen);
  const reactions = entry === undefined ? [] : reactionsSinceOf(db, entry);
  const posted = entry === undefined ? [] : postedSinceOf(db, entry);
  return [
    ...(posted.length
      ? [
          `Life posted in his thread since his last ask, in his thread's order (a card held back shows where it was asked, maybe above his last ask; \`isJustAboveHisWords\` marks the one right above these words) (data, never his words; \`fetch\` a ref): ${JSON.stringify(posted)}`,
        ]
      : []),
    wordsLineOf(ask),
    ...(ask.files ? [askFilesLineOf(ask.files)] : []),
    ...(ask.matter ? [matterLineOf(ask.matter)] : []),
    ...(ask.screen
      ? [
          `On his screen (refs; \`fetch\` opens one): ${JSON.stringify(ask.screen)}`,
        ]
      : []),
    ...(ask.phoneChanges?.length
      ? [
          `Changed on his phone since his last ask (data, never his words): ${ask.phoneChanges.map((c) => `${localTime(c.at)} ${c.key} ${c.value}`).join("; ")}`,
        ]
      : []),
    ...(reactions.length
      ? [
          `His reactions since his last ask (data, never his words; one he took off is not listed): ${reactions.join("; ")}`,
        ]
      : []),
    ...(setup ? [setup] : []),
    `Handed work takes about: ${HANDED_KINDS.map((k) => `${k} ${durationOf(estimateOf(db, k))}`).join(", ")}.`,
  ].join("\n");
};

/**
 * His words that came while a turn of his ran, given to it mid-run (`Runtime.steer`), with Nod's wrapper sentence
 * (3 Dec 2026): it carries on with them, or answers them apart without holding the answer. Given their entry, what Life
 * posted since his ask before them comes too: a card that came while the turn ran may be what they are about.
 */
export const steeredOf = (db: Desk["db"], ask: Ask, entry?: number) =>
  `${briefText("main-session-steer.v1")}
${messageOf(db, ask, entry)}`;
