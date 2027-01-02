import { daysBefore, MIN } from "../../core/clock";
import { redact } from "../../core/redact";
import { thrownErrorOf } from "../../core/thrown-error";
import { payments } from "../../payments/backend";
import type { Payment } from "../../payments/contract";
import { paymentAccountOf } from "../../payments/contract";
import type { Episode } from "../../records/episode";
import type { Stay } from "../../voice-server/voice-server-places";
import { amountWordsOf } from "../asks/needs";
import { stayOf, where } from "../people/places";
import { localDate, time } from "../time/zone-store";
import type { EpisodeSpan } from "../units/episode-span";
import { episodeRangesOf, readEpisodeSpans } from "../units/episode-span";
import { clip } from "../units/units";

// Payments placed in his day, at read time (`read_day`, `read_payments`): each one's day in his zone, the episode it
// happened in and where he was. Money decides what a payment is and whether it counts; this only places it.

/** A payment placed: its day, its episode (the smallest one whose time holds it), where he was. */
export interface Placed {
  day: string;
  episode?: Episode;
  payment: Payment;
  stay?: Stay;
}

/** A payment's day: its local day when its instant is known, else its booking day. */
export const paymentDayOf = (p: Payment) =>
  typeof p.paidAt === "string" && p.paidAt !== ""
    ? localDate(p.paidAt)
    : p.date;

/**
 * Each payment placed among `episodes` and `stays`. Of the episodes holding its time, the shortest (a dinner, not the
 * trip around it), so a payment counts once. One with only its day (Revolut) gets that day and nothing else.
 */
export function place(
  all: Payment[],
  spans: ReadonlyMap<Episode, EpisodeSpan>,
  stays: Stay[]
): Placed[] {
  const timed = [...spans]
    .map(([episode, span]) => {
      const ranges = episodeRangesOf(span);
      return {
        duration: ranges.reduce((n, r) => n + (r.to - r.from), 0),
        episode,
        ranges,
      };
    })
    .sort((a, b) => a.duration - b.duration);
  return all.map((payment) => {
    const { paidAt } = payment;
    if (typeof paidAt !== "string" || paidAt === "") {
      return { day: paymentDayOf(payment), payment };
    }
    const t = Date.parse(paidAt);
    const episode = timed.find(({ ranges }) =>
      ranges.some(({ from, to }) => from <= t && t < to)
    )?.episode;
    const stay = stayOf(paidAt, new Date(t + MIN).toISOString(), stays);
    return {
      day: paymentDayOf(payment),
      ...(episode ? { episode } : {}),
      payment,
      ...(stay ? { stay } : {}),
    };
  });
}

const paidMs = (p: Placed) =>
  typeof p.payment.paidAt === "string" && p.payment.paidAt !== ""
    ? Date.parse(p.payment.paidAt)
    : Number.NEGATIVE_INFINITY;

/** By day, then instant (a payment with only its day first). */
export const byTime = (a: Placed, b: Placed) =>
  a.day.localeCompare(b.day) || paidMs(a) - paidMs(b);

/** What was paid, in EUR: his spending out less what came back; income and money not his left out. */
export const paid = (list: Placed[]) =>
  list.reduce((n, p) => n - (p.payment.spending ? p.payment.eur : 0), 0);

/** "€1,234" or "-€5": a sum of EUR, whole. */
export const euros = (n: number) => {
  const r = Math.round(n);
  return `${r < 0 ? "-" : ""}€${Math.abs(r).toLocaleString("en")}`;
};

/** A payment's words, each on one line and clipped: its account, merchant (a third party's words), category, and note. */
export const paymentWordsOf = (p: Payment) => ({
  account: paymentAccountOf(p.account),
  category: p.category,
  merchant: clip(redact(p.merchant.replaceAll(/\s+/gu, " ")), 80),
  note:
    typeof p.note === "string" && p.note !== ""
      ? clip(redact(p.note.replaceAll(/\s+/gu, " ")), 120)
      : null,
});

/** What was paid, in one line: how much, to whom, its account, its category, what it was. The merchant is a third party's words: clipped. */
export const paymentText = (p: Payment) => {
  const words = paymentWordsOf(p);
  return [
    `${amountWordsOf(p.amount, p.currency)}${p.currency === "EUR" ? "" : ` (${euros(-p.eur)} paid)`} ${words.merchant}`,
    ...(words.account === undefined ? [] : [words.account]),
    words.category ?? "no category yet",
    ...(typeof words.note === "string" && words.note !== ""
      ? [`"${words.note}"`]
      : []),
    ...(p.spending ? [] : ["not spending"]),
  ].join(" · ");
};

/** A payment as the read path prints it: when, what was paid (`paymentText`), where he was, its episode. */
export const paymentLine = ({ episode, payment: p, stay }: Placed) =>
  [
    `- ${typeof p.paidAt === "string" && p.paidAt !== "" ? time(p.paidAt) : "(time unknown)"} ${paymentText(p)}`,
    ...(stay ? [`at ${where(stay)}`] : []),
    ...(episode ? [`in ${episode.id}`] : []),
  ].join(" · ");

/**
 * The payments of his days `from` to `to`, placed (`place`): none while payments are off, and the backend's error
 * instead of failing the read. A payment's day is his, so a day either side of the bank's days is read.
 */
export async function placedOn(
  from: string,
  to: string,
  episodes: Episode[],
  readStaysOn: (days: string[]) => Promise<Stay[]>,
  spans?: ReadonlyMap<Episode, EpisodeSpan>
): Promise<{ error?: string; list: Placed[] }> {
  const backend = payments();
  if (!backend) {
    return { list: [] };
  }
  try {
    const all = await backend.between(daysBefore(from, 1), daysBefore(to, -1));
    const inside = all.filter((p) => {
      const day = paymentDayOf(p);
      return day >= from && day <= to;
    });
    const timedDays = [
      ...new Set(
        inside
          .filter((p) => typeof p.paidAt === "string" && p.paidAt !== "")
          .map(paymentDayOf)
      ),
    ].sort();
    const [windows, stays] =
      timedDays.length > 0
        ? [
            spans ?? readEpisodeSpans(episodes, from, to),
            await readStaysOn(timedDays),
          ]
        : [new Map<Episode, EpisodeSpan>(), []];
    return { list: place(inside, windows, stays) };
  } catch (e) {
    return { error: thrownErrorOf(e).message, list: [] };
  }
}
