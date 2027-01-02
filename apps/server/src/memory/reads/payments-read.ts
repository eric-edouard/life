import { daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { readEpisodesOverlapping } from "../index/memory-reads";
import { staysOnDays } from "../people/places";
import { meant, nameRefusalOf, readPeople } from "../people/read-people";
import { who as named } from "../people/who";
import { asData } from "../units/unit-lines";
import { byTime, euros, paid, paymentLine, placedOn } from "./payments";

// `read_payments`, and the payments ref `fetch` opens (`payments-days:<from>/<to>`): his payments placed in his days
// (`payments.ts`), summed per category, per episode and per person he was with.

/** His stays on the given days (none without the voice server, or when it cannot be read). */
const staysOn = (days: readonly string[]) =>
  days.length === 0 || (voiceServerMissing() ?? "") !== ""
    ? Promise.resolve([])
    : staysOnDays(days).catch(() => []);

/**
 * `read_payments`: his payments placed in his days, what was paid per category, what each episode cost him, and the
 * people he was with then. Unnarrowed, it names its ref (`payments-days:<from>/<to>`), which `fetch` opens as the same.
 */
export async function readPaymentDays(q: {
  episode?: string;
  from: string;
  to?: string;
  who?: string;
}) {
  const to = q.to ?? q.from;
  const folks = await readPeople();
  const ref =
    typeof q.who === "string" && q.who !== ""
      ? meant(q.who, folks).known
      : undefined;
  if (
    typeof q.who === "string" &&
    q.who !== "" &&
    (typeof ref !== "string" || ref === "")
  ) {
    return `${nameRefusalOf(q.who, folks)}.`;
  }
  const episodes = readEpisodesOverlapping(
    { from: daysBefore(q.from, 1), to: daysBefore(to, -1) },
    folks.corrections
  );
  const ofDays = await placedOn(q.from, to, episodes, staysOn);
  if (typeof ofDays.error === "string" && ofDays.error !== "") {
    return `Payments unknown: ${ofDays.error}`;
  }
  const list = ofDays.list.filter(
    (p) =>
      (typeof q.episode !== "string" ||
        q.episode === "" ||
        p.episode?.id === q.episode) &&
      (typeof ref !== "string" ||
        ref === "" ||
        p.episode?.people.some((x) => x.ref === `person:${ref}`) === true)
  );
  const byEpisode = [
    ...Map.groupBy(
      list.filter(
        (p): p is typeof p & { episode: Episode } => p.episode !== undefined
      ),
      (p) => p.episode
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
    ...((typeof q.who === "string" && q.who !== "") ||
    (typeof q.episode === "string" && q.episode !== "")
      ? []
      : [`(its ref: payments-days:${q.from}/${to})`]),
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

export { paymentDayOf, paymentWordsOf } from "./payments";
