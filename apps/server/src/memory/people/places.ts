import { clock, daysBefore } from "../../core/clock";
import { redact } from "../../core/redact";
import { conversationsBetween } from "../../voice-server/voice-server-conversations";
import type { Stay } from "../../voice-server/voice-server-places";
import { visits, whereAt } from "../../voice-server/voice-server-places";
import { openStore, withStore } from "../../voice-server/voice-store";
import { loadTruth } from "../identity/read-truth";
import { dayRanges, localTime, time } from "../time/zone-store";
import { isDay } from "../time/zone-time";
import { asData } from "../units/unit-lines";
import { conversationLabel } from "../units/units";
import { voiceNames } from "../units/voice-units";

// `bun life memory places`, and the connector's `read_places_visited`: where the owner was (the voice server's stays, from the iPhone's
// location history), each stay with the labels of the conversations recorded during it, joined here from Life's store.
// Coordinates come from the asker: Life does no geocoding.

const MAX = 200;
const STAY_CHUNK_DAYS = 7;
const TITLES = 5;

export interface PlacesQuery {
  /** An ISO instant (the stay at that moment) or a YYYY-MM-DD date (that day's stays). */
  at?: string;
  from?: string;
  latitude?: number;
  longitude?: number;
  /** A place name, or part of one. */
  place?: string;
  radiusM?: number;
  to?: string;
}

export const where = (s: Stay) =>
  `${s.place ?? "unnamed place"} (${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)})`;

/** Where he was from `from` to `to` (ISO instants): the stay that covers the most of it; a stay not left is open. */
export function stayOf(from: string, to: string, stays: Stay[]) {
  const [a, b] = [Date.parse(from), Date.parse(to)];
  const covered = (s: Stay) =>
    Math.min(b, Date.parse(s.leftAt ?? to)) -
    Math.max(a, Date.parse(s.arrivedAt));
  return stays.reduce<Stay | undefined>(
    (best, s) =>
      covered(s) > 0 && (!best || covered(s) > covered(best)) ? s : best,
    undefined
  );
}

function normalizeStays(stays: Stay[]) {
  const now = clock().toISOString();
  return [...new Map(stays.map((s) => [JSON.stringify(s), s])).values()]
    .filter((s) => s.arrivedAt <= now)
    .map((s) =>
      typeof s.leftAt === "string" && s.leftAt !== "" && s.leftAt > now
        ? { ...s, leftAt: null }
        : s
    )
    .sort((a, b) => b.arrivedAt.localeCompare(a.arrivedAt));
}

/** Groups local days into `[from, to]` chunks spanning at most `maxDays` calendar days each. */
export function stayChunksOf(
  days: readonly string[],
  maxDays = STAY_CHUNK_DAYS
): [string, string][] {
  const chunks: [string, string][] = [];
  for (const day of [...new Set(days)].sort()) {
    const last = chunks.at(-1);
    if (last && day <= daysBefore(last[0], -(maxDays - 1))) {
      last[1] = day;
    } else {
      chunks.push([day, day]);
    }
  }
  return chunks;
}

async function readStayChunk(
  days: readonly string[],
  read: typeof visits
): Promise<Stay[]> {
  const [from] = days;
  const to = days.at(-1);
  if (
    !(
      typeof from === "string" &&
      from !== "" &&
      typeof to === "string" &&
      to !== ""
    )
  ) {
    return [];
  }
  const ranges = dayRanges(from, to);
  const perRange = await Promise.all(ranges.map((range) => read({ ...range })));
  if (days.length > 1 && perRange.some((list) => list.length >= MAX)) {
    const mid = Math.ceil(days.length / 2);
    const [left, right] = await Promise.all([
      readStayChunk(days.slice(0, mid), read),
      readStayChunk(days.slice(mid), read),
    ]);
    return [...left, ...right];
  }
  return perRange.flat();
}

/**
 * Stays across a set of local days, chunked into 7-day calendar spans (splitting further if a chunk hits the
 * voice server's 200-stay cap), normalized by `readStays`'s rules (deduped, clipped to now, open `leftAt` cleared).
 */
export async function staysOnDays(
  days: readonly string[],
  read = visits
): Promise<Stay[]> {
  const sorted = [...new Set(days)].sort();
  if (sorted.length === 0) {
    return [];
  }
  const chunks = stayChunksOf(sorted);
  const groups = chunks.map(([from, to]) =>
    sorted.filter((d) => d >= from && d <= to)
  );
  const found = await Promise.all(
    groups.map((group) => readStayChunk(group, read))
  );
  return normalizeStays(found.flat());
}

/** The stays for a question, newest first, cut at now (a stay not left by then is open); null when it names nothing to look for. */
export async function readStays(
  q: PlacesQuery,
  read = { visits, where: whereAt }
) {
  const located = q.latitude !== undefined && q.longitude !== undefined;
  if (
    !(
      (typeof q.at === "string" && q.at !== "") ||
      (typeof q.place === "string" && q.place !== "") ||
      located
    )
  ) {
    return null;
  }
  // A date is a day of his, bounded where he was then (Life's zones): the voice server only takes instants.
  const day =
    typeof q.at === "string" && q.at !== "" && isDay(q.at) ? q.at : undefined;
  const ranges =
    typeof day === "string" && day !== ""
      ? dayRanges(day, day)
      : dayRanges(q.from, q.to);
  const stays =
    typeof q.at === "string" &&
    q.at !== "" &&
    (typeof day !== "string" || day === "")
      ? await read.where(q.at)
      : (
          await Promise.all(
            ranges.map((range) =>
              read.visits({
                ...range,
                latitude: q.latitude,
                longitude: q.longitude,
                place: q.place,
                radiusM: q.radiusM,
              })
            )
          )
        ).flat();
  return normalizeStays(stays).slice(0, MAX);
}

/** The stays for a question as `read_places_visited` lists them, each with the conversations recorded during it. */
export async function readPlacesVisited(
  q: PlacesQuery,
  read = { visits, where: whereAt },
  open = openStore
) {
  const stays = await readStays(q, read);
  if (!stays) {
    return null;
  }
  const now = clock().toISOString();
  const byId = voiceNames(await loadTruth());
  return await withStore(
    (store) =>
      asData([
        `Stays (${stays.length}${stays.length === MAX ? ", the newest; narrow the dates for more" : ""}; newest first; \`fetch <id>\` for a recorded conversation):`,
        ...stays.flatMap((s) => {
          const left = s.leftAt ?? now;
          const during = conversationsBetween(store, s.arrivedAt, left, byId);
          return [
            `- ${localTime(s.arrivedAt)}–${typeof s.leftAt === "string" && s.leftAt !== "" ? time(s.leftAt) : "now"} ${redact(where(s))}`,
            ...during
              .slice(0, TITLES)
              .map(
                (c) => `    ${c.id} ${conversationLabel(c.start_at, c.names)}`
              ),
            ...(during.length > TITLES
              ? [`    (${during.length - TITLES} more conversations)`]
              : []),
          ];
        }),
      ]),
    open
  );
}
