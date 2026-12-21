import { clock, iso } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_WORD } from "../../core/life-names";
import { log } from "../../core/log";
import {
  readLedgerAskById,
  readLedgerAsksByIds,
} from "../../memory/ledger/ledger-store";
import { parseLedgerEntry, readTasks } from "../../memory/ledger/read-ledger";
import { feedPage, fileSource, parseCursor } from "../../memory/reads/changes";
import { LEDGER } from "../../memory/store/memory-paths";
import { PAGE } from "../../memory/store/page-cursor";
import { clip } from "../../memory/units/units";
import type { Instruction } from "../../records/ledger-entry";
import {
  isComplaint,
  isSpokenOrForwardedOwnerAsk,
  LedgerEntry,
} from "../../records/ledger-entry";
import { entryId } from "../acts/change-todo-item";

// His asks of the agent service (the built-in agent `agent_service`, `AGENT_SERVICE_ID`): each "hey Life" (`hear.ts`, a spoken ask) and his word
// about a registered agent (`change_registered_agent`) is an `ask` line in memory/ledger.jsonl, which
// the agent service reads itself (`agent-service/moves/agent-changes.ts`, `agent-service/main-session/spoken-and-told-ask-intake.ts`). The rest
// of Life keeps no state of an ask past that line (his word, 2 Nov 2026); the agents' updates and replies before it stay
// as history (`TASK_LINES`).

const askIdOf = (ref: string): string => entryId(ref, "ask", "");

/**
 * A pause longer than this between two of his turns (one's end to the next's start) closes a spoken ask
 * (`hear-wake-words.ts`); his phone reads it from the thread (`read_life_conversation`'s `askJoinGapMs`) to say
 * whether more speech still joins.
 */
export const GAP_MS = 15_000;

/** The same turn reference is the identity shared by a spoken wake and a press. */
export const readAskForRef = (ref: string): LedgerEntry | undefined =>
  readLedgerAskById(askIdOf(ref));

/** Page-sized equivalent of readAskForRef, syncing the ledger once. */
export const readAsksForRefs = (refs: readonly string[]) =>
  readLedgerAsksByIds(refs.map(askIdOf));

/** The most recent request covering the last words before this press. A
 * wake saves feed turn ends, while a press saves the end of its last word. */
export const readLatestSpokenAsk = (
  refs: readonly string[],
  conversation: string,
  tail: { boundedEndMs: number; end: string },
  hasNewWords: boolean
): LedgerEntry | undefined => {
  const candidates = readAsksForRefs(refs);
  // The ledger returns newest first. A failed press has no speech timing
  // and must not let a repeat fall back to an older, unrelated request.
  const latestPress = candidates.find((line) => line.after.trigger === "press");
  return candidates
    .flatMap((entry) => {
      if (entry.after.conversation !== conversation || !entry.timing?.ended) {
        return [];
      }
      const end = Date.parse(entry.timing.ended);
      // A word can straddle the previous press, even in a turn of its own.
      // With no new words, the last press request in this uninterrupted
      // span still applies. Never include the cut word in a new ask.
      const isCovered =
        entry.after.trigger === "press"
          ? (!hasNewWords && entry === latestPress) || end >= tail.boundedEndMs
          : end >= Date.parse(tail.end);
      return isCovered ? [{ end, entry }] : [];
    })
    .toSorted((a, b) => b.end - a.end)[0]?.entry;
};

/**
 * Records one ask: his words, where they are (`ref`: the wake turn, the session) and `after` (`agent`, `confidence`;
 * for speech `conversation` and `turns`). The same ref asks once.
 */
export function ask(
  instruction: Instruction,
  after: LedgerEntry["after"] & { agent: string },
  via: "connector" | "session" | "watch",
  why: string,
  now = clock().getTime(),
  timing?: LedgerEntry["timing"]
) {
  const line = {
    after,
    at: iso(now),
    // The title part of the recipe stays, empty, so every stored id is the one this makes.
    id: askIdOf(instruction.ref),
    // Clipped so it stays far under what a client may carry; `fetch` has the rest.
    instruction: { ...instruction, quote: clip(instruction.quote, 50_000) },
    kind: "ask",
    result: "ok",
    schemaVersion: 1,
    target: AGENT_WORD,
    via,
    ...(timing ? { timing } : {}),
    why,
  } satisfies LedgerEntry;
  const old = readLedgerAskById(line.id);
  if (!old) {
    appendJsonl(LEDGER, LedgerEntry, [line]);
    if (via === "watch" && isSpokenOrForwardedOwnerAsk(line)) {
      log("spoken.wake", { askId: line.id });
    }
    return line;
  }
  return old;
}

/**
 * A page of `agent`'s asks past `cursor`, in the order recorded (the agent service's changes): the ledger's own cursor, so an
 * ask appended late is never skipped and none comes twice. His complaints and spoken asks are never pulled: the agent service
 * reads them itself.
 */
export function asksFor(agent: string, cursor?: string, limit = PAGE) {
  const page = feedPage(
    [fileSource(LEDGER, "ledger")],
    parseCursor(cursor),
    limit,
    (_, line) => {
      const a = parseLedgerEntry(line);
      return a?.kind === "ask" &&
        a.instruction &&
        a.after.agent === agent &&
        !isComplaint(a) &&
        !isSpokenOrForwardedOwnerAsk(a)
        ? {
            agentChange: a.after.agentChange,
            at: a.at,
            confidence: a.after.confidence,
            id: a.id,
            quote: a.instruction.quote,
            spoke: a.instruction.at,
          }
        : null;
    }
  );
  return { asks: page.items, cursor: page.cursor, remaining: page.remaining };
}

/**
 * Where each ask's time went, in the order recorded (`bun life asks`): when he spoke, his words ended, the voice server's feed
 * had all of them, Life recorded the ask; null where unknown (not speech, or before 20 Oct). An old split's parts are
 * left out (they share their parent's times), and his complaints (`isComplaint`).
 */
export function timings(from = "", to = "9999", tasks = readTasks()) {
  return tasks
    .filter(
      (t) =>
        !(t.ask.after.parent || isComplaint(t.ask)) &&
        t.ask.at >= from &&
        t.ask.at < to
    )
    .map(({ ask: a }) => ({
      id: a.id,
      // In order (an array: the formatter sorts object keys).
      instants: [
        ["spoke", a.instruction.at],
        ["ended", a.timing?.ended ?? null],
        ["arrived", a.timing?.arrived ?? null],
        ["recorded", a.at],
      ] as [string, string | null][],
      quote: a.instruction.quote,
      via: a.via,
    }));
}
