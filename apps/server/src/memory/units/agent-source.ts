import { sliceWellFormedOf } from "../../core/clip-words";
import { AGENT_WORD } from "../../core/life-names";
import { askedAgent } from "../../records/ledger-entry";
import type { SourceEvent } from "../../records/source";
import type {
  Descriptor,
  Holding,
  Newest,
} from "../../sources/shared/contract";
import { lastUpdate, readIndexedTasks } from "../store/agent-tasks";
import { localTime } from "../time/zone-store";

// The agent's tasks closed done (apps/server/src/host/agent.ts), each one event: its outcome with the words he asked in. The agent's own report,
// not checked by Life and not his words: extraction reads it only to close a prior to-do it shows done, never as a fact
// about anyone (`agent-not-closing`, his answer, prompts audit 2026-12-06).

/** How much of his ask a task's event shows (a spoken ask's quote can hold a whole conversation). */
const ASK_MAX = 1500;

/** The tasks the agent closed done itself (its own last update, not his tick in Reminders), from the actions ledger. */
const done = () =>
  readIndexedTasks().flatMap(({ ask, lines }) => {
    const last = lastUpdate({ ask, lines });
    return last?.after.state === "done" && last.via === "connector"
      ? [{ ask, last }]
      : [];
  });

/** What his agents hold: how many tasks closed done, and the first, from the ledger's read-once cache. */
export const readAgentHolding = (): Holding => {
  const tasks = done();
  return {
    count: tasks.length,
    earliest: tasks.map(({ last }) => last.at).sort()[0] ?? null,
    noun: "tasks",
  };
};

/** The status snapshot's card: when the agent last closed a task done. */
export const newestAgent = (): Newest => ({
  at:
    done()
      .map(({ last }) => last.at)
      .sort()
      .at(-1) ?? null,
});

/** The tasks the agent closed done since `since`, each event with the agent whose report it is. */
export function readAgentReports(since: Date, before?: Date) {
  return done().flatMap(({ ask, last }) => {
    if (
      Date.parse(last.at) < since.getTime() ||
      (before && Date.parse(last.at) >= before.getTime())
    ) {
      return [];
    }
    const quote = ask.instruction.quote.replaceAll("\n", " ");
    const title = typeof ask.after.title === "string" ? ask.after.title : quote;
    const outcome =
      typeof last.after.outcome === "string" ? last.after.outcome : "";
    const event: SourceEvent = {
      at: last.at,
      chat: ask.id,
      chatName: `${askedAgent(ask)}: ${title.slice(0, 80)}`,
      fromMe: false,
      id: `${AGENT_WORD}:${ask.id}`,
      sender: AGENT_WORD,
      source: AGENT_WORD,
      text: [
        `${askedAgent(ask)} reports it did this task (its own report, not checked by Life; not his words).`,
        `He had asked, ${localTime(ask.instruction.at)}: "${quote.length > ASK_MAX ? `${sliceWellFormedOf(quote, ASK_MAX)}…` : quote}"`,
        `Outcome: ${outcome}`,
      ].join("\n"),
    };
    return [{ agent: askedAgent(ask), event }];
  });
}

/** The tasks the agent closed done since `since`. */
export const readAgent = (since: Date, before?: Date): SourceEvent[] =>
  readAgentReports(since, before).map((r) => r.event);

// The agent's done tasks (decision 14, 21 Oct): Life's own ledger, never silent by its own fault.
export const agentSource: Descriptor = {
  defaultOn: true,
  holding: readAgentHolding,
  kind: "agent",
  label: "Agents",
  onMap: false,
  settingsLabel: "Agent reports",
  activity: { name: "your coding sessions", saved: "coding session" },
  name: AGENT_WORD,
  newest: newestAgent,
  read: readAgent,
  silentAfter: Number.POSITIVE_INFINITY,
};
