import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { digest } from "../../core/hash";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isOnline } from "../../models/llm";
import { ARRIVAL_APPOINTMENT_READ } from "../../records/read-reply";
import { eventKey } from "../../records/source";
import { checkedAppointmentReply } from "../arrival-appointments";
import { arrivalsDue } from "../arrival-gate";
import { ownerNamesOf, type RecentVoice } from "../arrival-intake";
import { sourceRefOf } from "../deletions";
import type { Evidence } from "../gather";
import { matterRulesNow } from "../instructions";
import { READ_REPLIES } from "../memory-files";
import { filesDueOnArrival, readFiles } from "../message-files";
import { type Asked, makeReplies } from "../read-replies";
import { OWNER, type Truth } from "../read-truth";
import { begin, readsOf } from "../run";
import { chatLines } from "../unit-words";
import type { Built, Resolve } from "../units";
import { messageLine } from "../words";
import { localDate, time, zoneNow } from "../zones";

// Real-time arrival entry point for `host/watch.ts`, `host/nightly.ts`, and `desk/replay-desk.ts`:
// collects quiet-window-ready chat/mail candidates and runs `runAppointmentReads`. Matter screening
// is rebuilt onto `MatterNow` events in PR 4.

const SEEN_RETENTION_MS = 32 * DAY;
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "matter-seen.json");

/** Seen source refs: `<when seen> <rules print>` (an entry from before 3 Dec 2026 holds the time alone). */
type SeenMap = Record<string, string>;

/** A print of his attention rules in force: an item seen under other rules is screened again (Nod's `screen_policy`). */
export const rulesPrintOf = (rules: ReturnType<typeof matterRulesNow>) =>
  digest(
    "sha256",
    JSON.stringify(rules.map((r) => [r.id, r.until ?? null])),
    16
  );

function readSeen(
  path: string,
  now: Date,
  print: string
): { kept: SeenMap; seen: SeenMap } {
  const kept: SeenMap = {};
  const seen: SeenMap = {};
  if (!existsSync(path)) {
    return { kept, seen };
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { kept, seen };
    }
    const cutoff = now.getTime() - SEEN_RETENTION_MS;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== "string") {
        continue;
      }
      const [stamp = "", seenUnder] = v.split(" ");
      if (Date.parse(stamp) < cutoff) {
        continue;
      }
      kept[k] = v;
      if (seenUnder === undefined || seenUnder === print) {
        seen[k] = v;
      }
    }
  } catch {
    // An unreadable file: nothing seen.
  }
  return { kept, seen };
}

interface AppointmentCandidate {
  at: string;
  firstAt: string;
  itemRefs: string[];
  keys: string[];
  lines: string[];
  source: Built["unit"]["source"];
  unitId: string;
}

/** One line of a unit as arrival stages read it: its source ref, its words with time and speaker, the people. */
export interface MatterBatchItem {
  at: string;
  channel: string;
  chat: string;
  people: string[];
  sourceRef: string;
  text: string;
  unitId?: string;
}

/** One line of a unit as the stages read it: its source ref (a chat or mail line's by default; a voice turn's given), its words with time and speaker, the people. */
export function chatItemOf(
  b: Built,
  l: { at: string; ref: string; speaker: string; text: string },
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  sourceRef = sourceRefOf(b.unit.source, l.ref) ||
    eventKey({ id: l.ref, source: b.unit.source })
): MatterBatchItem {
  const { source } = b.unit;
  return {
    at: l.at,
    channel: source,
    chat: b.unit.key,
    people: [
      ...new Set(
        [l.speaker, ...b.unit.people]
          .map((p) => people.refOf(p))
          .filter((p) => p !== OWNER)
      ),
    ],
    sourceRef,
    text: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
    unitId: b.unit.id,
  };
}

function collectChatItems(
  evidence: Pick<Evidence, "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">>,
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  seen: SeenMap,
  now: Date,
  night: boolean
): { candidates: AppointmentCandidate[]; items: MatterBatchItem[] } {
  const waiting = night
    ? []
    : filesDueOnArrival(
        evidence.fileEvents,
        evidence.fileLines ?? readFiles(),
        new Set()
      ).due.map(eventKey);
  const readSet = new Set([...Object.keys(seen), ...waiting]);
  const ownerNames = people.truth ? ownerNamesOf(people.truth) : [];
  const due = arrivalsDue(evidence, { ownerNames, read: readSet }, now, night);
  const items: MatterBatchItem[] = [];
  const candidates: AppointmentCandidate[] = [];

  for (const a of due) {
    if (!("due" in a)) {
      continue;
    }
    const freshKeys = new Set(
      a.fresh.map((m) => eventKey({ id: m.id, source: a.unit.unit.source }))
    );
    const lines = chatLines(a.unit, people.resolve).filter((l) =>
      freshKeys.has(eventKey({ id: l.ref, source: a.unit.unit.source }))
    );
    if (lines.length === 0) {
      continue;
    }
    const formatted: string[] = [];
    const keys: string[] = [];
    const itemRefs: string[] = [];
    for (const l of lines) {
      const item = chatItemOf(a.unit, l, people);
      formatted.push(item.text);
      keys.push(eventKey({ id: l.ref, source: a.unit.unit.source }));
      itemRefs.push(item.sourceRef);
      if (!(item.sourceRef in seen)) {
        items.push(item);
      }
    }
    candidates.push({
      at: lines.at(-1)?.at ?? a.unit.unit.end,
      firstAt: lines[0]?.at ?? a.unit.unit.start,
      itemRefs,
      keys,
      lines: formatted,
      source: a.unit.unit.source,
      unitId: a.unit.unit.id,
    });
  }
  return { candidates, items };
}

async function runAppointmentReads(
  candidates: readonly AppointmentCandidate[],
  where: string
): Promise<AppointmentReads> {
  if (candidates.length === 0 || !isOn("appointmentsCalendar")) {
    return { failed: [], stored: 0 };
  }
  const asked: Asked[] = candidates.map((c) => {
    const firstDay = localDate(c.firstAt);
    return {
      at: c.at,
      call: {
        checked: (answer) =>
          checkedAppointmentReply(answer, { firstDay, lines: c.lines }),
        firstAt: c.firstAt,
        input: {
          firstDay,
          here: zoneNow() ?? null,
          lastDay: localDate(c.at),
          lines: c.lines,
        },
        keys: c.keys,
        reads: readsOf([{ source: c.source, unit: c.unitId }]),
        starts: [0],
        unit: c.unitId,
      },
      read: ARRIVAL_APPOINTMENT_READ,
    };
  });
  const step = await begin("arrival-appointments", "fast", {
    reads: asked.length,
  });
  try {
    const written = await makeReplies(asked, step, where);
    step.end({ reads: written.stored });
    const failed = new Set(written.failed);
    return {
      failed: candidates.filter((_, i) => failed.has(asked[i] as Asked)),
      stored: written.stored,
    };
  } catch (e) {
    step.end({ error: (e as Error).message });
    throw e;
  }
}

/** What an arrival's appointment reads did: how many replies were stored, and the candidates whose read failed. */
export interface AppointmentReads {
  failed: readonly AppointmentCandidate[];
  stored: number;
}

export interface ArrivalMatterResult {
  applied: number;
  appointmentReads: number;
  items: number;
  reviewed: boolean;
}

/** Runs appointment reads over today's quiet-window-ready chat/mail arrivals; matter screening rebuilds in PR 4. */
export async function runMatterArrival(
  evidence: Pick<Evidence, "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">> & { voice?: RecentVoice },
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  opts: {
    appointments?:
      | false
      | ((ready: AppointmentCandidate[]) => Promise<AppointmentReads>);
    file?: string;
    night?: boolean;
    now?: Date;
    online?: typeof isOnline;
    seenPath?: string;
    where?: string;
  } = {}
): Promise<ArrivalMatterResult> {
  const now = opts.now ?? clock();
  const online = opts.online ?? isOnline;
  if (!(await online())) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const seenPath = opts.seenPath ?? DEFAULT_SEEN_PATH;
  const rules = matterRulesNow(now);
  const print = rulesPrintOf(rules);
  const { kept, seen } = readSeen(seenPath, now, print);
  const { candidates, items } = collectChatItems(
    evidence,
    people,
    seen,
    now,
    opts.night ?? false
  );
  if (items.length === 0 && candidates.length === 0) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const stamp = `${now.toISOString()} ${print}`;
  const nextSeen: SeenMap = {};
  const ready = candidates.filter((c) => !c.keys.every((k) => k in kept));
  const readAppointments =
    opts.appointments ??
    ((c: AppointmentCandidate[]) =>
      runAppointmentReads(c, opts.where ?? READ_REPLIES));
  // A read that failed is not done: its keys stay unseen, so the next pass reads it again (case appointment-failed-not-stamped).
  const { failed, stored: appointmentReads } =
    readAppointments && ready.length > 0
      ? await readAppointments(ready)
      : { failed: [], stored: 0 };
  for (const c of candidates) {
    if (failed.includes(c) || (!readAppointments && ready.includes(c))) {
      continue;
    }
    for (const k of c.keys) {
      nextSeen[k] = stamp;
    }
  }
  const merged = { ...readSeen(seenPath, now, print).kept, ...nextSeen };
  writeWhole(seenPath, `${JSON.stringify(merged, null, 2)}\n`);
  return { applied: 0, appointmentReads, items: items.length, reviewed: false };
}
