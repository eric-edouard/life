import { join } from "node:path";
import { z } from "zod";
import { clock, HOUR, iso, SECOND } from "../core/clock";
import { keptOver } from "../core/files";
import { APP_DATA } from "../core/platform";
import { openReadOnly, readStoreStamp } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveDb,
  insertAll,
  newestArchived,
  openArchive,
} from "./archived";
import {
  contactStoresStampOf,
  handleKey,
  readContacts,
  writtenContactKeyOf,
} from "./contacts";
import type { Descriptor } from "./contract";
import { fromAppleS } from "./imessage";

export const PHONE = join(APP_DATA, "CallHistoryDB/CallHistory.storedata");

const Call = z
  .object({
    address: z.string().nullable(),
    answered: z.number().nullable(),
    at: z.number(),
    duration: z.number().nonnegative().nullable(),
    fromMe: z.number(),
    id: z.string().min(1),
    participants: z.array(z.string()),
    provider: z.enum(["com.apple.Telephony", "com.apple.FaceTime"]),
    type: z.number(),
  })
  .strict();

/** The existing phone-call archive, initialized with its one schema. */
export const openPhone = (dir: string) =>
  openArchive(
    dir,
    "phone",
    `create table if not exists calls (
      id text not null, at text not null, payload text not null, seenAt text not null);
      create index if not exists calls_id on calls (id)`
  );

/** Copies every call still present, including updates and late syncs; Apple's deletions never delete a copy. */
export function copyPhone(source = PHONE, dir = ARCHIVE, now = clock()) {
  const db = openReadOnly(source);
  try {
    const rows = db
      .query<
        Omit<z.infer<typeof Call>, "participants"> & { participants: string },
        []
      >(`
      select c.ZUNIQUE_ID as id, c.ZDATE as at, c.ZADDRESS as address,
        c.ZORIGINATED as fromMe, c.ZANSWERED as answered, c.ZDURATION as duration,
        c.ZCALLTYPE as type, c.ZSERVICE_PROVIDER as provider,
        (select json_group_array(value) from (
          select distinct h.ZVALUE as value from Z_2REMOTEPARTICIPANTHANDLES p
          join ZHANDLE h on h.Z_PK = p.Z_4REMOTEPARTICIPANTHANDLES
          where p.Z_2REMOTEPARTICIPANTCALLS = c.Z_PK and h.ZVALUE <> '' order by h.ZVALUE
        )) as participants
      from ZCALLRECORD c where c.ZSERVICE_PROVIDER in (${Call.shape.provider.options.map((provider) => `'${provider}'`).join(", ")})
    `)
      .all()
      .map((r) =>
        Call.parse({ ...r, participants: JSON.parse(r.participants) })
      );
    const archive = openPhone(dir);
    try {
      return insertAll(
        archive,
        `insert into calls (id, at, payload, seenAt) select ?, ?, ?, ?
         where ? is not (select payload from calls where id = ? order by rowid desc limit 1)`,
        rows.map((r) => [
          r.id,
          fromAppleS(r.at).toISOString(),
          JSON.stringify(r),
          now.toISOString(),
          JSON.stringify(r),
          r.id,
        ])
      );
    } finally {
      archive.close();
    }
  } finally {
    db.close();
  }
}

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

/** End window, including both bounds, for recovery after a late recording arrives. */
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
  const db = openReadOnly(archiveDb("phone", dir));
  try {
    const window =
      by === "start"
        ? "at >= ?1 and (?2 is null or at < ?2)"
        : "duration > 0 and strftime('%Y-%m-%dT%H:%M:%fZ', at, duration || ' seconds') between ?1 and ?2";
    return db
      .query<
        {
          at: string;
          duration: number | null;
          payload: string;
          seconds: number | null;
        },
        [string, string | null]
      >(`
      select at, duration, payload, case when duration > 0 then max(1, round(duration))
        when duration = 0 and json_extract(payload, '$.answered') = 0 then 0 end as seconds
      from (select rowid as version, at, id, payload, json_extract(payload, '$.duration') as duration from calls) c
      where ${window} and version = (select max(rowid) from calls x where x.id = c.id)
      order by at, id
    `)
      .all(since.toISOString(), before?.toISOString() ?? null)
      .map((r) => {
        const c = Call.parse(JSON.parse(r.payload));
        const handles = c.participants.length
          ? c.participants
          : [c.address].filter((h): h is string => Boolean(h));
        const chat =
          handles.length > 1
            ? `group:${JSON.stringify(handles)}`
            : handles[0] || `unknown:${c.id}`;
        const exactUntil =
          r.duration && r.duration > 0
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
            ...(exactUntil && exactUntil > r.at ? { until: exactUntil } : {}),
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

const callsByContact = keptOver(
  (dir: string) =>
    `${readStoreStamp(archiveDb("phone", dir))}\n${contactStoresStampOf()}`,
  (dir: string) => {
    const byContact = new Map<string, SourceEvent[]>();
    for (const call of readPhone(new Date(0), undefined, { dir })) {
      if (isPhoneGroup(call.chat)) {
        continue;
      }
      const key = writtenContactKeyOf(call.chat, true);
      if (!key) {
        continue;
      }
      const calls = byContact.get(key) ?? [];
      calls.push(call);
      byContact.set(key, calls);
    }
    return byContact;
  }
);

const callBoundOf = (calls: SourceEvent[], at: number) => {
  let lo = 0;
  let hi = calls.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (Date.parse(calls[mid]?.at ?? "") < at) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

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
  if (!options.contacts) {
    const byContact = callsByContact(options.dir ?? ARCHIVE);
    return [...new Set(keys)]
      .flatMap((key) => {
        const calls = byContact.get(key) ?? [];
        return calls.slice(
          callBoundOf(calls, since.getTime()),
          callBoundOf(calls, before.getTime())
        );
      })
      .sort(
        (a, b) =>
          Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id)
      );
  }
  const wanted = new Set(keys);
  return readPhone(since, before, options).filter((call) => {
    const key = isPhoneGroup(call.chat)
      ? undefined
      : writtenContactKeyOf(call.chat, true);
    return key !== undefined && wanted.has(key);
  });
}

export const newestPhone = () =>
  newestArchived("phone", "select at from calls order by at desc limit 1");

export const phoneSource: Descriptor = {
  callsWith: (keys, since, before) => readPhoneCallsWith(keys, since, before),
  capturesOnItsOwn: true,
  chatDays: 7,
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
  macOnly: true,
  name: "phone",
  newest: newestPhone,
  read: readPhone,
  readEnded: (since, through) => readEndedPhoneCalls(since, through),
  silentAfter: 72 * HOUR,
  store: {
    copies: "calls",
    copy: () => ({ chatRows: 0, messages: copyPhone() }),
  },
};
