import { clock } from "../../core/clock";
import { readAppended } from "../../core/files";
import type {
  DirectionPin,
  IconPin,
  ImportantPin,
  ProjectPin,
} from "../../records/matter";
import { Correction } from "../../records/observation";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { readHomeArrival } from "../home-arrival";
import {
  CORRECTIONS,
  episodesWhere,
  observationStatusOf,
  readBy,
  readLedger,
} from "../memory-files";
import {
  inheritEndings,
  READ_AGAIN,
  succeedsOf,
  successorsOf,
} from "../re-read-succession";
import {
  agentReportsRetiredOf,
  isAgentReportSpeaker,
  outdatedBy,
  reopenedAtOf,
} from "../retirements";
import { isAgentReport, isMailerHandle, UNKNOWN } from "../units";
import { observationsNow, type People } from "../who";
import { liveMatterBook } from "./matter-book";
import { readMatterNow } from "./matter-folds";
import { episodeAt } from "./matter-view";

// Read-only matter book & pin helpers: reads `matter-versions.jsonl` via `liveMatterBook` and folds
// owner pins (`matter-direction`, `matter-important`, `matter-icon`, `matter-project`, `deferred`).

/** His pins as folded from his corrections (`readMatterPins`). */
interface HisPins {
  deferred: Map<string, string>;
  deferredHome: Map<string, string>;
  directions: DirectionPin[];
  icons: IconPin[];
  important: ImportantPin[];
  projects: ProjectPin[];
  reopened: Correction[];
}

function addDeferred(
  pins: HisPins,
  c: Extract<Correction, { kind: "deferred" }>
) {
  const key = c.ref.replace(MOVE_STEP, "$1");
  pins.deferred.set(key, c.until);
  if (c.home) {
    pins.deferredHome.set(key, c.at);
  } else {
    pins.deferredHome.delete(key);
  }
}

const pinOf = (c: { at: string; matter?: string; steps: string[] }) => ({
  at: c.at,
  steps: c.steps,
  ...(c.matter ? { matter: c.matter } : {}),
});

/** What is pinned to matters' steps (`pinnedOf` finds each one's matter): directions, important marks, icons, projects, deferred. */
export function readMatterPins(
  successors: ReadonlyMap<string, readonly string[]> = new Map()
) {
  const pinned = <P extends { steps: readonly string[] }>(list: readonly P[]) =>
    list.map((p) => ({
      ...p,
      steps: p.steps.flatMap((r) => [r, ...(successors.get(r) ?? [])]),
    }));
  const his = readAppended(
    CORRECTIONS,
    Correction,
    (last?: HisPins) => ({
      deferred: new Map(last?.deferred),
      deferredHome: new Map(last?.deferredHome),
      directions: [...(last?.directions ?? [])],
      icons: [...(last?.icons ?? [])],
      important: [...(last?.important ?? [])],
      projects: [...(last?.projects ?? [])],
      reopened: [...(last?.reopened ?? [])],
    }),
    (pins, c) => {
      if (c.kind === "matter-direction") {
        pins.directions.push({
          ...pinOf(c),
          by: "owner",
          ...(c.goal ? { goal: c.goal } : {}),
          ...(c.nextStep ? { nextStep: c.nextStep } : {}),
        });
      } else if (c.kind === "matter-important") {
        pins.important.push({ ...pinOf(c), important: c.important });
      } else if (c.kind === "matter-icon") {
        pins.icons.push({ ...pinOf(c), icon: c.icon });
      } else if (c.kind === "matter-project") {
        pins.projects.push({ ...pinOf(c), project: c.project });
      } else if (c.kind === "deferred") {
        addDeferred(pins, c);
      } else if (c.kind === "matter-reopened") {
        pins.reopened.push(c);
      }
    }
  );
  // Read outside the cached fold above, which sees only the corrections file: a fold since moves his Later along.
  const matterNow = readMatterNow();
  const now = <V>(
    m: ReadonlyMap<string, V>,
    isNewer: (a: V, b: V) => boolean
  ) => {
    const out = new Map<string, V>();
    for (const [k, v] of m) {
      const key = laterKeyOf(k, matterNow);
      const had = out.get(key);
      if (had === undefined || isNewer(v, had)) {
        out.set(key, v);
      }
    }
    return out;
  };
  return {
    ...his,
    deferred: now(his.deferred, (a, b) => a > b),
    deferredHome: now(his.deferredHome, (a, b) => a > b),
    directions: pinned(his.directions),
    icons: pinned(his.icons),
    important: pinned(his.important),
    projects: pinned(his.projects),
  };
}

const MOVE = "move:";
const MOVE_STEP = /^(move:[^/]*)\/.*$/;
/** The key his Later holds on: a your move check's matter (`move:<matter>`, the matter it was folded into since), else the check. */
const laterKeyOf = (ref: string, matterNow = readMatterNow()) => {
  const key = ref.replace(MOVE_STEP, "$1");
  return key.startsWith(MOVE)
    ? `${MOVE}${matterNow(key.slice(MOVE.length))}`
    : key;
};

/** Until when his Later holds check `ref` at `now` (its latest `deferred`), or undefined once it passed. */
export const laterUntilOf = (ref: string, now = clock()) =>
  readLaterUntil(now)(ref);

/**
 * His Later as it stands at `now`, read once: until when it holds a check (`laterUntilOf`), for a reader that asks of
 * many checks (his thread asks hundreds).
 */
export function readLaterUntil(now = clock()) {
  const pins = readMatterPins();
  const matterNow = readMatterNow();
  const arrived = readHomeArrival() ?? "";
  return (ref: string) => {
    const key = laterKeyOf(ref, matterNow);
    const until = pins.deferred.get(key);
    if (!until || Date.parse(until) <= now.getTime()) {
      return;
    }
    const home = pins.deferredHome.get(key);
    return home && arrived > home ? undefined : until;
  };
}

/** The records every matter's steps are read from, as they stand today: episodes, observations, ledger, pins. */
export async function readMatterRecords(people: People) {
  const [episodes, now] = await Promise.all([
    episodesWhere(() => true),
    observationsNow(people),
  ]);
  const { statusInputs } = now;
  const observations = succeedsOf(
    now.observations,
    now.all.filter((o) =>
      READ_AGAIN.includes(observationStatusOf(o, statusInputs).state)
    )
  );
  const ledger = readLedger();
  const atOf = new Map<string, string>([
    ...episodes.map((e): [string, string] => [e.id, episodeAt(e)]),
    ...observations.map((o): [string, string] => [o.id, o.at]),
  ]);
  const reopenedAt = reopenedAtOf(people.corrections);
  const succeeded = new Set(observations.flatMap((o) => o.succeeds ?? []));
  const retired = new Map(
    [
      // First, so a recorded retirement of the same fact (later in the list) wins.
      ...agentReportsRetiredOf(
        observations,
        isAgentReportSpeaker(isAgentReport)
      ),
      ...outdatedBy(people.corrections).filter((r) =>
        succeeded.has(r.observation)
      ),
      ...statusInputs.retired.values(),
    ].map((r) => [
      r.observation,
      r.by === r.observation
        ? { at: r.at, why: r.why, ...(r.dropped ? { dropped: r.dropped } : {}) }
        : { at: atOf.get(r.by) ?? r.at, replacedBy: r.by, why: r.why },
    ])
  );
  inheritEndings(retired, observations, reopenedAt);
  return {
    ...readMatterPins(successorsOf(observations)),
    episodeOf: readBy(episodes),
    episodes,
    isMailer: (ref: string) =>
      ref.startsWith(UNKNOWN) && isMailerHandle(ref.slice(UNKNOWN.length)),
    ledger,
    observations,
    refOf: people.refOf,
    retired,
    todoItems: [...todoItemsOf(ledger).values()],
  };
}

/** Every matter on `today`, with the records it was read from. */
export async function readMatterBookAndRecords(people: People, today: string) {
  const records = await readMatterRecords(people);
  return {
    book: liveMatterBook(records, today),
    records,
  };
}

/** The book again on `today` from records already read. */
export const matterBookAgain = (
  records: Awaited<ReturnType<typeof readMatterRecords>>,
  today: string
) => {
  const r = {
    ...records,
    ...readMatterPins(successorsOf(records.observations)),
  };
  return liveMatterBook(r, today);
};

/** Every matter on `today`, as the stored lines and the records say now. */
export const readMatterBook = async (people: People, today: string) =>
  (await readMatterBookAndRecords(people, today)).book;
