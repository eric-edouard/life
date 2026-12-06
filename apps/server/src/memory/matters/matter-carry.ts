import { existsSync } from "node:fs";
import { linesOf } from "../../core/files";
import { newId } from "../../core/hash";
import {
  MatterEvent,
  type MatterNow,
  MatterWatch,
  type RawRef,
} from "../../records/matter-event";
import { loneStepKeyOf, type Matter } from "../../records/matter-version";
import type { EventFilter } from "../../records/registered-agent";
import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { isDerivedRefOf } from "../refs";
import {
  appendCarriedEvents,
  isEventDeleted,
  projectMatterEvents,
  readMatterLog,
  uncarriedOpenMattersOf,
} from "./matter-events";
import { matterNowOfLegacy, rawRefOfLegacy } from "./matter-legacy";

// The legacy store carried into the matter log (#2443, E1): a `matter-versions.jsonl` version as the narrow events that
// bring the log's matter to it (`legacyEventsOf`), written for every version the legacy writers append
// (`appendMatter`) and, once, for every matter the migration moves (`carryLegacyMatters`, `host/migrate.ts`). Only a
// matter the log holds, one he touched, or one passing the admission bar (`isAdmittedOf`) enters it, and only carrying
// a watch, a step he owes or a live lease. Deleted with the legacy writers, once every reader reads the log (#2443).

/** Who wrote a legacy version: his control, a model's reading (the observer, the sweep, the arrival), or code. */
export type CarriedBy = MatterEvent["by"];

/** His pin on a matter's field, as the log's `pin` event holds it. */
export type MatterPin = Extract<MatterEvent, { kind: "pin" }>["pin"];

/** A desk wait (`AgentWait`) as a matter's watch: its message and payment filters (up to five), else none. Pure. */
export function watchOfWait(wait: {
  events: readonly EventFilter[];
  reason: string;
  until?: string | null;
}) {
  const triggers = wait.events
    .filter((f) => !f.channels?.includes("places"))
    .slice(0, 5);
  const parsed = MatterWatch.safeParse({
    ends: false,
    expects: wait.reason,
    triggers,
    ...(wait.until ? { until: wait.until } : {}),
  });
  return triggers.length > 0 && parsed.success ? parsed.data : undefined;
}

/**
 * Whether legacy matter `m` passes the admission bar (#2443, Tier 2): Life owes a result on an obligation inferred from
 * raw evidence (a source that is someone's own record, never only Life's reading), strong, with an identifiable ending
 * (something it waits on, or a next step). A lone step's matter (`loneStepKeyOf`, seeded before #2443) never does: it
 * stays his step. Pure.
 */
export const isAdmittedOf = (m: Matter) =>
  !m.matterKey.startsWith(loneStepKeyOf("")) &&
  m.evidence === "strong" &&
  m.sources.some((s) => !isDerivedRefOf(s.sourceRef)) &&
  Boolean(m.wait || m.nextStep);

const rawOf = (refs: readonly RawRef[]) =>
  refs.filter((r) => !isDerivedRefOf(r.ref)).slice(0, 6);

/** What a carry is given beside the version: who wrote it, his pins, a desk wait standing for its watch. */
interface Carry {
  by: CarriedBy;
  pins?: readonly MatterPin[];
  watch?: MatterWatch;
}

const isSamePin = (m: MatterNow, p: MatterPin) =>
  Bun.deepEquals(m[p.field] ?? null, p.value ?? null);

/** `m`'s refs with their instants, channels and quotes: from its sources, else when it was written. */
const refsAtOf = (m: Matter, refs: readonly string[]) =>
  refs.map((ref) => rawRefOfLegacy(m, ref));

/** `m` as `MatterNow`, raised by its earliest raw source when its own primary is Life's reading (an opening rests on a raw ref). */
const withRawPrimaryOf = (m: Matter): MatterNow => {
  const legacy = matterNowOfLegacy(m);
  const [earliest] = rawOf(
    refsAtOf(
      m,
      m.sources
        .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .map((s) => s.sourceRef)
    )
  );
  return isDerivedRefOf(legacy.primary.ref) && earliest
    ? { ...legacy, primary: earliest }
    : legacy;
};

/** Adds one event of the matter being carried, by `by`, unless it doesn't parse; returns it. */
type Add = (
  by: CarriedBy,
  e: Record<string, unknown>
) => MatterEvent | undefined;

/** An `Add` for version `m`'s events, at its instant, into `out`. */
const adderOf =
  (m: Matter, out: MatterEvent[]): Add =>
  (by, e) => {
    const parsed = MatterEvent.safeParse({
      at: m.at,
      by,
      id: newId("mev"),
      matterId: m.id,
      ...e,
    });
    if (!parsed.success) {
      return;
    }
    out.push(parsed.data);
    return parsed.data;
  };

/** Each step he owes the log lacks (by its ref), resting on the raising line too, and each ending it lacks. */
function addSteps(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  add: Add,
  by: CarriedBy
) {
  const life = by === "owner" ? "code" : by;
  const raising = rawOf([legacy.primary]);
  for (const s of legacy.steps) {
    const had = logged?.steps.find((x) => x.refs[0]?.ref === s.id);
    const refs = [...s.refs, ...raising.filter((r) => r.ref !== s.id)].slice(
      0,
      6
    );
    const step =
      had ??
      add(life, {
        kind: "step",
        owes: "owner",
        refs,
        text: s.id.slice(0, 200),
        ...(s.due && { due: s.due }),
        ...(s.kind && { stepKind: s.kind }),
      });
    if (step && s.ending && !had?.ending) {
      add(by, { ending: s.ending, kind: "step_ended", refs, step: step.id });
    }
  }
}

/** What a `revised` event holds of a matter, as `MatterNow` reads it. */
const READING_KEYS = [
  "areas",
  "deadline",
  "delivery",
  "evidence",
  "impact",
  "nextStep",
  "sources",
  "title",
  "unknowns",
] as const;

/** `m`'s reading, absent fields as null, its raw sources first (six at most: a `revised` holds six). Pure. */
const readingOf = (m: MatterNow | undefined) => ({
  ...(Object.fromEntries(READING_KEYS.map((k) => [k, m?.[k] ?? null])) as {
    [K in (typeof READING_KEYS)[number]]: MatterNow[K] | null;
  }),
  sources: m?.sources
    ? [
        ...m.sources.filter((r) => !isDerivedRefOf(r.ref)),
        ...m.sources.filter((r) => isDerivedRefOf(r.ref)),
      ].slice(0, 6)
    : null,
});

/** Life's reading of it (`revised`), when the log's differs: its sources as its refs. */
function addReading(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  add: Add,
  by: CarriedBy
) {
  const next = readingOf(legacy);
  if (Bun.deepEquals(next, readingOf(logged))) {
    return;
  }
  const { sources, ...read } = next;
  add(by === "owner" ? "code" : by, {
    kind: "revised",
    refs: sources,
    ...Object.fromEntries(Object.entries(read).filter(([, v]) => v !== null)),
    deadline: read.deadline,
  });
}

/** Its watch, when the log has none or the legacy one is newer: a desk wait (`watch`) first, never on a closed matter. */
function addWatch(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  o: Carry,
  add: Add
) {
  const { since, ...stored } = legacy.watch ?? { since: undefined };
  const watch = o.watch ?? (since === undefined ? undefined : stored);
  const isNewer =
    !logged?.watch ||
    (!o.watch &&
      since !== undefined &&
      Date.parse(since) > Date.parse(logged.watch.since));
  if (watch && isNewer && legacy.lifecycle !== "closed") {
    add(o.by === "owner" ? "code" : o.by, { kind: "watch", watch });
  }
}

/** His pins and controls the log lacks: his own events (a hand-back only when he wrote the version). */
function addHis(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  o: Carry,
  add: Add
) {
  for (const pin of o.pins ?? []) {
    // On a matter new to the log, every pin of his: it holds its field against Life's later events.
    if (!(logged && isSamePin(logged, pin))) {
      add("owner", { kind: "pin", pin });
    }
  }
  const control = logged?.control ?? "life";
  if (legacy.control === "owner" && control === "life") {
    add("owner", { action: "take", kind: "control" });
  }
  if (legacy.control === "life" && control === "owner" && o.by === "owner") {
    add("owner", { action: "hand_back", kind: "control" });
  }
  if (legacy.snoozedUntil && legacy.snoozedUntil !== logged?.snoozedUntil) {
    add("owner", {
      action: "snooze",
      kind: "control",
      until: legacy.snoozedUntil,
    });
  }
  if (legacy.deferredAt && legacy.deferredAt !== logged?.deferredAt) {
    add("owner", { action: "defer", at: legacy.deferredAt, kind: "control" });
  }
}

/** Its lifecycle where the log's differs: merged, closed (on its raw closing refs), closing, or reopened. */
function addLifecycle(
  m: Matter,
  legacy: MatterNow,
  logged: MatterNow | undefined,
  add: Add,
  by: CarriedBy
) {
  const life = by === "owner" ? "code" : by;
  const lifecycle = logged?.lifecycle ?? "open";
  if (legacy.mergedInto && !logged?.mergedInto) {
    add(life, { into: legacy.mergedInto, kind: "merged_into" });
  } else if (legacy.closed && lifecycle !== "closed") {
    add(by, {
      ending: legacy.closed.ending,
      kind: "closed",
      refs: rawOf(legacy.closed.refs),
    });
  } else if (legacy.lifecycle === "closing" && lifecycle === "open") {
    add(life, {
      kind: "closing",
      refs: rawOf(refsAtOf(m, m.closingRefs ?? [])),
    });
  } else if (legacy.lifecycle === "open" && lifecycle !== "open") {
    const newest = m.sources.toSorted(
      (a, b) => Date.parse(b.at) - Date.parse(a.at)
    );
    add(by, {
      kind: "reopened",
      refs: rawOf(
        refsAtOf(
          m,
          newest.map((s) => s.sourceRef)
        )
      ),
    });
  }
}

/**
 * The events that bring the log's matter (`logged`, none yet) to legacy version `m` as it reads (`matterNowOfLegacy`):
 * its opening (with the `legacy` version it came from), Life's reading (`revised`), each step he owes, its watch, his pins and controls, and its
 * lifecycle. His pins and controls are his events; the rest are Life's (`by`, code's when he wrote the version). Each
 * is checked by the log's fold when written (`appendCarriedEvents`). Its ids minted here.
 */
export function legacyEventsOf(
  m: Matter,
  logged: MatterNow | undefined,
  o: Carry
): MatterEvent[] {
  const legacy = withRawPrimaryOf(m);
  const out: MatterEvent[] = [];
  const add = adderOf(m, out);
  if (!logged) {
    add(o.by === "owner" ? "code" : o.by, {
      deadline: legacy.deadline,
      delivery: legacy.delivery,
      evidence: legacy.evidence,
      goal: legacy.goal,
      impact: legacy.impact,
      kind: "opened",
      origin: "inferred",
      people: legacy.people,
      primary: legacy.primary,
      projects: legacy.projects,
      title: legacy.title,
    });
    add("code", { file: "matter-versions.jsonl", kind: "legacy", rev: m.rev });
  }
  addReading(legacy, logged, add, o.by);
  addSteps(legacy, logged, add, o.by);
  addWatch(legacy, logged, o, add);
  addHis(legacy, logged, o, add);
  addLifecycle(m, legacy, logged, add, o.by);
  return out;
}

/** What carrying one version did: wrote events, nothing new, or left it to read-only history, and why. */
export type CarryOutcome =
  | "written"
  | "unchanged"
  | "not_admitted"
  | "lone"
  | "refused"
  | "close_refused"
  | "uncarried";

/**
 * Legacy version `m`, just written by `by` (or moved by the migration), carried into the log at `file`
 * (`legacyEventsOf`). A matter the log doesn't hold enters it only on his control, his touch (`isTouched`) or the
 * admission bar (`isAdmittedOf`), and only whole: its opening accepted (raw), a close the log accepts as such, and
 * open only carrying a watch, a step he owes or a live lease (`hasLease`). Else it stays read-only history.
 */
export function carryLegacyMatter(
  m: Matter,
  o: Carry & {
    d?: Deletions;
    file?: string;
    hasLease?: (id: string) => boolean;
    isTouched?: boolean;
  }
): { events: MatterEvent[]; outcome: CarryOutcome } {
  const file = o.file ?? MATTER_LOG;
  const existing = loggedEventsOf(m.id, file, o.d ?? deletionsNow());
  const nowOf = (events: readonly MatterEvent[]) =>
    projectMatterEvents(events, () => undefined).matters[0];
  const logged = nowOf(existing);
  const isHis = o.by === "owner" || o.isTouched === true;
  if (!(logged || isHis || isAdmittedOf(m))) {
    return {
      events: [],
      outcome: m.matterKey.startsWith(loneStepKeyOf(""))
        ? "lone"
        : "not_admitted",
    };
  }
  const carried = legacyEventsOf(m, logged, o);
  if (!logged) {
    const after = nowOf([...existing, ...carried]);
    const legacy = matterNowOfLegacy(m);
    if (!after) {
      return { events: [], outcome: "refused" };
    }
    if (legacy.lifecycle === "closed" && after.lifecycle !== "closed") {
      return { events: [], outcome: "close_refused" };
    }
    if (uncarriedOpenMattersOf([after], o.hasLease ?? (() => false))[0]) {
      return { events: [], outcome: "uncarried" };
    }
  }
  const written = appendCarriedEvents(existing, carried, file);
  return { events: written, outcome: written.length ? "written" : "unchanged" };
}

/** Matter `id`'s events in `file`, less what `d` deletes. */
const loggedEventsOf = (id: string, file: string, d: Deletions) =>
  readMatterLog(file).filter((e) => e.matterId === id && !isEventDeleted(e, d));

/**
 * Legacy version `m`'s reading carried onto the log's matter when the log holds it with none yet (taken before E2b-1,
 * `enrichMatterLog`): one `revised` (`addReading`), nothing else. The events written.
 */
export function carryLegacyReading(
  m: Matter,
  o: { d?: Deletions; file?: string } = {}
) {
  const file = o.file ?? MATTER_LOG;
  const existing = loggedEventsOf(m.id, file, o.d ?? deletionsNow());
  const [logged] = projectMatterEvents(existing, () => undefined).matters;
  if (!logged || logged.sources) {
    return [];
  }
  const out: MatterEvent[] = [];
  addReading(withRawPrimaryOf(m), logged, adderOf(m, out), "model");
  return appendCarriedEvents(existing, out, file);
}

/** Every line of `file` that parses as JSON, in order; none when it is missing. */
const jsonLinesOf = (file: string) =>
  existsSync(file)
    ? linesOf(file).flatMap((l) => {
        try {
          return [JSON.parse(l) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
    : [];

const PIN_OF: Record<string, (c: Record<string, unknown>) => unknown> = {
  "matter-direction": (c) => c.goal && { field: "goal", value: c.goal },
  "matter-icon": (c) => ({ field: "icon", value: c.icon }),
  "matter-important": (c) => ({ field: "important", value: c.important }),
  "matter-project": (c) => ({ field: "projects", value: [c.project] }),
};

/** His correction `c` (a parsed `matter-direction` with a goal, `matter-icon`, `matter-important`, `matter-project`) as his pin, else none. Pure. */
export const pinOfCorrection = (c: Record<string, unknown>) =>
  (PIN_OF[String(c.kind)]?.(c) || undefined) as MatterPin | undefined;

/** Whether correction or decision `c` names matter `m`: by its id, or (lines before 21 Nov 2026) one of its steps. */
const isOf = (c: Record<string, unknown>, m: Matter) =>
  c.matter === m.id ||
  (c.matter === undefined &&
    Array.isArray(c.steps) &&
    c.steps.some((r) => m.steps.some((s) => s.ref === r)));

/** What the migration reads beside the legacy store: his corrections and decisions, and the desk's open work. */
export interface CarryInputs {
  corrections: string;
  /** What he deleted, read from `corrections`. */
  d: Deletions;
  decisions: string;
  /** The desk's open work by matter id: its assignments, their waits as watches, its live leases. */
  desk: {
    leases: ReadonlySet<string>;
    open: ReadonlySet<string>;
    waits: ReadonlyMap<string, MatterWatch>;
  };
  file: string;
  matters: readonly Matter[];
}

/**
 * Every live legacy matter carried into the log at `file` once (`carryLegacyMatter`): touched when his corrections or
 * decisions name it, he holds, snoozed, deferred or marked it, or the desk works on it; his latest pin per field
 * (`matter-direction`'s goal, `matter-important`, `matter-icon`, `matter-project`); an open assignment's wait as its
 * watch. Idempotent: what the log already reads is never written again. The outcome per matter id.
 */
export function carryLegacyMatters(o: CarryInputs) {
  const corrections = jsonLinesOf(o.corrections);
  const decisions = jsonLinesOf(o.decisions);
  const { d } = o;
  return new Map(
    o.matters.map((m) => {
      const pins = new Map<string, MatterPin>();
      for (const c of corrections.filter((x) => isOf(x, m))) {
        const pin = MatterEvent.safeParse({
          at: m.at,
          by: "owner",
          id: newId("mev"),
          kind: "pin",
          matterId: m.id,
          pin: pinOfCorrection(c),
        });
        if (pin.success && pin.data.kind === "pin") {
          pins.set(pin.data.pin.field, pin.data.pin);
        }
      }
      const isTouched =
        o.desk.open.has(m.id) ||
        Boolean(
          m.ownerHoldsSince || m.snoozedUntil || m.deferredAt || m.feedback
        ) ||
        decisions.some((x) => x.matter === m.id) ||
        corrections.some((x) => isOf(x, m));
      const watch = o.desk.waits.get(m.id);
      const done = carryLegacyMatter(m, {
        by: "model",
        d,
        file: o.file,
        hasLease: (id) => o.desk.leases.has(id),
        isTouched,
        pins: [...pins.values()],
        ...(watch && { watch }),
      });
      return [m.id, done.outcome] as const;
    })
  );
}
