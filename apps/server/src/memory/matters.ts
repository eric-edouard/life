import { clock } from "../core/clock";
import { readAppended } from "../core/files";
import { isPromptVersion } from "../models/prompt-parts";
import {
  type DirectionPin,
  type IconPin,
  type ImportantPin,
  type Matter,
  MatterBatch,
  MatterDirectionBatch,
  type MatterStep,
  type ProjectPin,
} from "../records/matter";
import { Correction } from "../records/observation";
import { todoItemsOf } from "../todo-list/todo-items-from-ledger";
import { liveMatterBook } from "./attention-book";
import { readHomeArrival } from "./home-arrival";
import { matterNowOf } from "./matter-folds";
import { episodeAt, matterBookOf } from "./matter-read";
import {
  CORRECTIONS,
  deletionsNow,
  episodesWhere,
  MATTER_DIRECTIONS,
  MATTERS,
  observationStatusOf,
  readBy,
  readLedger,
} from "./memory-files";
import {
  inheritEndings,
  READ_AGAIN,
  succeedsOf,
  successorsOf,
} from "./re-read-succession";
import { outdatedBy, reopenedAtOf } from "./retirements";
import { isMailerHandle, UNKNOWN } from "./units";
import { observationsNow, type People } from "./who";

// Read-only matter book & pin helpers: reads `attention-matters.jsonl` via `liveMatterBook`
// (falling back to legacy `matters.jsonl` only for unmigrated fixtures / tests) and folds
// owner pins (`matter-direction`, `matter-important`, `matter-icon`, `matter-project`, `deferred`).

export const MATTERS_PROMPT = "memory-matters.v2";

/** Every stored legacy line, in the order written (used by one-time migration and legacy fixtures). */
export const readMatters = () =>
  readAppended(
    MATTERS,
    MatterBatch,
    (last?: MatterBatch[]) => [...(last ?? [])],
    (all, b) => {
      all.push(b);
    }
  );

/** Legacy matters projected from `matters.jsonl` (used by one-time migration and unmigrated fixtures). */
export function mattersNow(all: MatterBatch[], deleted = deletionsNow().refs) {
  const batches = all.filter((b) =>
    isPromptVersion(b.madeBy.prompt, MATTERS_PROMPT)
  );
  const byId = new Map<string, Matter & { steps: MatterStep[] }>();
  const placedIn = new Map<string, string>();
  const offered = new Set<string>();
  for (const b of batches) {
    for (const ref of b.offered) {
      offered.add(ref);
    }
    for (const m of b.matters) {
      const steps = new Map(byId.get(m.id)?.steps.map((x) => [x.ref, x]));
      for (const step of m.steps) {
        const was = placedIn.get(step.ref);
        const from = was && was !== m.id ? byId.get(was) : undefined;
        if (from) {
          from.steps = from.steps.filter((x) => x.ref !== step.ref);
        }
        placedIn.set(step.ref, m.id);
        steps.set(step.ref, step);
      }
      byId.set(m.id, { ...m, steps: [...steps.values()] });
    }
  }
  return {
    matters: [...byId.values()].filter(
      (m) => m.steps.length > 0 && !deleted.has(m.id)
    ),
    offered,
  };
}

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
  const key = laterKeyOf(c.ref);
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
  const drafts = readAppended(
    MATTER_DIRECTIONS,
    MatterDirectionBatch,
    (last?: DirectionPin[]) => [...(last ?? [])],
    (all, b) => {
      for (const d of b.directions) {
        all.push({ at: b.at, by: "life", prompt: b.madeBy.prompt, ...d });
      }
    }
  );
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
  const reopened = reopenedAtOf(his.reopened);
  const standing = pinned(drafts).filter(
    (d) =>
      !(
        d.endingRecords &&
        d.steps.some((ref) => (reopened.get(ref) ?? "") > d.at)
      )
  );
  return {
    ...his,
    directions: [...standing, ...pinned(his.directions)],
    icons: pinned(his.icons),
    important: pinned(his.important),
    projects: pinned(his.projects),
  };
}

const MOVE = "move:";
const MOVE_STEP = /^(move:[^/]*)\/.*$/;
/** The key his Later holds on: a your move check's matter (`move:<matter>`, the matter it was folded into since), else the check. */
const laterKeyOf = (ref: string) => {
  const key = ref.replace(MOVE_STEP, "$1");
  return key.startsWith(MOVE)
    ? `${MOVE}${matterNowOf(key.slice(MOVE.length))}`
    : key;
};

/** Until when his Later holds check `ref` at `now` (its latest `deferred`), or undefined once it passed. */
export function laterUntilOf(ref: string, now = clock()) {
  const pins = readMatterPins();
  const key = laterKeyOf(ref);
  const until = pins.deferred.get(key);
  if (!until || Date.parse(until) <= now.getTime()) {
    return;
  }
  const home = pins.deferredHome.get(key);
  return home && (readHomeArrival() ?? "") > home ? undefined : until;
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
  const current = new Set([
    ...observations.map((o) => o.id),
    ...episodes.map((e) => e.id),
  ]);
  const atOf = new Map<string, string>([
    ...episodes.map((e): [string, string] => [e.id, episodeAt(e)]),
    ...observations.map((o): [string, string] => [o.id, o.at]),
  ]);
  const reopenedAt = reopenedAtOf(people.corrections);
  const succeeded = new Set(observations.flatMap((o) => o.succeeds ?? []));
  const retired = new Map(
    [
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
    current,
    ...readMatterPins(successorsOf(observations)),
    episodeOf: readBy(episodes),
    episodes,
    isMailer: (ref: string) =>
      ref.startsWith(UNKNOWN) && isMailerHandle(ref.slice(UNKNOWN.length)),
    ledger,
    linkEndings: new Map<
      string,
      { at: string; later: string; quote: string }
    >(),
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
    book: liveMatterBook(records, today, () =>
      matterBookOf(mattersNow(readMatters()), records, today)
    ),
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
  return liveMatterBook(r, today, () =>
    matterBookOf(mattersNow(readMatters()), r, today)
  );
};

/** Every matter on `today`, as the stored lines and the records say now. */
export const readMatterBook = async (people: People, today: string) =>
  (await readMatterBookAndRecords(people, today)).book;
