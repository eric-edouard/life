import { daysBefore } from "../core/clock";
import type { Episode } from "../records/episode";
import { voiceServerMissing } from "../sources/voice-server-call";
import { episodesWhere } from "./memory-files";
import { byTime, euros, paid, paymentLine, placedOn } from "./payments";
import { staysOf } from "./places";
import { meant, who as named, nameRefusalOf, readPeople } from "./who";
import { asData } from "./words";

// `read_payments`, and the payments ref `fetch` opens (`payments-days:<from>/<to>`): his payments placed in his days
// (`payments.ts`), summed per category, per episode and per person he was with.

/** His stays on each day `from` to `to` (none without the voice server, or when it cannot be read). */
async function staysOn(from: string, to: string) {
  if (voiceServerMissing()) {
    return [];
  }
  const days: string[] = [];
  for (let d = from; d <= to; d = daysBefore(d, -1)) {
    days.push(d);
  }
  // One read of the voice server per day: its `visits` stops at 200 stays (the voice server's `location.ts`), fewer than a month holds.
  const each = await Promise.all(
    days.map((d) => staysOf({ at: d }).catch(() => null))
  );
  return each.flatMap((s) => s ?? []);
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
  const [episodes, stays, folks] = await Promise.all([
    episodesWhere(() => true),
    staysOn(q.from, to),
    readPeople(),
  ]);
  const ofDays = await placedOn(q.from, to, episodes, stays);
  if (ofDays.error) {
    return `Payments unknown: ${ofDays.error}`;
  }
  const ref = q.who && meant(q.who, folks).known;
  if (q.who && !ref) {
    return `${nameRefusalOf(q.who, folks)}.`;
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
