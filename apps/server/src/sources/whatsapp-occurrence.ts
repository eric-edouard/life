import { PHONE_WRITTEN } from "./contacts";
import { SAME_WITHIN } from "./instagram-export";

export const phoneOf = (jid: string) =>
  jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : undefined;

/** The phone behind a phone JID or a number written on an export. Group JIDs and display names carry no phone. */
export function whatsappPhoneDigits(name?: string | null) {
  const phone = name && (phoneOf(name) ?? name);
  return phone && PHONE_WRITTEN.test(phone)
    ? phone.replace(/\D/g, "")
    : undefined;
}

interface WhatsappAuthor {
  fromMe: boolean | number;
  sender: string | null;
  senderName: string | null;
}

/** Compare an export author with the live row. An opaque handle gives no evidence either way. */
export function whatsappSenderMatch(line: WhatsappAuthor, row: WhatsappAuthor) {
  if (Boolean(line.fromMe) !== Boolean(row.fromMe)) {
    return false;
  }
  if (line.fromMe) {
    return true;
  }
  const name = line.senderName?.trim().toLowerCase();
  const phone = whatsappPhoneDigits(line.sender);
  const other = whatsappPhoneDigits(row.sender);
  if (phone && other) {
    return phone === other;
  }
  if (row.senderName && name) {
    return name === row.senderName.trim().toLowerCase();
  }
  return row.sender && name === row.sender.trim().toLowerCase()
    ? true
    : undefined;
}

export const whatsappSecondOf = (ms: number) => Math.floor(ms / 1000);
/** Native text and links carry message words; a media caption alone cannot identify its recording. */
export const WHATSAPP_TEXT_TYPES = "(0, 7)";
export const WHATSAPP_OMISSION =
  /^(?:<media omitted>|(?:image|video|audio|sticker|document|gif|contact card|media) omitted)$/i;

/** The other speakers an export actually names, treating phone formatting as the same speaker. */
export function whatsappParticipants(
  lines: Iterable<Pick<WhatsappAuthor, "fromMe" | "senderName">>
) {
  const names = new Set<string>();
  for (const { fromMe, senderName } of lines) {
    if (!fromMe && senderName) {
      names.add(
        whatsappPhoneDigits(senderName) ?? senderName.trim().toLowerCase()
      );
    }
  }
  return names;
}

/** A group or a conflicting written participant phone rules out a direct chat. */
export function acceptsWhatsappDirect(
  phone: string | undefined,
  participants: Set<string>
) {
  if (participants.size > 1) {
    return false;
  }
  const other = whatsappPhoneDigits(participants.values().next().value);
  return !(phone && other) || phone === other;
}

export interface ArchivedMessage {
  at: string;
  chat: string;
  chatName: string | null;
  citedText?: string;
  fromMe: number;
  id: string;
  sender: string | null;
  senderName: string | null;
  text: string;
}

/** Generic omissions are only comparable verbatim between exports of an independently verified chat. */
function sayingOf(
  m: Pick<ArchivedMessage, "at" | "text" | "senderName"> & {
    fromMe: number | boolean;
  }
) {
  const words = [Number(m.fromMe), m.text];
  return JSON.stringify(
    WHATSAPP_OMISSION.test(m.text) ? [...words, m.at, m.senderName] : words
  );
}

/** One message of an export, as the archive's row says it. */
export interface ExportedMessage {
  at: string;
  fromMe: boolean;
  minuteOnly: boolean;
  sender: string;
  senderName: string;
  text: string;
}

/** An archived :00 can have lost its written precision. Its possible interval then includes both readings. */
export function timedLines(
  messages: (Omit<ExportedMessage, "minuteOnly"> & {
    minuteOnly: boolean | undefined;
  })[]
) {
  const counts = new Map<string, number>();
  function next(key: string) {
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return occurrence;
  }
  return messages.map((m, index) => {
    const words = [m.senderName, m.fromMe, m.text];
    const key = JSON.stringify([m.at, m.minuteOnly, ...words]);
    const minuteKey = JSON.stringify([m.at.slice(0, 16), ...words]);
    const ms = Date.parse(m.at);
    return {
      ...m,
      first: m.minuteOnly ? ms : ms - SAME_WITHIN,
      index,
      key,
      last: ms + (m.minuteOnly === false ? SAME_WITHIN : 59_999),
      minuteKey,
      minuteOccurrence: next(minuteKey),
      ms,
      occurrence: next(key),
    };
  });
}

export type Line = ReturnType<typeof timedLines>[number];
export type Candidate = ArchivedMessage & {
  ms: number;
  original?: Line;
  copy?: string;
  index: number;
  unreadable: boolean;
};

const minuteOf = (ms: number) => Math.floor(ms / 60_000) * 60_000;
export const earliestCandidate = (m: Line) => Math.min(m.first, minuteOf(m.ms));

export function candidateOf(
  row: ArchivedMessage,
  readCopy: ReadCopy,
  retry: Set<string>
): Candidate {
  const [copy, , number] = row.id.startsWith("export:")
    ? row.id.slice(7).split("/")
    : [];
  const index = Number(number) - 1;
  const original = copy ? readCopy(copy)?.lines[index] : undefined;
  return {
    ...row,
    copy,
    index,
    ms: Date.parse(row.at),
    original,
    unreadable: !!copy && !original && retry.has(copy),
  };
}

/** Rows come from SQLite in time order. Only visit repetitions within the line's actual precision. */
function* candidatesIn(rows: Candidate[], m: Line) {
  let lo = 0;
  let hi = rows.length;
  const first = earliestCandidate(m);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((rows[mid] as Candidate).ms < first) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (let i = lo; i < rows.length; i += 1) {
    const row = rows[i] as Candidate;
    if (row.ms > m.last) {
      break;
    }
    yield row;
  }
}

export interface Pair {
  lines: Line[];
  occurrence?: number;
  rank: number;
  row: Candidate;
}

/** All versions share one ID. Tied versions may identify the same group, but never two different speakers or texts. */
export function bestClaim(versions: Pair[]) {
  // A retained citation identifies the original wording when the incoming copy contains two different versions.
  const cited = versions.filter((p) => p.row.text === p.row.citedText);
  const options = cited.length ? cited : versions;
  const rank = options.reduce((lowest, p) => Math.min(lowest, p.rank), 4);
  const best = options.filter((p) => p.rank === rank);
  const first = best[0] as Pair;
  return best.every((p) => p.lines === first.lines) ? [first] : [];
}

function matchRank(line: Line, row: Candidate) {
  const sender = whatsappSenderMatch(line, row);
  if (sender === false) {
    return;
  }
  const sameMinute = minuteOf(line.ms) === row.ms;
  const minuteOnly = row.original?.minuteOnly || (row.unreadable && sameMinute);
  if (minuteOnly ? !sameMinute : row.ms < line.first) {
    return;
  }
  const exact =
    !(minuteOnly || line.minuteOnly) &&
    whatsappSecondOf(line.ms) === whatsappSecondOf(row.ms);
  return (sender ? 0 : 2) + (exact ? 0 : 1);
}

export function pairsOf(lines: Line[], held: Candidate[]) {
  const groups = Map.groupBy(lines, (m) => m.key);
  const minutes = Map.groupBy(lines, (m) => m.minuteKey);
  const bySaying = Map.groupBy(
    held.filter((m) => !WHATSAPP_OMISSION.test(m.text) || m.copy),
    sayingOf
  );
  const pairs: Pair[] = [];
  for (const group of groups.values()) {
    const m = group[0] as Line;
    for (const row of candidatesIn(bySaying.get(sayingOf(m)) ?? [], m)) {
      const rank = matchRank(m, row);
      if (rank === undefined) {
        continue;
      }
      const old = row.original;
      let occurrence = old?.key === m.key ? old.occurrence : undefined;
      if (
        old &&
        old.minuteKey === m.minuteKey &&
        old.minuteOnly !== m.minuteOnly
      ) {
        // A finer clock distinguishes identical words inside the minute. Their order in each original still holds.
        const target = minutes.get(m.minuteKey)?.[old.minuteOccurrence];
        if (target?.key !== m.key) {
          continue;
        }
        ({ occurrence } = target);
      }
      pairs.push({ lines: group, occurrence, rank, row });
    }
  }
  return pairs;
}

export interface ParsedCopy {
  chatName: string | null;
  lines: Line[];
}

export type ReadCopy = (id: string) => ParsedCopy | undefined;

/** Use the original line's occurrence when known. The app's unnumbered rows take the earliest available slots. */
export function coveredLines(claims: Pair[]) {
  const covered = new Map<Line, Candidate>();
  for (const [group, matches] of Map.groupBy(claims, (p) => p.lines)) {
    const unplaced = matches.filter(({ row, occurrence }) => {
      if (occurrence === undefined) {
        return true;
      }
      const line = group[occurrence];
      if (line) {
        covered.set(line, row);
      }
      return false;
    });
    const remaining = group.filter((m) => !covered.has(m));
    let next = 0;
    for (const rank of [0, 1, 2, 3]) {
      const ranked = unplaced.filter((p) => p.rank === rank);
      const slots = remaining.length - next;
      // Interchangeable live IDs still cover the available lines. Different tied instants cannot supply a unique anchor.
      if (
        ranked.length > slots &&
        ranked.some(
          (p) =>
            whatsappSecondOf(p.row.ms) !==
            whatsappSecondOf((ranked[0] as Pair).row.ms)
        )
      ) {
        break;
      }
      for (const { row } of ranked.slice(0, slots)) {
        covered.set(remaining[next] as Line, row);
        next += 1;
      }
    }
  }
  return covered;
}
