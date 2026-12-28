import { DAY, daysBefore, MIN } from "../../core/clock";
import { wall, zoneNow } from "../../memory/time/zone-store";
import type { ActivityPage, Overview, OverviewNode } from "../../wire/overview";
import type { HostPlatform } from "../platform/host-platform-contract";

// How the overview says a number, an amount of time and a moment: once, so the map, the details and the headline agree.

const COUNT = new Intl.NumberFormat("en-US");
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "1 message", "48,210 messages": `noun` singular. */
export const countWordsOf = (n: number, noun: string) =>
  `${COUNT.format(n)} ${noun}${n === 1 ? "" : "s"}`;

/** "2 h 14 min", "14 min", "2 h"; under a minute, "1 min": something was there. */
export function durationWordsOf(ms: number) {
  const minutes = Math.max(1, Math.round(ms / MIN));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    ...(hours > 0 ? [`${hours} h`] : []),
    ...(rest > 0 ? [`${rest} min`] : []),
  ].join(" ");
}

const monthNameOf = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1] ?? "";

/** "Mar 2019". */
export function monthWordsOf(iso: string) {
  const { day } = wall(iso, zoneNow());
  return `${monthNameOf(day)} ${day.slice(0, 4)}`;
}

/** "9:05", without a leading zero. */
export const clockOf = (iso: string) =>
  wall(iso, zoneNow()).hms.slice(0, 5).replace(/^0/, "");

const weekdayOf = (day: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(
    new Date(`${day}T12:00:00Z`)
  );

const daysAgoOf = (iso: string, now: Date) =>
  Math.round(
    (Date.parse(wall(now.toISOString(), zoneNow()).day) -
      Date.parse(wall(iso, zoneNow()).day)) /
      DAY
  );

/** Which day an instant is on, from today: "Today", "Yesterday", "Tomorrow", "Saturday", "12 Dec", "12 Dec 2025". */
export function dayWordsOf(iso: string, now: Date) {
  const { day } = wall(iso, zoneNow());
  const today = wall(now.toISOString(), zoneNow()).day;
  if (day === today) {
    return "Today";
  }
  if (day === daysBefore(today, 1)) {
    return "Yesterday";
  }
  if (day === daysBefore(today, -1)) {
    return "Tomorrow";
  }
  const ago = daysAgoOf(iso, now);
  if (ago > 0 && ago < 7) {
    return weekdayOf(day);
  }
  const date = `${Number(day.slice(8))} ${monthNameOf(day)}`;
  return day.slice(0, 4) === today.slice(0, 4)
    ? date
    : `${date} ${day.slice(0, 4)}`;
}

/** "Today at 10:15", "Saturday at 9:05". */
export const momentOf = (iso: string, now: Date) =>
  `${dayWordsOf(iso, now)} at ${clockOf(iso)}`;

/** The same in the few words the map has room for: "Today at 10:15", "Yesterday", "3 days ago". */
export function shortMomentOf(iso: string, now: Date) {
  const day = dayWordsOf(iso, now);
  if (day === "Today") {
    return momentOf(iso, now);
  }
  const ago = daysAgoOf(iso, now);
  return ago > 1 ? `${ago} days ago` : day;
}

/** When something last came today, by the hour alone: "This hour", "Around 14:00". */
export function hourOf(iso: string, now: Date) {
  const hour = wall(iso, zoneNow()).hms.slice(0, 2);
  return hour === wall(now.toISOString(), zoneNow()).hms.slice(0, 2)
    ? "This hour"
    : `Around ${Number(hour)}:00`;
}

/** "$8.10"; a charge too small to show is never shown as nothing. */
export const moneyOf = (usd: number) =>
  usd > 0 && usd < 0.01 ? "Under $0.01" : `$${usd.toFixed(2)}`;

/** "A", "A and B", "A, B and C". */
export const listOf = (words: readonly string[]) =>
  words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const MAC = /\b(this|the|your) Mac\b/gi;
const COMPUTER = /\b(?:this|the|your) (?:Mac|PC|computer)\b/gi;

/** Words written for a Mac, on the computer they are read on: "this PC" for "this Mac", or a paired computer's name. */
export const onThisComputer = (
  words: string,
  computer: HostPlatform["computerWord"] | { named: string }
) =>
  typeof computer === "string"
    ? computer === "Mac"
      ? words
      : words.replace(MAC, `$1 ${computer}`)
    : words.replace(COMPUTER, computer.named);

/** A node with nothing to say yet: each builder names only what it has. */
export const overviewNodeOf = (
  own: Partial<OverviewNode> &
    Pick<
      OverviewNode,
      "group" | "health" | "icon" | "id" | "line" | "name" | "status"
    >
): OverviewNode => ({
  about: "",
  accounts: [],
  action: null,
  arrived: 0,
  controls: [],
  facts: [],
  privacy: null,
  recent: [],
  recentTitle: null,
  ...own,
});

/** `node` in the words of the computer it is read on. */
export const nodeOnThisComputer = (
  node: OverviewNode,
  computer: HostPlatform["computerWord"] | { named: string }
): OverviewNode => ({
  ...node,
  about: onThisComputer(node.about, computer),
  privacy:
    node.privacy === null ? null : onThisComputer(node.privacy, computer),
  status: onThisComputer(node.status, computer),
});

/** Rewrites an overview's visible strings to name the paired computer instead of "this Mac" / "this PC". */
export function overviewForPairedComputer(
  overview: Overview,
  named: string
): Overview {
  const target = { named };
  const say = (words: string) => onThisComputer(words, target);
  const rewriteNode = (node: OverviewNode): OverviewNode => ({
    ...nodeOnThisComputer(node, target),
    controls: node.controls.map((control) => ({
      ...control,
      choices: control.choices.map((choice) => ({
        ...choice,
        confirm:
          choice.confirm === null
            ? null
            : {
                ...choice.confirm,
                title: say(choice.confirm.title),
                words: say(choice.confirm.words),
              },
        label: say(choice.label),
      })),
      detail: control.detail === null ? null : say(control.detail),
      label: say(control.label),
    })),
    facts: node.facts.map((fact) => ({
      ...fact,
      value: say(fact.value),
    })),
    line: say(node.line),
    name: say(node.name),
    recent: node.recent.map((item) => ({
      ...item,
      words: say(item.words),
    })),
  });
  return {
    ...overview,
    computer: rewriteNode(overview.computer),
    detail: say(overview.detail),
    headline: say(overview.headline),
    life: overview.life.map(rewriteNode),
    sources: overview.sources.map(rewriteNode),
  };
}

/** Rewrites an activity page's visible strings to name the paired computer. */
export function activityPageForPairedComputer(
  page: ActivityPage,
  named: string
): ActivityPage {
  const target = { named };
  return {
    ...page,
    lines: page.lines.map((line) => ({
      ...line,
      detail: line.detail === null ? null : onThisComputer(line.detail, target),
      words: onThisComputer(line.words, target),
    })),
  };
}

const ADDRESS = /[^\s@<>()"“”]+@[^\s@<>()"“”]+\.[a-z]{2,}/gi;
const LONG_NUMBER = /#?\+?\d(?:[\s().\-/]?\d){7,}/g;
const DATE = /^\d{4}-\d\d-\d\d/;
/** An order's or a ticket's number ("#200012345"): nobody's phone. */
const ORDER_NUMBER = /^#\d/;
const FILE_PATH =
  /(?:~|\b[A-Z]:|(?<![\w/:.]))[/\\](?:[^\s/\\]+[/\\])+[^\s/\\]*/g;
/** Life's ids and refs (`mat_…`, `unit_…`, `person:…`) and the networks' own (`…@s.whatsapp.net`, `!room:server`). */
const REF =
  /\b(?:[a-z]{2,10}_(?=[0-9a-z]*\d)[0-9a-z]{8,}|(?:person|project|area|unit|act|unknown):[\w.-]+)|![\w-]+:[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{12,}\b/gi;

/** A title, a question or a name as one worded line shows it: no address, phone number, path or id someone typed in it. */
export const withoutDetails = (words: string) =>
  words
    .replace(FILE_PATH, "a file")
    .replace(ADDRESS, "an address")
    .replace(LONG_NUMBER, (n) =>
      DATE.test(n) || ORDER_NUMBER.test(n) ? n : "a number"
    )
    .replace(REF, "…")
    .replaceAll(/\s+/g, " ")
    .trim();
