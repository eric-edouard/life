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
import { eventFilterOf, type WaitFilter } from "../../records/registered-agent";
import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { messageSenderOf } from "../message-by-id";
import { isDerivedRefOf } from "../refs";
import {
  appendCarriedEvents,
  isEventDeleted,
  projectMatterEvents,
  readMatterLog,
  recordInstantsNow,
  uncarriedOpenMattersOf,
  withSenderOf,
} from "./matter-events";
import { matterNowOfLegacy, rawRefOfLegacy } from "./matter-legacy";

// A matter worked out whole (`Matter`, the snapshot shape) written into the matter log as the narrow events that bring
// the log's matter to it (`legacyEventsOf`, `appendMatterAsEvents`): for every matter Life's writers work out (the
// observer, the sweep, a watch's match, an offer mark: `appendMatter`, `matter-store.ts`) and, once, for every matter
// the migration moves from the read-only `matter-versions.jsonl` (`carryLegacyMatters`, `host/migrate.ts`). Only a
// matter the log holds, one he touched, or one passing the admission bar (`isAdmittedOf`) enters it, and only carrying
// a watch, a step he owes or a live lease. His controls and marks are his events only from the migration
// (`isFromHistory`): live, he writes them himself (`matter-controls.ts`).

/** Who worked a matter out: a model's reading (the observer, the sweep, the arrival), or code (a watch's match, a mark). */
export type CarriedBy = Exclude<MatterEvent["by"], "owner">;

/** His pin on a matter's field, as the log's `pin` event holds it. */
export type MatterPin = Extract<MatterEvent, { kind: "pin" }>["pin"];

/**
 * A desk wait (`AgentWait`) as a matter's watch: its message and payment filters (up to five), else none; never its
 * deadline, which stays the assignment's (`wait_until`: one deadline). Pure.
 */
export function watchOfWait(wait: {
  events: readonly WaitFilter[];
  reason: string;
}) {
  const triggers = wait.events
    .filter((f) => !f.channels?.includes("places"))
    .slice(0, 5)
    .map(eventFilterOf);
  const parsed = MatterWatch.safeParse({
    ends: false,
    expects: wait.reason,
    triggers,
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

/**
 * What a carry is given beside the version: who wrote it, whether it is read from `matter-versions.jsonl` (the
 * migration: its controls and marks carried as his events, its `legacy` line), his pins, a desk wait standing for its
 * watch.
 */
interface Carry {
  by: CarriedBy;
  isFromHistory?: boolean;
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
  by: MatterEvent["by"],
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
  const raising = rawOf([legacy.primary]);
  for (const s of legacy.steps) {
    const had = logged?.steps.find(
      (x) => x.id === s.id || x.refs[0]?.ref === s.id
    );
    const refs = [...s.refs, ...raising.filter((r) => r.ref !== s.id)].slice(
      0,
      6
    );
    const step =
      had ??
      add(by, {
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
  "materialChange",
  "matterKey",
  "nextLook",
  "nextStep",
  "policyHash",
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
  add(by, {
    kind: "revised",
    refs: sources,
    ...Object.fromEntries(Object.entries(read).filter(([, v]) => v !== null)),
    deadline: read.deadline,
    nextLook: read.nextLook,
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
    add(o.by, { kind: "watch", watch });
  }
}

/** His marks the version holds as his pins: his feedback, the closures his reopen rejected. Pure. */
const marksOf = (legacy: MatterNow): MatterPin[] => [
  ...(legacy.feedback
    ? [{ field: "feedback" as const, value: legacy.feedback }]
    : []),
  ...(legacy.rejectedClosures
    ? [{ field: "rejectedClosures" as const, value: legacy.rejectedClosures }]
    : []),
];

/** Each of `pins` the log's matter doesn't hold already, as his. */
function addPins(
  pins: readonly MatterPin[],
  logged: MatterNow | undefined,
  add: Add
) {
  for (const pin of pins) {
    // On a matter new to the log, every pin of his: it holds its field against Life's later events.
    if (!(logged && isSamePin(logged, pin))) {
      add("owner", { kind: "pin", pin });
    }
  }
}

/** His pins, marks and controls the log lacks, as his own events (the migration's carry). */
function addHis(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  o: Carry,
  add: Add
) {
  addPins([...(o.pins ?? []), ...marksOf(legacy)], logged, add);
  const control = logged?.control ?? "life";
  if (legacy.control === "owner" && control === "life") {
    add("owner", { action: "take", kind: "control" });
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

/**
 * When it was last shown to him, where the log's is older: at that instant (so it spends only a snooze or Later
 * that ended before it), never on a closed matter.
 */
function addNotified(
  legacy: MatterNow,
  logged: MatterNow | undefined,
  add: Add
) {
  const shown = legacy.notified;
  const lastAt = logged?.notified?.at;
  if (
    shown &&
    legacy.lifecycle !== "closed" &&
    Date.parse(shown.at) > (lastAt ? Date.parse(lastAt) : -1)
  ) {
    add("code", {
      at: shown.at,
      deadline: shown.deadline,
      kind: "notified",
      versions: shown.versions,
    });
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
  const lifecycle = logged?.lifecycle ?? "open";
  if (legacy.mergedInto && !logged?.mergedInto) {
    add(by, { into: legacy.mergedInto, kind: "merged_into" });
  } else if (legacy.closed && lifecycle !== "closed") {
    add(by, {
      ending: legacy.closed.ending,
      kind: "closed",
      refs: rawOf(legacy.closed.refs),
    });
  } else if (legacy.lifecycle === "closing" && lifecycle === "open") {
    add(by, {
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
 * its opening (with the `legacy` version it came from, from history), Life's reading (`revised`), each step he owes,
 * its watch, his pins and controls (from history), its lifecycle, and when it was last shown to him. His pins and
 * controls are his events; the rest are Life's (`by`). Each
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
    add(o.by, {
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
    if (o.isFromHistory) {
      add("code", {
        file: "matter-versions.jsonl",
        kind: "legacy",
        rev: m.rev,
      });
    }
  }
  addReading(legacy, logged, add, o.by);
  addSteps(legacy, logged, add, o.by);
  addWatch(legacy, logged, o, add);
  if (o.isFromHistory) {
    addHis(legacy, logged, o, add);
  }
  addLifecycle(m, legacy, logged, add, o.by);
  addNotified(legacy, logged, add);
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
 * Matter `given`, worked out by `by` (or moved by the migration), its messages with their senders (`withSenderOf`),
 * written into the log at `file` (`legacyEventsOf`). A matter the log doesn't hold enters it only on his touch
 * (`isTouched`) or the admission bar (`isAdmittedOf`), and only whole: its opening accepted (raw), a close the log
 * accepts as such, and open only carrying a watch, a step he owes or a live lease (`hasLease`). Else it is not written (and, moved by the migration, stays read-only history).
 */
export function appendMatterAsEvents(
  given: Matter,
  o: Carry & {
    d?: Deletions;
    file?: string;
    hasLease?: (id: string) => boolean;
    isTouched?: boolean;
  }
): { events: MatterEvent[]; outcome: CarryOutcome } {
  const file = o.file ?? MATTER_LOG;
  const existing = loggedEventsOf(given.id, file, o.d ?? deletionsNow());
  // Its messages' senders first, so a carry compares and writes its sources as the log holds them: the log's own
  // sender for a ref it holds, read from the message only for a new one (a message that can't be opened now never
  // revises a matter that didn't change).
  const loggedSenders = new Map(
    existing
      .flatMap((e) => [
        ...("primary" in e ? [e.primary] : []),
        ...("refs" in e ? e.refs : []),
      ])
      .flatMap((r) => (r.by ? [[r.ref, r.by] as const] : []))
  );
  const m = {
    ...given,
    sources: given.sources.map((s) =>
      withSenderOf(
        s,
        s.sourceRef,
        (ref) => loggedSenders.get(ref) ?? messageSenderOf(ref)
      )
    ),
  };
  const instants = recordInstantsNow();
  const nowOf = (events: readonly MatterEvent[]) =>
    projectMatterEvents(events, instants).matters[0];
  const logged = nowOf(existing);
  if (!(logged || o.isTouched || isAdmittedOf(m))) {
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
  const written = appendCarriedEvents(existing, carried, instants, file);
  return { events: written, outcome: written.length ? "written" : "unchanged" };
}

/** Matter `id`'s events in `file`, less what `d` deletes. */
const loggedEventsOf = (id: string, file: string, d: Deletions) =>
  readMatterLog(file).filter((e) => e.matterId === id && !isEventDeleted(e, d));

/**
 * Legacy version `m`'s reading, marks and his marks carried onto the log's matter moved in before the log held them
 * (taken before E2b-2, `enrichMatterLog`): a `revised` when the reading differs (its key, rules and change too), when
 * it was last shown (`notified`), his feedback and rejected closures (his pins); nothing else. The events written.
 */
export function carryLegacyMarks(
  m: Matter,
  o: { d?: Deletions; file?: string } = {}
) {
  const file = o.file ?? MATTER_LOG;
  const existing = loggedEventsOf(m.id, file, o.d ?? deletionsNow());
  const instants = recordInstantsNow();
  const [logged] = projectMatterEvents(existing, instants).matters;
  if (!logged) {
    return [];
  }
  const legacy = withRawPrimaryOf(m);
  const out: MatterEvent[] = [];
  const add = adderOf(m, out);
  addReading(legacy, logged, add, "model");
  addPins(marksOf(legacy), logged, add);
  addNotified(legacy, logged, add);
  return appendCarriedEvents(existing, out, instants, file);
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
 * Every live legacy matter carried into the log at `file` once (`appendMatterAsEvents`): touched when his corrections or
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
      const done = appendMatterAsEvents(m, {
        by: "model",
        d,
        file: o.file,
        hasLease: (id) => o.desk.leases.has(id),
        isFromHistory: true,
        isTouched,
        pins: [...pins.values()],
        ...(watch && { watch }),
      });
      return [m.id, done.outcome] as const;
    })
  );
}
