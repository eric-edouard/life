import type { LogKind } from "../../core/log";
import { SOURCES } from "../../memory/units/sources";
import type { HostPlatform } from "../platform/host-platform-contract";
import { causeOf } from "./activity-causes";
import {
  countWordsOf,
  listOf,
  onThisComputer,
  withoutDetails,
} from "./overview-words";
import { MAP_SOURCES } from "./source-nodes";

// One line of the log in plain words, or nothing: most of what Life logs is its own upkeep. Pure: what a line only
// names by id (a task, a card, who a message went to) comes in `ActivityNames`, looked up now and never stored. Every
// kind is decided here: a new one does not compile until it has words or is `NOT_SHOWN`.

export type Line = Record<string, unknown> & { at: string; kind: string };

/** A card as Activity may name it. One he deleted, or on a hidden source, is not among `ActivityNames.cards`. */
export interface CardNames {
  /** He wrote it himself in a chat (`isOwnerComposedMessage`): asking and answering it was one tap of his. */
  isHisOwn: boolean;
  isMessage: boolean;
  question: string;
  to?: string;
}

export interface ActivityNames {
  cards: ReadonlyMap<string, CardNames>;
  /** What this computer is called on screen. */
  computer: HostPlatform["computerWord"];
  hidden: readonly string[];
  /** Tasks by id: one deleted, hidden or unreadable is absent. */
  titles: ReadonlyMap<string, string>;
}

export interface Said {
  /** Never folded with the same words before it: each is its own thing. */
  isAlone?: boolean;
  /** What he sees was done, though the line says a later step of it failed. */
  isDone?: boolean;
  opens?: string[];
  /** A source read without trouble: a sweep over all of them is one line (`sweepWordsOf`). */
  read?: string;
  words: string;
}

/** One sweep over the sources, in the order it read them: "Read Gmail, LINE and 6 more". */
export const sweepWordsOf = (sources: readonly string[]) =>
  `Read ${listOf(
    sources.length > 3
      ? [...sources.slice(0, 2), `${sources.length - 2} more`]
      : sources
  )}`;

type Word = (line: Line, names: ActivityNames) => Said | string | undefined;
/** The upkeep nobody needs words for: only `layer=full` shows it. */
const NOT_SHOWN = null;

const textOf = (value: unknown) => (typeof value === "string" ? value : "");
export const isFailedLine = (line: Line) =>
  line.level === "error" || line.ok === false;

/** A source where the map has no name for it, or not one that reads well after "read". */
const SOURCE_NAMES: Record<string, string> = {
  agent: "your coding sessions",
  "apple-health": "your health data",
  contacts: "your contacts",
  git: "your code",
  "google accounts": "your Google accounts",
  "google contacts": "your Google contacts",
  "openrouter credits": "your OpenRouter credit",
  phone: "your calls",
  photos: "your photos",
  screen: "your screen time",
  "told-life": "what you told Life",
  voice: "your recordings",
};
export const sourceNameOf = (source: unknown) =>
  SOURCE_NAMES[textOf(source)] ??
  MAP_SOURCES.find((s) => s.id === source)?.name ??
  "a source";

const isHidden = (line: Line, { hidden }: ActivityNames) =>
  hidden.includes(textOf(line.source));

/** What one unit of a source is, saved. The rest are said by the source: "Saved your calls". */
const SAVED_NOUN: Record<string, string> = {
  agent: "coding session",
  gmail: "Gmail conversation",
  imessage: "iMessage conversation",
  instagram: "Instagram conversation",
  line: "LINE conversation",
  linkedin: "LinkedIn conversation",
  mail: "Mail conversation",
  messenger: "Messenger conversation",
  notes: "note",
  telegram: "Telegram conversation",
  whatsapp: "WhatsApp conversation",
  chatgpt: "ChatGPT conversation",
  claude: "Claude conversation",
};

const savedOf: Word = (line, names) => {
  const units = Array.isArray(line.units)
    ? line.units.filter((u): u is string => typeof u === "string")
    : [];
  if (units.length === 0 || isHidden(line, names)) {
    return undefined;
  }
  const some = (verb: string, noun: string) =>
    units.length === 1
      ? `${verb} ${/^[aeio]/i.test(noun) ? "an" : "a"} ${noun}`
      : `${verb} ${countWordsOf(units.length, noun)}`;
  if (SOURCES.find((s) => s.name === line.source)?.kind === "voice") {
    return {
      isAlone: true,
      opens: units,
      words: some("Recorded", "conversation"),
    };
  }
  const noun = SAVED_NOUN[textOf(line.source)];
  return {
    opens: units,
    words:
      noun === undefined
        ? `Saved ${sourceNameOf(line.source)}`
        : some("Saved", noun),
  };
};

/** What a finished run did, by its step. One not here is upkeep. */
const DONE: Record<string, string> = {
  "memory.appointments": "Looked for appointments",
  "memory.arrival-appointments": "Looked for appointments",
  "memory.ask-visual-backfill": "Made a picture for a question",
  "memory.chat-style": "Updated your writing style",
  "memory.closeness": "Updated your close contacts",
  "memory.communication-style": "Updated your writing style",
  "memory.conversation-summaries": "Summed up a conversation",
  "memory.day-records": "Summarized your day",
  "memory.episodes": "Summarized what happened",
  "memory.extract": "Saved new facts",
  "memory.files": "Read a file someone sent",
  "memory.history": "Read older history",
  "memory.matter-observer": "Checked for things that need you",
  "memory.matter-visual": "Made a picture for a task",
  "memory.nightly": "Finished the nightly review",
  "memory.pages": "Updated notes about people",
  "memory.persona": "Updated your profile",
  "memory.project-situation": "Updated project status",
  "memory.situation": "Updated your current situation",
  "memory.voice-naming": "Identified speakers",
};

/** What a failed run was trying, by the last word of its step. */
const TRIED: Record<string, string> = {
  appointments: "read your calendar",
  "apple-health": "update your health data",
  "arrival-appointments": "look for appointments",
  arrivals: "check new messages",
  "ask-visual-backfill": "make a picture",
  backup: "back up",
  "day-records": "summarize your day",
  embed: "update search",
  episodes: "summarize what happened",
  extract: "save new facts",
  files: "read a file someone sent",
  gmail: "read Gmail",
  icons: "choose an icon",
  "matter-observer": "check for things that need you",
  "matter-visual": "make a picture",
  "naming-queue": "identify speakers",
  nightly: "finish the nightly review",
  past: "copy past events to your calendar",
  persona: "update your profile",
  poll: "check your sources",
  pull: "read your to-do list",
  read: "read your to-do list",
  requests_for_owner: "check your questions",
  screen: "identify speakers",
  sync: "catch up on your chats",
  "voice-naming": "identify speakers",
  watch: "check your sources",
};

const triedOf = (step: string) =>
  step.startsWith("email.")
    ? "send you an email"
    : (TRIED[step] ??
      TRIED[step.split(".").at(-1) ?? ""] ??
      "finish a background job");

const titleOf = (line: Line, { titles }: ActivityNames) =>
  titles.get(textOf(line.matter));

const ofCard = (
  line: Line,
  { cards }: ActivityNames,
  say: (card: CardNames | undefined) => Said | string | undefined
) => say(cards.get(cardIdOf(line)));

/** A send's line names its card by the attempt's id: `<card>`, or `<card>.v2` once asked again, `.p2` for its next part. */
export const cardIdOf = (line: Line) => textOf(line.id).split(".")[0] ?? "";

const toOf = (card: CardNames | undefined) =>
  card?.to === undefined ? "" : ` to ${card.to}`;

const sentOf: Word = (line, names) => {
  if (line.preemptError !== undefined) {
    return undefined;
  }
  return ofCard(line, names, (card) => {
    const message =
      card?.isHisOwn === true ? "your message" : "a message you approved";
    if (line.outcome === "deleted") {
      return "Deleted a message you had sent";
    }
    if (line.outcome === "deleted-unrecorded") {
      // Gone for everyone: only Life's note of it failed, and is written again.
      return { isDone: true, words: "Deleted a message you had sent" };
    }
    if (line.outcome === "may have gone") {
      return "A message may have been sent. Check the chat.";
    }
    return isFailedLine(line)
      ? `Couldn’t send ${message}${toOf(card)}`
      : `Sent ${message}${toOf(card)}`;
  });
};

const turnOf: Word = (line, names) => {
  if (line.phase !== "ended" || line.outcome === "cut") {
    return undefined;
  }
  const title = titleOf(line, names);
  if (isFailedLine(line)) {
    return title === undefined
      ? "An agent couldn’t finish"
      : `Couldn’t finish: ${title}`;
  }
  if (title !== undefined) {
    return `Worked on: ${title}`;
  }
  return line.outcome === "replied" ? "Answered you" : "An agent did some work";
};

const readOf: Word = (line, names) => {
  // What this window's own reads log (`fact-within.ts`) is not news in the window.
  if (isHidden(line, names) || textOf(line.what).startsWith("overview")) {
    return undefined;
  }
  if (isFailedLine(line)) {
    return `Couldn’t read ${sourceNameOf(line.source)}`;
  }
  return typeof line.count === "number" && line.count > 0
    ? {
        read: sourceNameOf(line.source),
        words: sweepWordsOf([sourceNameOf(line.source)]),
      }
    : undefined;
};

const WORD_OF_KIND: Record<LogKind, Word | typeof NOT_SHOWN> = {
  "agent-service.arrivals": NOT_SHOWN,
  "agent-service.asks": NOT_SHOWN,
  "agent-service.change": NOT_SHOWN,
  "agent-service.close_deferred": NOT_SHOWN,
  "agent-service.fold": NOT_SHOWN,
  "agent-service.gate": NOT_SHOWN,
  "agent-service.hand_out": NOT_SHOWN,
  "agent-service.intention": NOT_SHOWN,
  "agent-service.move": NOT_SHOWN,
  "agent-service.net": NOT_SHOWN,
  "agent-service.queued": NOT_SHOWN,
  "agent-service.runtime": (line) =>
    isFailedLine(line) ? "An agent had a problem" : undefined,
  "agent-service.session_open": NOT_SHOWN,
  "agent-service.session_taken_back": NOT_SHOWN,
  "agent-service.step_recovered": NOT_SHOWN,
  "agent-service.store_step": NOT_SHOWN,
  "agent-service.trust_boundary": NOT_SHOWN,
  "agent-service.turn": turnOf,
  "calendar.write": () => "Updated your Life calendar",
  // His own tap in a chat: no news to him.
  "chat.act": NOT_SHOWN,
  "draft.send": sentOf,
  "email.sent": () => "Sent you an email",
  "file.read": (line) =>
    isFailedLine(line) || line.error !== undefined
      ? "Couldn’t read a file someone sent"
      : undefined,
  "matter.carry": NOT_SHOWN,
  "matter.catch": NOT_SHOWN,
  "matter.icons": NOT_SHOWN,
  "matter.stale_write": NOT_SHOWN,
  "matter.sweep": NOT_SHOWN,
  "matter.wait_matched": NOT_SHOWN,
  "matter.written": (line, names) => {
    const title = titleOf(line, names);
    return title === undefined ? "Updated a task" : `Updated: ${title}`;
  },
  "mcp.call": NOT_SHOWN,
  "memory.deleted": () => "Deleted what you asked from memory",
  "memory.units": savedOf,
  "model.local": NOT_SHOWN,
  // The run it served says what failed.
  "model.retry": NOT_SHOWN,
  "model.run": NOT_SHOWN,
  offline: () => "This Mac was offline",
  "paused_imports.offer": NOT_SHOWN,
  "perf.heap": NOT_SHOWN,
  "perf.span": NOT_SHOWN,
  "photos.describe": (line, names) =>
    typeof line.described === "number" &&
    line.described > 0 &&
    !names.hidden.includes("photos")
      ? `Described ${countWordsOf(line.described, "photo")}`
      : undefined,
  "quota.read": NOT_SHOWN,
  "requestForOwner.answered": (line, names) =>
    ofCard(line, names, (card) => {
      if (card?.isHisOwn === true) {
        return undefined;
      }
      if (line.undone === true) {
        return "You undid an answer";
      }
      return card
        ? `You answered: ${card.question}`
        : "You answered a question";
    }),
  "requestForOwner.asked": (line, names) =>
    ofCard(line, names, (card) => {
      if (card?.isHisOwn === true) {
        return undefined;
      }
      if (card?.isMessage === true) {
        return `Asked you to approve a message${toOf(card)}`;
      }
      return card
        ? `Asked you a question: ${card.question}`
        : "Asked you a question";
    }),
  "requestForOwner.draft_edited": () => "You edited a message",
  "requestForOwner.push_accepted": () => "Notified your iPhone",
  "requestForOwner.withdrawn": (line, names) =>
    ofCard(line, names, (card) =>
      card ? `Withdrew a question: ${card.question}` : "Withdrew a question"
    ),
  "resource.sample": NOT_SHOWN,
  "run.end": (line) => DONE[textOf(line.step)],
  "run.entered": NOT_SHOWN,
  "run.error": (line) =>
    line.step === "crash"
      ? "Part of Life stopped and started again"
      : `Couldn’t ${triedOf(textOf(line.step))}`,
  "run.start": NOT_SHOWN,
  "settings.agent_selection_converted": NOT_SHOWN,
  "source.read": readOf,
  "spoken.direct": NOT_SHOWN,
  "spoken.dropped": NOT_SHOWN,
  "spoken.wake": () => "Heard “Hey Life”",
  "sync.pull": NOT_SHOWN,
  "thread.accepted": NOT_SHOWN,
  "trigger.missed": NOT_SHOWN,
  "voice.write": NOT_SHOWN,
  "watch.exact_alerts": NOT_SHOWN,
  "windows.never-sleep.restore-failed": () =>
    "Couldn’t restore when this Mac sleeps",
};

/** What Life did on his word (`action-log.ts`), where no line of the log says it. A send, a card and a deletion have theirs. */
const ACTS: Record<string, string> = {
  "calendar event": "Added an event you approved",
  directory: "Updated your people and projects",
  instruction: "Saved an instruction of yours",
  "paired-app": "Changed your connected apps",
  setting: "Changed a setting",
};

const UPKEEP: Said = { words: "Background work" };

const saidOf = (line: Line, names: ActivityNames): Said | undefined => {
  const word: Word | null | undefined =
    line.kind === "act"
      ? () => ACTS[textOf(line.act)]
      : (WORD_OF_KIND as Record<string, Word | null | undefined>)[line.kind];
  const said = word?.(line, names);
  return typeof said === "string" ? { words: said } : said;
};

/** `line` in words. None when it is not shown; with `isFull`, a plain word for that too. */
export function wordsOfLine(line: Line, names: ActivityNames, isFull = false) {
  const said =
    saidOf(line, names) ??
    (isFull
      ? isFailedLine(line)
        ? { words: "A background step didn’t work" }
        : UPKEEP
      : undefined);
  if (said === undefined) {
    return undefined;
  }
  const isFailure = isFailedLine(line) && said.isDone !== true;
  return {
    detail: isFailure ? causeOf(line.error ?? line.why, names.computer) : null,
    isAlone: said.isAlone ?? false,
    isFailure,
    opens: said.opens ?? [],
    ...(said.read !== undefined && { read: said.read }),
    words: onThisComputer(withoutDetails(said.words), names.computer),
  };
}
