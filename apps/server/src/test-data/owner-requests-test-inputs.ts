import "./only-in-tests";
import { partyOf } from "../memory/identity/party";
import type { AgentHold } from "../memory/matters/held-matters";
import type { RequestInputs } from "../memory/needs-owner/owner-request-context";
import type { NameRow } from "../memory/needs-owner/owner-request-sentences";
import { nameGroupsOf } from "../memory/needs-owner/owner-request-sentences";
import type { GuessedQueueItem } from "../memory/people/voice-guesses";
import { guessTestOf, latestInUseOf } from "../memory/refs/ref-kinds";
import type { Correction } from "../records/correction";

type Input = Partial<Omit<RequestInputs, "people">> & {
  corrections?: Correction[];
  /** The names Life cannot place (`nameGroupsOf`); each spoke in a unit holding his words unless `hisUnitsOf` says. */
  unresolved?: NameRow[];
  hisUnitsOf?: (units: readonly string[]) => ReadonlySet<string>;
  inferred?: string[];
  cards?: { card: string; people: string[] }[];
  /** Person refs folded into another (`refOf`). */
  folds?: Record<string, string>;
};

let n = 0;
export const line = (over: Partial<RequestInputs["lines"][number]> = {}) => {
  n += 1;
  return {
    about: undefined,
    confidence: 0.9,
    date: "2026-10-01",
    id: `obs_${String(n).padStart(12, "0")}`,
    quote: "I'll bring it Friday",
    source: { channel: "whatsapp" as const },
    speaker: "unknown:Camille",
    subjects: [],
    text: "He brings it Friday.",
    unit: "unit_000000000001",
    ...over,
  };
};
/** A name Life could not place, said by its own speaker on 1 Oct in a unit of the test (`hasHisWords` decides the exchange). */
export const nameRow = (
  nameAsWritten: string,
  observation: string,
  over: Partial<NameRow> = {}
): NameRow => ({
  date: "2026-10-01",
  nameAsWritten,
  observation,
  unit: "unit_000000000001",
  via: "speaker",
  ...over,
});

export const about = (ref: string, over = {}) =>
  line({ subjects: [ref], ...over });

function withoutGroups(
  lines: RequestInputs["lines"],
  over: Input
): Omit<RequestInputs, "nameGroups"> {
  const isGuess = guessTestOf(
    over.corrections ?? [],
    latestInUseOf((over.inferred ?? []).map((id) => ({ confidence: 0.7, id })))
  );
  const nameOf = (r: string) =>
    r === "person:dana" ? "Dana" : r.replace("unknown:", "");
  const refOf = (r: string) => over.folds?.[r] ?? r;
  return {
    atOrganizations: [],
    requestsForOwner: [],
    deleted: new Set(),
    dismissed: new Set(),
    dismissedChecks: new Set(),
    heldByAgents: [],
    isForAutomaticAssignment: () => false,
    isParked: () => false,
    kept: new Set(lines.map((l) => l.id)),
    lines,
    // A guess is asked only while an open matter rides on it: the inferred people's open matter, unless `over` says.
    matters:
      (over.inferred?.length ?? 0) > 0
        ? [
            {
              id: "matter_000000000005",
              lifecycle: "open" as const,
              name: "the sink repair",
              owedTo: [],
              projects: [],
              status: "moving",
              steps: [],
              waitingOn: [],
              with: [
                ...(over.inferred ?? []).map((id) => `person:${id}`),
                `person:${DANA_ID}`,
              ],
            },
          ]
        : [],
    nameContexts: new Map(),
    paged: new Set(),
    samePersons: [],
    titles: new Map(),
    today: "2026-11-18",
    voices: [],
    where: new Map(),
    ...over,
    people: {
      ambiguousCards: over.cards ?? [],
      candidatesFor: () => [],
      contacts: [],
      corrections: over.corrections ?? [],
      inferred: (over.inferred ?? []).map((id) => ({
        at: "2026-10-02T10:00:00.000Z",
        confidence: 0.7,
        evidence: [{ quote: `${id} said hello`, unit: "unit_000000000001" }],
        id,
        name: `Kit ${id}`,
        namesAndHandles: ["+33600000001"],
        relation: "the plumber",
      })),
      isGuess,
      nameOf,
      names: new Map([["person:dana", "Dana"]]),
      partyOf: partyOf(
        { isOrganization: () => false, nameOf, refOf, relationOf: () => null },
        [],
        () => ({})
      ),
      refOf,
      resolve: (s: string) => (s === DANA_ID ? "person:dana" : null),
    },
  };
}

export const DANA_ID = "00000000-0000-4000-8000-000000000001";

/** A matter's steps, made up: each on 1 Oct with a quote. */
export const stepsOf = (...refs: string[]) =>
  refs.map((ref) => ({
    at: "2026-10-01T09:00:00.000Z",
    day: "2026-10-01",
    quote: "it",
    ref,
  }));

export function inputs(
  lines: RequestInputs["lines"],
  over: Input = {}
): RequestInputs {
  const base = withoutGroups(lines, over);
  return {
    ...base,
    nameGroups: nameGroupsOf({
      ...base,
      hisUnitsOf: over.hisUnitsOf ?? ((units) => new Set(units)),
      unresolved: over.unresolved ?? [],
    }),
  };
}

/** One registered agent's hold on matter `matterId`: active, asked by him, unless `over` says otherwise (`heldByAgents`' facts). */
export const holdOn = (
  matterId: string,
  over: Partial<AgentHold> = {}
): AgentHold => ({
  agent: "agt_000000000001",
  closedAt: null,
  matterId,
  openedBy: "owner",
  outcome: null,
  status: "active",
  whyNotStarted: null,
  ...over,
});

/** An open yes-or-no request `id`, asked by "planner" until `deadline`, on `subject` when given. */
export const request = (id: string, deadline: string, subject?: string) => ({
  asker: "planner",
  at: "2026-11-18T09:00:00.000Z",
  context: "",
  deadline,
  id,
  kind: "asked" as const,
  links: [],
  onSilence: null,
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  question: `Go ahead with ${id}?`,
  schemaVersion: 3 as const,
  state: "open" as const,
  ...(subject !== undefined && subject !== "" ? { subject } : {}),
  title: "It is due.",
});

/** A voice of lifelog's queue to name, heard in three conversations. */
export const voice = (id: string, over: Partial<GuessedQueueItem> = {}) =>
  ({
    clips: [
      {
        at: "2026-10-01T10:00:00.000Z",
        audio: { end: 4, jobId: "job-1", start: 1 },
        text: "See you Friday",
        until: null,
        words: [
          [0, 400, 3],
          [500, 700, 4],
          [800, 1400, 7],
        ],
      },
    ],
    conversations: 3,
    evidence: [
      {
        at: "2026-10-01T10:00:00.000Z",
        conversationId: "c1",
        text: "See you Friday",
      },
    ],
    id,
    isLikely: false,
    kind: "new_person",
    likely: [DANA_ID, "00000000-0000-4000-8000-000000000002"],
    name: null,
    personId: null,
    voices: [{ conversationId: "c1", jobId: "job-1", speakerLabel: "A" }],
    words: 40,
    ...over,
  }) satisfies GuessedQueueItem;
