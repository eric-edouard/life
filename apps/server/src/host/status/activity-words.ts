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
// kind is decided here: a new one does not compile until it has words, upkeep's (`upkeep`) included.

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
  /** What nobody needs to be told: only `layer=full` shows it. */
  isUpkeep?: boolean;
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
const quietly = (words: string): Said => ({ isUpkeep: true, words });
const upkeep = (words: string) => () => quietly(words);

const textOf = (value: unknown) => (typeof value === "string" ? value : "");
export const isFailedLine = (line: Line) =>
  line.level === "error" || line.ok === false;

/** What Life reads that is no source of its own. */
const OTHER_READS: Record<string, string> = {
  contacts: "your contacts",
  "google accounts": "your Google accounts",
  "google contacts": "your Google contacts",
  "openrouter credits": "your OpenRouter credit",
};
const sourceNamed = (source: unknown) => SOURCES.find((s) => s.name === source);
export const sourceNameOf = (source: unknown) =>
  OTHER_READS[textOf(source)] ??
  sourceNamed(source)?.activity?.name ??
  MAP_SOURCES.find((s) => s.id === source)?.name ??
  "a source";

const isHidden = (line: Line, { hidden }: ActivityNames) =>
  hidden.includes(textOf(line.source));

const savedOf: Word = (line, names) => {
  const units = Array.isArray(line.units)
    ? line.units.filter((u): u is string => typeof u === "string")
    : [];
  if (units.length === 0 || isHidden(line, names)) {
    return quietly("Checked what to save");
  }
  const some = (verb: string, noun: string) =>
    units.length === 1
      ? `${verb} ${/^[aeio]/i.test(noun) ? "an" : "a"} ${noun}`
      : `${verb} ${countWordsOf(units.length, noun)}`;
  if (sourceNamed(line.source)?.kind === "voice") {
    return {
      isAlone: true,
      opens: units,
      words: some("Recorded", "conversation"),
    };
  }
  // None: said by the source itself, "Saved your calls".
  const noun = sourceNamed(line.source)?.activity?.saved;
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
  "memory.matter-briefing": "Updated where a matter stands",
  "memory.matter-observer": "Checked for things that need you",
  "memory.nightly": "Finished the nightly review",
  "memory.pages": "Updated notes about people",
  "memory.person-now": "Updated a person's page",
  "memory.person-portrait": "Drew a person's portrait",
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
  day: "update your memory",
  "day-records": "summarize your day",
  embed: "update search",
  episodes: "summarize what happened",
  extract: "save new facts",
  files: "read a file someone sent",
  "first-message": "prepare a first message",
  gmail: "read Gmail",
  icons: "choose an icon",
  index: "update search",
  "matter-briefing": "update where a matter stands",
  "matter-observer": "check for things that need you",
  "messaging-chat-filters": "sort your chats",
  "messaging-translate-received": "translate messages you received",
  "naming-queue": "identify speakers",
  nightly: "finish the nightly review",
  "owner-step-look": "check your next steps",
  past: "copy past events to your calendar",
  "person-now": "update a person's page",
  "person-portrait": "draw a person's portrait",
  persona: "update your profile",
  poll: "check your sources",
  "project-situation": "update project status",
  "project-situations": "update project status",
  pull: "read your to-do list",
  read: "read your to-do list",
  requests_for_owner: "check your questions",
  screen: "identify speakers",
  situation: "update your current situation",
  situations: "update your current situation",
  sync: "catch up on your chats",
  units: "gather what’s new",
  "voice-naming": "identify speakers",
  watch: "check your sources",
};

const knownJobOf = (step: string) =>
  step.startsWith("email.")
    ? "send you an email"
    : (TRIED[step] ?? TRIED[step.split(".").at(-1) ?? ""]);

const triedOf = (step: string) => knownJobOf(step) ?? "finish a background job";

/** A job in the full log: one with no words of its own goes by its step's name. */
const jobOf = (step: unknown) =>
  knownJobOf(textOf(step)) ??
  (textOf(step).split(".").at(-1) ?? "").replaceAll("-", " ");

/** What the AI was asked to do, by its prompt's name ("memory-extract.v12"). */
const modelRunOf: Word = (line) => {
  const job = knownJobOf(
    textOf(line.prompt)
      .replace(/\.v\d.*$/, "")
      .replace(/^memory-/, "")
  );
  return quietly(job === undefined ? "Used AI" : `Used AI to ${job}`);
};

/** Tools whose names don't say in plain words what was asked. */
const ASKED: Record<string, string> = {
  ask_life: "asked Life a question",
  "events/poll": "checked for news",
};

/** What an app or an agent asked Life for, by the tool's name ("read_chat_list"). */
const callOf: Word = (line) => {
  const tool = textOf(line.tool).replaceAll(/[_/]/g, " ");
  const { kind } = (line.reader ?? {}) as { kind?: unknown };
  const who = kind === "agent" ? "An agent" : "Your phone or an app";
  const said = ASKED[textOf(line.tool)];
  if (said !== undefined) {
    return quietly(`${who} ${said}`);
  }
  return quietly(tool === "" ? `${who} asked Life` : `${who} asked: ${tool}`);
};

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
    return quietly(
      line.phase === "begun"
        ? "An agent started working"
        : line.outcome === "cut"
          ? "An agent was interrupted"
          : "An agent kept working"
    );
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
  if (isHidden(line, names)) {
    return quietly("Checked a source");
  }
  if (textOf(line.what).startsWith("overview")) {
    return quietly("Updated this window");
  }
  if (isFailedLine(line)) {
    return `Couldn’t read ${sourceNameOf(line.source)}`;
  }
  return typeof line.count === "number" && line.count > 0
    ? {
        read: sourceNameOf(line.source),
        words: sweepWordsOf([sourceNameOf(line.source)]),
      }
    : quietly(`Checked ${sourceNameOf(line.source)}`);
};

const WORD_OF_KIND: Record<LogKind, Word> = {
  "agent-service.arrivals": upkeep("Agents’ background work"),
  "agent-service.asks": upkeep("Checked your requests to agents"),
  "agent-service.change": upkeep("Updated an agent"),
  "agent-service.close_deferred": upkeep("Kept an agent’s work open"),
  "agent-service.fold": upkeep("Agents’ background work"),
  "agent-service.gate": upkeep("Decided when to show a question"),
  "agent-service.hand_out": upkeep("Agents’ background work"),
  "agent-service.intention": upkeep("Agents’ background work"),
  "agent-service.move": upkeep("Moved an agent"),
  "agent-service.net": upkeep("Agents’ background work"),
  "agent-service.project-git-init": upkeep("Agents’ background work"),
  "agent-service.queued": upkeep("Told an agent about news"),
  "agent-service.reminder": upkeep("Rang a reminder"),
  "agent-service.runtime": (line) =>
    isFailedLine(line)
      ? "An agent had a problem"
      : quietly("Agents’ background work"),
  "agent-service.session_open": upkeep("Agents’ background work"),
  "agent-service.session_taken_back": upkeep("Agents’ background work"),
  "agent-service.step_recovered": upkeep("A job that had failed works again"),
  "agent-service.store_step": upkeep("Updated the agents’ storage"),
  "agent-service.tell_now": upkeep("Told you something now"),
  "agent-service.trust_boundary": upkeep(
    "Held back work a stranger’s message started"
  ),
  "agent-service.turn": turnOf,
  "backup.staging-cleanup-failed": () =>
    "Couldn’t remove temporary backup files",
  "browser-turn.step": upkeep("Handed a browser step to you"),
  "calendar.write": () => "Updated your Life calendar",
  "call-sound.spool.failed": () => "Couldn’t remove old call recordings",
  "call-sound.spool.retired": upkeep("Removed old call recordings"),
  // His own tap in a chat: no news to him.
  "chat.act": upkeep("You did something in a chat"),
  "draft.send": sentOf,
  "email.sent": ({ id }) =>
    typeof id === "string" && id.startsWith("gmail:")
      ? "Emailed you the nightly report"
      : "Told you about a problem",
  "file.read": (line) =>
    isFailedLine(line) || line.error !== undefined
      ? "Couldn’t read a file someone sent"
      : quietly("Read a file someone sent"),
  "matter.carry": upkeep("Tasks’ background work"),
  "matter.catch": upkeep("Tasks’ background work"),
  "mac-link.relay_changed": upkeep("The computer’s link to the iPhone changed"),
  "matter.icons": upkeep("Tasks’ background work"),
  "matter.stale_write": upkeep("Skipped an outdated change to a task"),
  "matter.sweep": upkeep("Reviewed your tasks"),
  "matter.wait_matched": upkeep("Found news about a task"),
  "matter.written": (line, names) => {
    const title = titleOf(line, names);
    return title === undefined ? "Updated a task" : `Updated: ${title}`;
  },
  "mcp.call": callOf,
  "memory.deleted": () => "Deleted what you asked from memory",
  "memory.units": savedOf,
  "model.local": upkeep("Used AI on this Mac"),
  // The run it served says what failed.
  "model.retry": upkeep("Asked the AI again"),
  "model.run": modelRunOf,
  offline: () => "This Mac was offline",
  "paused_imports.offer": upkeep("Offered to report an import problem"),
  "perf.heap": upkeep("Measured memory use"),
  "perf.span": upkeep("Measured speed"),
  "photos.describe": (line, names) =>
    typeof line.described === "number" &&
    line.described > 0 &&
    !names.hidden.includes("photos")
      ? `Described ${countWordsOf(line.described, "photo")}`
      : quietly("Looked for photos to describe"),
  "live-voice.context-read-error": upkeep("Could not read live voice context"),
  "live-voice.detached": upkeep(
    "Lost the connection of a live voice conversation"
  ),
  "live-voice.ended": upkeep("Ended a live voice conversation"),
  "live-voice.interrupted": upkeep("Heard someone speak over the live voice"),
  "live-voice.resumed": upkeep("Took a live voice conversation up again"),
  "live-voice.exchange-not-kept": upkeep(
    "Could not keep what a voice answered"
  ),
  "live-voice.hidden-unreadable": upkeep(
    "Could not look up a name for a voice"
  ),
  "live-voice.news-error": upkeep("Could not tell a voice what is new"),
  "live-voice.people-unread": upkeep("Could not look up a name for a voice"),
  "live-voice.plugins-converted": upkeep(
    "Moved your live voices from plugins into Life"
  ),
  "live-voice.provider-lost": upkeep("A live voice lost its provider"),
  "live-voice.session-error": upkeep("A live voice stopped on an error"),
  "live-voice.spent": upkeep("Counted what a live voice conversation used"),
  "live-voice.start-failed": upkeep("Could not start live voice"),
  "live-voice.timing": upkeep("Timed a live voice conversation"),
  "plugins.event-error": upkeep("A plugin event failed"),
  "plugins.host-reply-error": upkeep("A plugin reply failed"),
  "plugins.skip": upkeep("Skipped a plugin"),
  "plugins.stdin-write-error": upkeep("Could not write to a plugin"),
  "quota.read": upkeep("Checked how much AI is left"),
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
  "requestForOwner.scheduled": () => "Scheduled a message",
  "requestForOwner.unscheduled": () => "You cancelled a scheduled message",
  "requestForOwner.withdrawn": (line, names) =>
    ofCard(line, names, (card) =>
      card ? `Withdrew a question: ${card.question}` : "Withdrew a question"
    ),
  "resource.sample": upkeep("Measured this computer’s load"),
  "run.end": (line) =>
    DONE[textOf(line.step)] ?? quietly(`Job done: ${jobOf(line.step)}`),
  "run.entered": (line) =>
    quietly(`Next step: ${jobOf(line.entered ?? line.step)}`),
  "run.error": (line) =>
    line.step === "crash"
      ? "Part of Life stopped and started again"
      : `Couldn’t ${triedOf(textOf(line.step))}`,
  "run.start": (line) => quietly(`Job started: ${jobOf(line.step)}`),
  "settings.agent_selection_converted": upkeep("Updated the agent settings"),
  "source.read": readOf,
  "spoken.direct": upkeep("Took a “Hey Life” request"),
  "spoken.dropped": upkeep("Ignored a “Hey Life”"),
  "spoken.wake": () => "Heard “Hey Life”",
  "sync.pull": upkeep("Synced your to-do list"),
  "thread.accepted": upkeep("Updated Ask Life"),
  "trigger.missed": upkeep("Noticed a change late"),
  "unlock.try": upkeep("Tried to unlock from your iPhone"),
  "voice.write": upkeep("Updated the voice service"),
  "watch.exact_alerts": upkeep("Found a match for an alert"),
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

const UPKEEP = quietly("Background work");

const saidOf = (line: Line, names: ActivityNames): Said | undefined => {
  const word: Word | undefined =
    line.kind === "act"
      ? () => ACTS[textOf(line.act)]
      : (WORD_OF_KIND as Record<string, Word | undefined>)[line.kind];
  const said = word?.(line, names);
  return typeof said === "string" ? { words: said } : said;
};

/** `line` in words. None when it is upkeep; with `isFull`, upkeep has its words too. */
export function wordsOfLine(line: Line, names: ActivityNames, isFull = false) {
  const said = saidOf(line, names) ?? UPKEEP;
  if (said.isUpkeep === true && !isFull) {
    return undefined;
  }
  const isFailure = isFailedLine(line) && said.isDone !== true;
  const didNot = isFailure && said.isUpkeep === true ? "Didn’t work: " : "";
  return {
    detail: isFailure ? causeOf(line.error ?? line.why, names.computer) : null,
    isAlone: said.isAlone ?? false,
    isFailure,
    opens: said.opens ?? [],
    ...(said.read !== undefined && { read: said.read }),
    words: onThisComputer(
      withoutDetails(`${didNot}${said.words}`),
      names.computer
    ),
  };
}
