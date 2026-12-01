import { DAY, SECOND } from "../core/clock";
import { openReadOnly } from "../core/sqlite";
import { ARCHIVE, archiveDb, LATEST_VERSIONS, readArchived } from "./archived";
import { asReadOf } from "./bridged";
import { readHomeserverRooms } from "./matrix";
import { lineCallOf } from "./networks";

const NOTICE = "type like '%notice%'";
/** Upper bound on a LINE call's length so desk polls never scan unbounded history. */
const MAX_LINE_CALL = 2 * DAY;

/** LINE stores the start and length together. Scan bounded notice bodies for hangups, then read identities in those chats. */
export function readEndedLineCalls(since: Date, through: Date) {
  const contextStart = since.getTime() - DAY;
  const scanFrom = new Date(since.getTime() - MAX_LINE_CALL).toISOString();
  let earliest = contextStart;
  const db = openReadOnly(archiveDb("line"));
  const chats = new Set<string>();
  const versions: number[] = [];
  try {
    const notices = db.query<
      { at: string; chat: string; text: string; version: number },
      [string, string]
    >(
      `select m.rowid as version, m.at, m.chat, m.text from messages m where ${NOTICE} and m.at between ?1 and ?2`
    );
    for (const row of notices.iterate(scanFrom, through.toISOString())) {
      const call = lineCallOf(row.text);
      if (!call?.seconds) {
        continue;
      }
      const start = Date.parse(row.at);
      const end = start + call.seconds * SECOND;
      if (end >= since.getTime() && end <= through.getTime()) {
        earliest = Math.min(earliest, start);
        chats.add(row.chat);
        versions.push(row.version);
      }
    }
  } finally {
    db.close();
  }
  if (!versions.length) {
    return [];
  }
  // Latest-version and cutover rules apply to the call itself as well as to its usual eight days of sender context.
  const rows = `${LATEST_VERSIONS}
    and m.rowid in (select value from json_each(?2)
      union all select rowid from messages where chat in (select value from json_each(?3))
        and at between ?4 and ?5)
    and ${asReadOf(readHomeserverRooms())}`;
  return readArchived(
    "line",
    `select id, chat, chatName, sender, fromMe, at, deleted,
       case when ${NOTICE} then text else '' end as text from (${rows})`,
    new Date(earliest),
    ARCHIVE,
    (sender) => sender,
    (r) => ({ files: [], phoneCall: lineCallOf(r.text) }),
    undefined,
    [
      JSON.stringify(versions),
      JSON.stringify([...chats]),
      new Date(contextStart).toISOString(),
      through.toISOString(),
    ]
  );
}
