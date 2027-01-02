import { HOUR, iso, SECOND } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import {
  ARCHIVE,
  newestArchived,
  openArchiveReadOnly,
} from "../archive/archived";
import {
  handleKey,
  readContacts,
  writtenContactKeyOf,
} from "../contacts/contacts";
import type { Descriptor, MessageAt, Newest } from "../shared/contract";
import { MAX_CALL } from "../shared/source-windows";
import { Call, copyPhone, hasCopiedPhone } from "./phone-copy";

/** Explicit remote participant sets name groups; a group UUID alone says nothing about who joined. */
export const isPhoneGroup = (chat: string) => chat.startsWith("group:");

/** Call-only chats, read from the latest archived version, with raw handles for the existing people resolver. */
export function readPhone(
  since: Date,
  before?: Date,
  { dir = ARCHIVE, contacts = readContacts() } = {}
): SourceEvent[] {
  return readCalls(since, before, dir, contacts, "start");
}

/** End window, including both bounds, for recovery after a late recording arrives (calls up to two days long). */
export function readEndedPhoneCalls(
  since: Date,
  through: Date,
  dir = ARCHIVE,
  contacts = readContacts()
) {
  return readCalls(since, through, dir, contacts, "end");
}

function readCalls(
  since: Date,
  before: Date | undefined,
  dir: string,
  contacts: Map<string, string>,
  by: "start" | "end"
): SourceEvent[] {
  const db = openArchiveReadOnly("phone", dir);
  try {
    const sql =
      by === "start"
        ? `with touched as materialized (
            select distinct +id as id from calls where at >= ?1 and (?2 is null or at < ?2)
          ),
          ranked as (
            select c.at, c.id, c.payload, json_extract(c.payload, '$.duration') as duration,
              row_number() over (partition by c.id order by c.rowid desc) as n
            from touched t cross join calls c on c.id = t.id
          )
          select at, duration, payload, case when duration > 0 then max(1, round(duration))
            when duration = 0 and json_extract(payload, '$.answered') = 0 then 0 end as seconds
          from ranked
          where n = 1 and at >= ?1 and (?2 is null or at < ?2)
          order by at, id`
        : `with touched as materialized (
            select distinct +id as id from calls where at between ?3 and ?2
          ),
          ranked as (
            select c.at, c.id, c.payload, json_extract(c.payload, '$.duration') as duration,
              row_number() over (partition by c.id order by c.rowid desc) as n
            from touched t cross join calls c on c.id = t.id
          )
          select at, duration, payload, case when duration > 0 then max(1, round(duration))
            when duration = 0 and json_extract(payload, '$.answered') = 0 then 0 end as seconds
          from ranked
          where n = 1 and duration > 0
            and strftime('%Y-%m-%dT%H:%M:%fZ', at, duration || ' seconds') between ?1 and ?2
          order by at, id`;
    return db
      .query<
        {
          at: string;
          duration: number | null;
          payload: string;
          seconds: number | null;
        },
        [string, string | null, ...string[]]
      >(sql)
      .all(
        since.toISOString(),
        before?.toISOString() ?? null,
        ...(by === "end"
          ? [new Date(since.getTime() - MAX_CALL).toISOString()]
          : [])
      )
      .map((r) => {
        const c = Call.parse(JSON.parse(r.payload));
        const handles = c.participants.length
          ? c.participants
          : [c.address].filter((h): h is string => Boolean(h));
        const chat =
          handles.length > 1
            ? `group:${JSON.stringify(handles)}`
            : handles[0] !== undefined && handles[0] !== ""
              ? handles[0]
              : `unknown:${c.id}`;
        const exactUntil =
          r.duration !== null && r.duration > 0
            ? iso(Date.parse(r.at) + Math.round(r.duration * SECOND))
            : undefined;
        return {
          at: r.at,
          chat,
          chatName:
            handles.map((h) => contacts.get(handleKey(h)) ?? h).join(", ") ||
            undefined,
          fromMe: c.fromMe === 1,
          id: `phone:${chat}/${c.id}`,
          phoneCall: {
            ...(r.seconds === null ? {} : { seconds: r.seconds }),
            ...(exactUntil !== undefined && exactUntil > r.at
              ? { until: exactUntil }
              : {}),
            video: c.type === 8,
          },
          sender: c.fromMe === 1 ? "me" : (handles[0] ?? "unknown"),
          source: "phone",
          text: "",
        };
      });
  } finally {
    db.close();
  }
}

/**
 * The 1:1 calls in `[since, before)` whose other party's contact key is one of `keys` (`callsWith`): raw, as `read`
 * gives them; the host applies deletions and merges them into that contact's chat page.
 */
export function readPhoneCallsWith(
  keys: string[],
  since: Date,
  before: Date,
  options: Parameters<typeof readPhone>[2] = {}
) {
  const wanted = new Set(keys);
  return readPhone(since, before, options).filter((call) => {
    const key = isPhoneGroup(call.chat)
      ? undefined
      : writtenContactKeyOf(call.chat, true);
    return key !== undefined && wanted.has(key);
  });
}

export const newestPhone = (dir = ARCHIVE): Newest =>
  newestArchived("phone", "select max(at) as at from calls", dir);

/** When the call `readPhone` gives as `id` was made, its versions' first and last instants; none when the archive has no such call. */
export function readPhoneCallAt(
  id: string,
  dir = ARCHIVE
): MessageAt | undefined {
  const db = openArchiveReadOnly("phone", dir);
  try {
    // Grouped, so an absent call gives no row.
    const at = db
      .query<MessageAt, [string]>(
        "select min(at) as first, max(at) as last from calls where id = ? group by id"
      )
      .get(id.slice(id.lastIndexOf("/") + 1));
    return at ?? undefined;
  } finally {
    db.close();
  }
}

export const phoneSource: Descriptor = {
  callsWith: (keys, since, before) => readPhoneCallsWith(keys, since, before),
  capturesOnItsOwn: true,
  group: isPhoneGroup,
  hasPhoneHandles: true,
  integration: {
    privacy:
      "Read on this computer from the Phone app's store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer: "Ana called you on Sunday at 9pm, for 12 minutes.",
      ask: "When did I last talk to Ana?",
    },
  },
  kind: "chat",
  label: "Phone & FaceTime",
  onMap: {
    about: "Who you called and for how long. Never what was said.",
    group: 2,
    name: "Calls",
    noun: "call",
    order: 2,
  },
  activity: { name: "your calls" },
  macOnly: true,
  messageAt: (id) => readPhoneCallAt(id),
  name: "phone",
  newest: newestPhone,
  read: readPhone,
  readEnded: (since, through) => readEndedPhoneCalls(since, through),
  silentAfter: 72 * HOUR,
  store: {
    copies: "calls",
    copy: () => ({ chatRows: 0, messages: copyPhone() }),
    hasFirstCopy: () => hasCopiedPhone(),
  },
};
