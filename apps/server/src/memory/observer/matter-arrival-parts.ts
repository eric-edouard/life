import { existsSync, readFileSync } from "node:fs";

import { DAY, daysBefore, iso } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { thrownErrorOf } from "../../core/thrown-error";
import { ARRIVAL_APPOINTMENT_READ } from "../../records/model-analysis-result";
import { eventKey } from "../../records/source";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import { checkedAppointmentReply } from "../appointments/arrival-appointments";
import {
  isAhead,
  plannedOf,
  readAppointmentEvents,
  readArrivalAppointments,
  readStoredAppointments,
} from "../appointments/calendar-events";
import { sourceRefOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import type { RecentVoice } from "../intake/arrival-intake";
import { readableVoiceOf } from "../intake/arrival-intake";
import type { MatterBatchItem } from "../matters/matter-candidates";
import type { Asked } from "../people/store-reply";
import { makeReplies } from "../people/store-reply";
import { begin, readsOf } from "../runs/run";
import { localDate, time, zoneNow } from "../time/zone-store";
import type { SourceLine } from "../units/quote-check";
import { messageLine } from "../units/unit-lines";
import type { Built } from "../units/units";

const SEEN_RETENTION_MS = 32 * DAY;
export const meaningSeenKeyOf = (ref: string) => `meaning:${ref}`;

export type SeenMap = Record<string, string>;

/** The items read, each once: a change to his instructions reads none again (his yes of 23 Dec 2026). */
export function readSeen(path: string, now: Date): SeenMap {
  const seen: SeenMap = {};
  if (!existsSync(path)) {
    return seen;
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return seen;
    }
    const cutoff = iso(now.getTime() - SEEN_RETENTION_MS);
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string" && v >= cutoff) {
        seen[k] = v;
      }
    }
  } catch {
    // Unreadable file: nothing seen.
  }
  return seen;
}

export interface AppointmentCandidate {
  at: string;
  firstAt: string;
  itemRefs: string[];
  keys: string[];
  lines: string[];
  source: Built["unit"]["source"];
  unitId: string;
}

/** One line of a unit as the stages read it. */
export function chatItemOf(
  b: Built,
  l: { at: string; ref: string; speaker: string; text: string },
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  ref = sourceRefOf(b.unit.source, l.ref) ||
    eventKey({ id: l.ref, source: b.unit.source })
): MatterBatchItem {
  const speaker = people.refOf(l.speaker);
  return {
    at: l.at,
    channel: b.unit.source,
    chat: b.unit.key,
    people: [
      ...new Set(
        [l.speaker, ...b.unit.people]
          .map((p) => people.refOf(p))
          .filter((p) => p !== OWNER)
      ),
    ],
    ref,
    ...(speaker === OWNER ? {} : { sender: speaker }),
    text: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
    unitId: b.unit.id,
  };
}

export async function collectVoiceItems(
  voice: RecentVoice | undefined,
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  seen: SeenMap,
  day: string,
  spokenFn: (
    turns: Map<string, VoiceTurn[]>,
    conversations: string[]
  ) => Promise<ReadonlyMap<string, SourceLine[]>>,
  earliestMeaningMs?: number
): Promise<{ items: MatterBatchItem[]; skipped: MatterBatchItem[] }> {
  if (!voice) {
    return { items: [], skipped: [] };
  }
  const readable = readableVoiceOf(voice, day);
  const readableSet = new Set(readable.map((b) => b.unit.id));
  const extraVoice =
    earliestMeaningMs === undefined
      ? []
      : voice.built.filter(
          (b) =>
            !readableSet.has(b.unit.id) &&
            b.unit.drop === undefined &&
            voice.closed.has(b.unit.key) &&
            b.unit.date >= daysBefore(day, 1)
        );
  const all = [...readable, ...extraVoice];
  if (all.length === 0) {
    return { items: [], skipped: [] };
  }
  const turns = new Map(
    all.map((b) => [b.unit.id, voice.turns.get(b.unit.id) ?? []])
  );
  const spoken = await spokenFn(turns, [
    ...new Set(all.map((b) => b.unit.key)),
  ]);
  const items: MatterBatchItem[] = [];
  const skipped: MatterBatchItem[] = [];
  for (const b of readable) {
    for (const l of spoken.get(b.unit.id) ?? []) {
      if (!(l.ref in seen)) {
        items.push(chatItemOf(b, l, people, l.ref));
      }
    }
  }
  if (earliestMeaningMs !== undefined) {
    for (const b of extraVoice) {
      for (const l of spoken.get(b.unit.id) ?? []) {
        if (
          Date.parse(l.at) >= earliestMeaningMs &&
          !(l.ref in seen || meaningSeenKeyOf(l.ref) in seen)
        ) {
          skipped.push(chatItemOf(b, l, people, l.ref));
        }
      }
    }
  }
  return { items, skipped };
}

export interface AppointmentReads {
  failed: readonly AppointmentCandidate[];
  stored: number;
}

export async function runAppointmentReads(
  candidates: readonly AppointmentCandidate[],
  readAt: Date,
  where: string
): Promise<AppointmentReads> {
  if (candidates.length === 0 || !isOn("appointmentsCalendar")) {
    return { failed: [], stored: 0 };
  }
  const events = readAppointmentEvents();
  const night = readStoredAppointments()?.appointments ?? [];
  const arrivals = readArrivalAppointments(
    readAt,
    where,
    undefined,
    undefined,
    events.restored
  );
  const held = plannedOf(
    night,
    arrivals,
    new Map(),
    (id) => events.byAppointment.has(id),
    readAt
  )
    .filter((a) => {
      const op = events.byAppointment.get(a.id)?.op;
      return op !== "refused" && op !== "removed" && isAhead(a, readAt);
    })
    .map((a) => ({
      allDay: a.allDay,
      end: a.end,
      id: a.id,
      place: a.place,
      start: a.start,
      title: a.title,
      zone: a.zone,
    }));
  const heldIds = new Set(held.map((h) => h.id));
  const asked: Asked[] = candidates.map((c) => {
    const firstDay = localDate(c.firstAt);
    return {
      at: c.at,
      call: {
        checked: (answer) =>
          checkedAppointmentReply(answer, {
            firstDay,
            heldIds,
            lines: c.lines,
          }),
        firstAt: c.firstAt,
        input: {
          firstDay,
          ...(held.length > 0 ? { held } : {}),
          here: zoneNow() ?? null,
          lastDay: localDate(c.at),
          lines: c.lines,
        },
        keys: c.keys,
        readAt,
        reads: readsOf([{ source: c.source, unit: c.unitId }]),
        starts: [0],
        unit: c.unitId,
      },
      read: ARRIVAL_APPOINTMENT_READ,
    };
  });
  const step = await begin("arrival-appointments", "fast", {
    reads: asked.length,
    units: [...new Set(candidates.map((c) => c.unitId))],
  });
  try {
    const written = await makeReplies(asked, step, where);
    step.end({ reads: written.stored });
    const failed = new Set(written.failed);
    return {
      failed: candidates.filter((_, i) => {
        const a = asked[i];
        return a !== undefined && failed.has(a);
      }),
      stored: written.stored,
    };
  } catch (e) {
    step.end({ error: thrownErrorOf(e).message });
    throw e;
  }
}
