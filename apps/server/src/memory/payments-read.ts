import { daysBefore } from "../core/clock";
import type { Episode } from "../records/episode";
import { visits } from "../sources/voice-server";
import { voiceServerMissing } from "../sources/voice-server-call";
import { episodesWhere } from "./memory-files";
import { byTime, euros, paid, paymentLine, placedOn } from "./payments";
import { meant, who as named, nameRefusalOf, readPeople } from "./who";
import { asData } from "./words";
import { dayRanges, inDays } from "./zones";

// `read_payments`, and the payments ref `fetch` opens (`payments-days:<from>/<to>`): his payments placed in his days
// (`payments.ts`), summed per category, per episode and per person he was with.

/** Maximum calendar days per voice-server `visits` request (stays well below its 200-stay cap). */
const STAY_CHUNK_DAYS = 14;

/** Groups sorted local days into `[from, to]` chunks spanning at most `STAY_CHUNK_DAYS` days each. */
export function stayChunksOf(days: readonly string[]): [string, string][] {
  const chunks: [string, string][] = [];
  for (const day of days) {
    const last = chunks.at(-1);
    if (last && day <= daysBefore(last[0], -(STAY_CHUNK_DAYS - 1))) {
      last[1] = day;
    } else {
      chunks.push([day, day]);
    }
  }
  return chunks;
}

/** His stays on the given sorted days (none without the voice server, or when it cannot be read). */
async function staysOn(days: readonly string[]) {
  if (days.length === 0 || voiceServerMissing()) {
    return [];
  }
  const ranges = stayChunksOf(days).flatMap(([from, to]) =>
    dayRanges(from, to)
  );
  const each = await Promise.all(
    ranges.map((range) => visits({ ...range }).catch(() => []))
  );
  return each.flat();
}

/**
 * `read_payments`: his payments placed in his days, what was paid per category, what each episode cost him, and the
 * people he was with then. Unnarrowed, it names its ref (`payments-days:<from>/<to>`), which `fetch` opens as the same.
 */
export async function paymentsOf(q: {
  episode?: string;
  from: string;
  to?: string;
  who?: string;
}) {
  const to = q.to ?? q.from;
  const folks = await readPeople();
  const ref = q.who && meant(q.who, folks).known;
  if (q.who && !ref) {
    return `${nameRefusalOf(q.who, folks)}.`;
  }
  const episodes = await episodesWhere(
    inDays({ from: daysBefore(q.from, 1), to: daysBefore(to, -1) })
  );
  const ofDays = await placedOn(q.from, to, episodes, staysOn);
  if (ofDays.error) {
    return `Payments unknown: ${ofDays.error}`;
  }
  const list = ofDays.list.filter(
    (p) =>
      (!q.episode || p.episode?.id === q.episode) &&
      (!ref || p.episode?.people.some((x) => x.ref === `person:${ref}`))
  );
  const byEpisode = [
    ...Map.groupBy(
      list.filter((p) => p.episode),
      (p) => p.episode as Episode
    ),
  ]
    .map(([m, l]) => ({ m, n: l.length, paid: paid(l) }))
    .sort((a, b) => b.paid - a.paid);
  const byPerson = new Map<string, number>();
  for (const { m, paid: spent } of byEpisode) {
    for (const x of m.people.filter((y) => y.role === "with")) {
      byPerson.set(x.ref, (byPerson.get(x.ref) ?? 0) + spent);
    }
  }
  return asData([
    `Payments ${q.from}${to === q.from ? "" : ` to ${to}`}: ${list.length}, ${euros(paid(list))} paid (EUR at today's rate; money decides what counts):`,
    ...(q.who || q.episode ? [] : [`(its ref: payments-days:${q.from}/${to})`]),
    ...list.toSorted(byTime).map((p) => `${p.day} ${paymentLine(p).slice(2)}`),
    "",
    "Paid per category (most first):",
    ...[...Map.groupBy(list, (p) => p.payment.category ?? "no category yet")]
      .map(([c, l]) => ({ c, spent: paid(l) }))
      .filter(({ spent }) => spent !== 0)
      .sort((a, b) => b.spent - a.spent)
      .map(({ c, spent }) => `- ${c}: ${euros(spent)}`),
    "",
    "Paid per episode (most first):",
    ...byEpisode.map(
      ({ m, paid: spent, n }) =>
        `- ${m.id} ${m.title} (${m.day}): ${euros(spent)}, ${n} payment${n === 1 ? "" : "s"}`
    ),
    "",
    "Paid in the episodes each person was in (the whole, not their share):",
    ...[...byPerson]
      .sort((a, b) => b[1] - a[1])
      .map(([r, spent]) => `- ${named({ speaker: r })}: ${euros(spent)}`),
  ]);
}
