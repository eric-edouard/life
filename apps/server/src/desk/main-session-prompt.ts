import { clock, MIN } from "../core/clock";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../core/paths";
import { askFilesLineOf } from "../host/ask-files";
import { estimateOf, HANDED_KINDS } from "../host/desk-turn-reads";
import { RECIPIENT_RULE } from "../memory/card-request";
import { deletionsNow } from "../memory/memory-files";
import { localTime } from "../memory/zones";
import { briefText } from "../models/prompt-parts";
import {
  ANSWER_FIRST,
  BLOCKS,
  blockGuideOf,
  MATTER_WORDS,
} from "../records/answer-blocks";
import type {
  MainSessionAsk,
  MainSessionScreen,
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
 * How the setup interview runs: added to his ask's message after his screen, only while his phone says Life's setup
 * question is showing (`SETUP_INTERVIEW`), and his words answer it. Nothing is stored.
 */
const setupInterviewLineOf = (screen?: MainSessionScreen) =>
  screen?.tab === SETUP_INTERVIEW
    ? 'Setup interview: his answer to Life\'s setup question. Look up each person he names with `read_people_and_organizations` (`query`; his Contacts are its `others`). Propose the goals he named in one `question` ("Keep both as my goals" / "Not now"); write each only on his tapped yes with `change_directory_entry` (kind `goal`), his tap as `said`. When several people fit a name, ask which in a `which_person` block, then add or edit them with `change_directory_entry`. How Life should behave: `record_instruction`. End with one small real thing Life can do now from what he said (a reply drafted, a reminder, quotes asked), offered as a `question` with "Not now" and the act in a few words (8 characters at least), done on his tap through your door as usual. One question at a time. If his words do not answer the setup question, answer them as usual.'
    : undefined;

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

/**
 * His reactions put since his ask before entry `entry`, on any entry (Life's answers and agents' late replies alike),
 * each with the start of the answer it is on; an entry a deletion names is skipped before the tick blanks it. One he
 * took off since is not there: the store keeps no removal.
 */
const reactionsSinceOf = (db: Desk["db"], entry: number) => {
  const since =
    db
      .query<{ asked_at: string }, [number]>(
        "select asked_at from thread_entry where id < ? and words is not null and deleted_at is null order by id desc limit 1"
      )
      .get(entry)?.asked_at ?? "";
  const deleted = deletionsNow().refs;
  return db
    .query<{ answer: string | null; id: number; reactions: string }, []>(
      "select id, answer, reactions from thread_entry where reactions != '[]' and deleted_at is null"
    )
    .all()
    .filter((e) => !deleted.has(`thread:${e.id}`))
    .flatMap((e) =>
      (JSON.parse(e.reactions) as { at: string; by: string; with: string }[])
        .filter((r) => r.by === "owner" && r.at > since)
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
  return ask.words
    ? `His words, through Ask Life${lateOf(ask.wroteAt)}: ${JSON.stringify(ask.words)}`
    : `He sent files alone, through Ask Life${lateOf(ask.wroteAt)}, with no words: say what you see and what you can do with them.`;
}

/**
 * The message of one ask: his words as he sent them (or spoke them: the recording around them), the files he attached (their paths), when he wrote them if
 * they went late, his screen's refs, what changed on his phone and, given its entry (not a steer), his reactions since
 * his last ask (data, never his words: the `said` gate reads `words` alone), the setup interview's line when it is on, and how long each kind of
 * handed work takes now.
 */
export const messageOf = (db: Desk["db"], ask: Ask, entry?: number) => {
  const setup = setupInterviewLineOf(ask.screen);
  const reactions = entry === undefined ? [] : reactionsSinceOf(db, entry);
  return [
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
 * (3 Dec 2026): it carries on with them, or answers them apart without holding the answer.
 */
export const steeredOf = (db: Desk["db"], ask: Ask) =>
  `He sent this while you were working. If it adds to, changes or replaces the work in progress, apply it and continue. If it is a separate request you can answer without the earlier work, answer it in text in your next message, before or alongside your next tool call, then continue the earlier work; do not hold the answer for your final reply.\n${messageOf(db, ask)}`;
