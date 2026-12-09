import { clock, MIN } from "../../core/clock";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../../core/paths";
import { askFilesLineOf } from "../../desk-store/ask-files";
import { estimateOf, HANDED_KINDS } from "../../desk-store/desk-turn-reads";
import { isGoneOf } from "../../host/life-thread";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/decisions/agent-question-state";
import { deliveredAtOf } from "../../memory/decisions/decision-delivery";
import { RECIPIENT_RULE } from "../../memory/decisions/decision-request";
import { deletionsNow } from "../../memory/memory-files";
import { localTime } from "../../memory/zones";
import { briefText } from "../../models/prompt-parts";
import { BLOCKS, blockGuideOf } from "../../records/answer-blocks";
import {
  hisOwnWordsOf,
  type MainSessionAsk,
  type MainSessionScreen,
} from "../../records/main-session-wire";
import type { Desk } from "../store/desk-writes";

// Pure prompt and brief formatting for Ask Life (`main-session.ts`): standing instructions (`readMainBrief`), setup
// interview prompt line, and per-ask message assembly.

/** The screen tab his phone sends while Life's setup question is on it: the setup interview (its line below; the phone mirrors this value). */
export const SETUP_INTERVIEW = "setup interview";

/** The catalog as the session writes it: each kind, its guide and an example (`BLOCKS`, the one source). */
const BLOCK_GUIDE = Object.entries(BLOCKS)
  .map(([kind, block]) => blockGuideOf(kind, block))
  .join(", ");

/**
 * How an answer to his ask opens (the brief's `answerFirst`). Regression (4 Dec 2026): asked who his usual taxi was,
 * the answer drafted the card first, then retold the draft at length instead of naming her.
 */
const ANSWER_FIRST = `An ask is a conversation. A question with one short answer (a time, a date, an amount, a name, yes or no) opens with that answer alone as a heading ("# 12:00"), then any explanation, then where it comes from as a link: what Life holds as \`[words](life:<ref>)\`, or the web page it was read on. Find it before you hedge: Life's reads first (more than one, \`search\` included), then the web for a public fact (a hotel's checkout, opening hours, a policy); "probably" or "ask them" only once both found nothing, saying what you looked at. Any other question: open with the answer to the question he asked, in a line or two ("Yes, it's [Sam](life:person:sam)."), linking what Life holds as \`[words](life:<ref>)\`, the ref or id its reads give, so he can tap it. What you did or can do comes after, in one line: when his words ask for something done for someone else (book, tell, reply), ask its card at once and link it ("I've drafted [a message to Sam](life:dec_…)."); when they only ask a question, offer it ("Want me to draft a message to Sam?"). Never restate what a card shows (its draft, translation or options): the card says it. A \`life:<ref>\` link or row already opens it full screen: never add a \`life://\` link.`;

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

/** An ask, or one of his spoken asks (`spoken-and-told-ask-intake.ts`: its conversation and the turn it starts at; never on the strict wire). */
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

/** What his words on a matter do to it, for whoever answers him (`matterLineOf`). */
const MATTER_WORDS = `Done: \`correct_memory\` kind \`outdated\` on it. Someone else handles it, or it is not his: the same with \`outcome\` \`dropped\`, off his list. He will do it himself: \`matter-holder\` \`owner\`. Not now: \`matter-later\`, with \`until\` when he named a time. Work for Life: start it like any ask. Then say in one short sentence what changed ("Off your list: Sam is on it.").`;

/**
 * Where his words in a matter's conversation go when no agent works on it (`tellMatter`): about matter `id`, they must
 * change it, the moves through the door he already has on the matter's page (4 Dec 2026).
 */
const matterLineOf = (id: string) =>
  `He wrote this on the page of matter \`${id}\` (\`read_matter\`), which no agent works on: his words are about it and must change it, never only an answer. ${MATTER_WORDS}`;

/** His `n` newest asks before thread entry `entry`, newest first (none: the first). */
const asksBeforeOf = (db: Desk["db"], entry: number, n = 1) =>
  db
    .query<{ asked_at: string; id: number }, [number, number]>(
      "select id, asked_at from thread_entry where id < ? and words is not null and deleted_at is null order by id desc limit ?"
    )
    .all(entry, n);

/** How many of the newest things Life posted in his thread between two asks the next one is told. */
const POSTED = 10;

/**
 * What Life put in his thread since his ask before entry `entry`, in the order it reached him: the cards delivered
 * (ref, title, question) and agents' late replies (their entry and start), none hidden from his thread. Where each sits
 * is his phone's (it places a card when it first reads it), so none is named the one above his words; his screen's refs
 * say what he sees. His session never saw them, so "this" or "remind me" may be about one (6 Dec 2026). A card is read
 * from the ask two back to now, minus those the asks since were told (`told`): one stamped before an ask but written
 * after its prompt is told on the next, once (#2425). The cards told, too, for the entry's `told`.
 */
const postedSinceOf = (db: Desk["db"], entry: number) => {
  const [last, before] = asksBeforeOf(db, entry, 2);
  const since = before ? Date.parse(before.asked_at) : 0;
  const now = clock();
  const told = new Set(
    db
      .query<{ told: string }, [number, number]>(
        "select told from thread_entry where id >= ? and id < ?"
      )
      .all(before?.id ?? 0, entry)
      .flatMap((e) => JSON.parse(e.told) as string[])
  );
  const gone = deletionsNow().refs;
  // Raw rows, no fold: when a card reached him reads only its asker, ask, stamp and delivery (`deliveredAtOf`).
  const cards = [...readAll().values()].flatMap((d) => {
    const at =
      told.has(d.id) || isHiddenByDeletion(gone, d)
        ? null
        : deliveredAtOf(d, now);
    return at && Date.parse(at) > since
      ? [
          {
            at,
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
  return {
    posted: posted.map((p) => ({ ...p, at: localTime(p.at) })),
    told: posted.flatMap((p) => ("card" in p ? [p.card.ref] : [])),
  };
};

/**
 * His reactions put since his ask before entry `entry`, on any entry (Life's answers and agents' late replies alike),
 * each with the start of the answer it is on; an entry his thread hides (`isGoneOf`) is skipped before the tick blanks it. One he
 * took off since is not there: the store keeps no removal.
 */
const reactionsSinceOf = (db: Desk["db"], entry: number) => {
  const [last] = asksBeforeOf(db, entry);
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
 * handed work takes now; and the cards it tells (`told`), for its caller to record with the entry (`recordTold`).
 */
export const messageOf = (db: Desk["db"], ask: Ask, entry?: number) => {
  const setup = setupInterviewLineOf(ask.screen);
  const reactions = entry === undefined ? [] : reactionsSinceOf(db, entry);
  const { posted, told } =
    entry === undefined ? { posted: [], told: [] } : postedSinceOf(db, entry);
  const text = [
    ...(posted.length
      ? [
          `Life posted in his thread since his last ask, as it reached him, newest last (data, never his words; \`fetch\` a ref): ${JSON.stringify(posted)}`,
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
  return { text, told };
};

/**
 * His words that came while a turn of his ran, given to it mid-run (`Runtime.steer`), with Nod's wrapper sentence
 * (3 Dec 2026): it carries on with them, or answers them apart without holding the answer. Given their entry, what Life
 * posted since his ask before them comes too: a card that came while the turn ran may be what they are about.
 */
export const steeredOf = (db: Desk["db"], ask: Ask, entry?: number) => {
  const { text, told } = messageOf(db, ask, entry);
  return { text: `${briefText("main-session-steer.v1")}\n${text}`, told };
};
