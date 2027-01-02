import { handlesOf } from "../../memory/identity/read-truth";
import type { AgentHold } from "../../memory/matters/held-matters";
import {
  isOpenAndNotDormant,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import type { Organization } from "../../records/organizations";
import type { Person } from "../../records/people-file";
import { ME } from "../../records/people-file";
import { isActiveAgentStatus } from "../../wire/agent-status";

// The agent service health check, a report in code, no model, no action: where agents and matters
// drift apart (the oddities), obligations missing a real next step (`obligationsMissingNextStepOf`),
// the row of how many running matters need him (`matterRowsNowOf`), and the people rows (`peopleRowsOf`):
// what the folds leave for him to tidy. Each rule is pure; `readAgentSection` reads and the nightly shows every row,
// never capped.

interface Row {
  name: string;
  relation: string;
}

/** An agent as the oddities read it: its id and status as `read_registered_agents` gives them, and its matter. */
export interface HealthAgent {
  id: string;
  /** Its matter as the agent list resolved it (`readRegisteredAgents`). */
  matter?: { id: string } | null;
  status: string;
}

type Find = (
  refs: readonly string[],
  prefer?: string
) => MatterView | undefined;

/** Whether the agent service counts the agent as at work (`running` or `waiting`: `active` in its store). */
const isActive = (a: Pick<HealthAgent, "status">) =>
  isActiveAgentStatus(a.status);

const oddity = (agent: string, relation: string): Row => ({
  name: `Agent service health · ${agent}`,
  relation,
});

/** Each active agent whose matter is not running (done, dormant or ended): it works on nothing. */
export const activeOnIdleMatterOf = (
  agents: readonly HealthAgent[],
  find: Find
) =>
  agents.flatMap((a) => {
    const v =
      isActive(a) && a.matter ? find([a.matter.id], a.matter.id) : undefined;
    return v && !isOpenAndNotDormant(v)
      ? [oddity(a.id, `active, but its matter "${v.name}" is not running`)]
      : [];
  });

/** Each matter held by two agents or more, active or stopped (`holds`, keyed by `matterId`). */
export function heldByTwoOf(
  book: readonly Pick<MatterView, "id" | "name">[],
  holds: readonly AgentHold[]
) {
  const live = holds.filter((h) => h.closedAt === null);
  return book.flatMap((v) => {
    const agents = [
      ...new Set(live.filter((h) => h.matterId === v.id).map((h) => h.agent)),
    ];
    return agents.length > 1
      ? [oddity(v.name, `held by ${agents.join(" and ")}`)]
      : [];
  });
}

/** Each stopped agent whose matter is running: it still holds it. */
export const stoppedOnRunningOf = (
  agents: readonly HealthAgent[],
  find: Find
) =>
  agents.flatMap((a) => {
    const v =
      a.status === "stopped" && a.matter
        ? find([a.matter.id], a.matter.id)
        : undefined;
    return v && isOpenAndNotDormant(v)
      ? [oddity(a.id, `stopped, yet it holds the running matter "${v.name}"`)]
      : [];
  });

/**
 * Open running matters lacking both a valid next step and an active watch (unless explicitly held by the owner).
 * An owner-owed step or worker lease alone does not prove a scheduled check.
 */
export const obligationsMissingNextStepOf = (
  matters: readonly Pick<
    MatterView,
    "id" | "lifecycle" | "name" | "nextStep" | "status"
  >[],
  coveredByWatchOrHold: ReadonlySet<string> = new Set()
): Row[] =>
  matters.flatMap((v) =>
    isOpenAndNotDormant(v) && !v.nextStep && !coveredByWatchOrHold.has(v.id)
      ? [oddity(v.name, "open obligation has no next step or active wait")]
      : []
  );

/** Each open request on a matter that is not running: a card on a closed matter. */
export const requestOnIdleMatterOf = (
  requestsForOwner: readonly {
    id: string;
    matter?: string;
    question: string;
    subject?: string;
  }[],
  find: Find
) =>
  requestsForOwner.flatMap((d) => {
    const v =
      d.subject !== undefined && d.subject !== ""
        ? find([d.subject], d.matter)
        : undefined;
    return v && !isOpenAndNotDormant(v)
      ? [
          oddity(
            d.id,
            `open on "${v.name}", which is not running: ${d.question}`
          ),
        ]
      : [];
  });

/** The number's row, with last night's when the last `run.end` of the nightly held one (`lastNeedsYou`). */
export const needsYouRowOf = (now: number, lastNeedsYou?: number): Row => ({
  name: "Agent service health · needs you",
  relation: `${now} running matters${lastNeedsYou === undefined ? "" : ` (${lastNeedsYou} last night)`}`,
});

/** The health rows, in the report's order: the oddities, obligations missing a real next step, then the number. */
export function healthRowsOf(i: {
  agents: readonly HealthAgent[];
  book: readonly MatterView[];
  coveredByWatchOrHold?: ReadonlySet<string>;
  requestsForOwner: readonly {
    id: string;
    matter?: string;
    question: string;
    subject?: string;
  }[];
  holds: readonly AgentHold[];
  lastNeedsYou?: number;
  matters: readonly MatterView[];
  needsYou: number;
}) {
  const find = matterFinderOf(i.book);
  return [
    ...activeOnIdleMatterOf(i.agents, find),
    ...heldByTwoOf(i.book, i.holds),
    ...stoppedOnRunningOf(i.agents, find),
    ...obligationsMissingNextStepOf(i.matters, i.coveredByWatchOrHold),
    ...requestOnIdleMatterOf(i.requestsForOwner, find),
    needsYouRowOf(i.needsYou, i.lastNeedsYou),
  ];
}

/** The number last night's nightly wrote on its `run.end` line: the newest such line of `events` (oldest first, as `recentEvents` gives them) that holds one; undefined when none does. */
export const lastNeedsYouOf = (
  events: readonly { kind: string; needsYou?: unknown; step: string }[]
) =>
  events
    .filter((e) => e.kind === "run.end" && e.step === "memory.nightly")
    .map((e) => e.needsYou)
    .findLast((n): n is number => typeof n === "number");

/** The same day a year later ("2025-11-20" -> "2026-11-20"). */
const yearAfter = (day: string) =>
  `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`;
const people = (name: string, relation: string): Row => ({
  name: `People · ${name}`,
  relation,
});

/**
 * The people rows: each guess (`isGuess`) not folded, none of whose evidence units is still live; and, of what of his
 * directory was added or changed since the last report (`changed`, `readDirectoryChangesSince`), each person with no
 * handle and each organization with nobody linked; then each current link of an organization to a person with no
 * counted exchange in a year, by his days: one whose year ran out after `sinceDay`, to `today`, or one added or changed
 * since that has run out already (or has none counted). No counts that night (`lastExchangeDay` null): no link row.
 */
export function peopleRowsOf(i: {
  changed: ReadonlySet<string>;
  guesses: readonly { evidence: readonly string[]; id: string; name: string }[];
  lastExchangeDay: ((person: string) => string | undefined) | null;
  live: ReadonlySet<string>;
  sinceDay: string;
  today: string;
  truth: { organizations: Organization[]; people: Person[] };
}) {
  const nameOf = (id: string) =>
    i.truth.people.find((p) => p.id === id)?.name ?? id;
  const isEnded = (org: string, person: string, last: string | undefined) => {
    const ran = last !== undefined && last !== "" ? yearAfter(last) : undefined;
    return ran !== undefined
      ? ran <= i.today &&
          (ran > i.sinceDay || i.changed.has(`${org}|${person}`))
      : i.changed.has(`${org}|${person}`);
  };
  const lastOf = i.lastExchangeDay;
  return [
    ...i.guesses.flatMap((g) =>
      g.evidence.some((u) => i.live.has(u))
        ? []
        : [people(g.name, `a guess (${g.id}) with no evidence left`)]
    ),
    ...i.truth.people.flatMap((p) =>
      p.id !== ME && i.changed.has(p.id) && handlesOf(p).length === 0
        ? [people(p.name, "in his directory with no handle")]
        : []
    ),
    ...i.truth.organizations.flatMap((o) =>
      i.changed.has(o.id) && o.people.length === 0
        ? [people(o.name, "an organization with nobody linked")]
        : []
    ),
    ...(lastOf
      ? i.truth.organizations.flatMap((o) =>
          o.people.flatMap((l) =>
            l.until === undefined && isEnded(o.id, l.id, lastOf(l.id))
              ? [
                  people(
                    nameOf(l.id),
                    `at ${o.name}: no counted exchange in a year, and the link has no end`
                  ),
                ]
              : []
          )
        )
      : []),
  ];
}
