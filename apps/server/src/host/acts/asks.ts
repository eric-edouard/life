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
import { entryId } from "./change-todo-item";

// His asks of the agent service (the built-in agent `agent_service`, `AGENT_SERVICE_ID`): each "hey Life" (`hear.ts`, a spoken ask) and his word
// about a registered agent (`change_registered_agent`) is an `ask` line in memory/ledger.jsonl, which
// the agent service reads itself (`agent-service/moves/agent-changes.ts`, `agent-service/main-session/spoken-and-told-ask-intake.ts`). The rest
// of Life keeps no state of an ask past that line (his word, 2 Nov 2026); the agents' updates and replies before it stay
// as history (`TASK_LINES`).

export const askIdOf = (ref: string): string => entryId(ref, "ask", "");

/**
 * The ask his "That was me" released from a voice refusal: on the refusal's own turn ref (deletions are matched by it),
 * under an id of its own, so the refusal stays as history.
 */
export const confirmedAskIdOf = (ref: string): string =>
  askIdOf(`confirmed:${ref}`);

/** The asks on `refs`, syncing the ledger once. One he confirmed as his stands for its refusal. */
export const readAsksForRefs = (refs: readonly string[]) => {
  const asks = readLedgerAsksByIds(
    refs.flatMap((ref) => [askIdOf(ref), confirmedAskIdOf(ref)])
  );
  const ids = new Set(asks.map((a) => a.id));
  return asks.filter((a) => {
    const released = confirmedAskIdOf(a.instruction?.ref ?? "");
    return a.id === released || !ids.has(released);
  });
};

/** A spoken wake uses its turn ref. A press uses press:<id>. */
export const readAskForRef = (ref: string): LedgerEntry | undefined =>
  readAsksForRefs([ref])[0];

/**
 * Records one ask: his words, where they are (`ref`: the wake turn, the session) and `after` (`agent`, `confidence`;
 * for speech `conversation` and `turns`). The same ref asks once; a release of a refusal has an id of its own (`id`).
 */
export function ask(
  instruction: Instruction,
  after: LedgerEntry["after"] & { agent: string },
  via: "connector" | "session" | "watch",
  why: string,
  now = clock().getTime(),
  timing?: LedgerEntry["timing"],
  id = askIdOf(instruction.ref)
) {
  const line = {
    after,
    at: iso(now),
    // The title part of the recipe stays, empty, so every stored id is the one this makes.
    id,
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
            entry: a.after.entry,
            id: a.id,
            quote: a.instruction.quote,
            spoke: a.instruction.at,
            startedBy: a.after.startedBy,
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
        !(Boolean(t.ask.after.parent) || isComplaint(t.ask)) &&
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
