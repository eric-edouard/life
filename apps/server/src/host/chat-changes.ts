import { join } from "node:path";
import { LIFE_STATE_DIR } from "../core/paths";
import { withMissingTablesEmpty, withReadOnlyDb } from "../sources/chat-reads";
import {
  NETWORK_REACH_TABLE,
  type NetworkReach,
  readStoredNetworkReach,
} from "./network-reach";

// Chat changes (glossary): `chat-sync`'s one file, the bounded log of `chat.changed` facts, typing, in-place
// fingerprints, network reach and its cursors. `chat-sync` writes it; the gateway only reads it, here.

export const CHAT_CHANGES = join(LIFE_STATE_DIR, "chat-changes.sqlite");

/** Its tables. `changes`: one `chat.changed` fact per row, `chat` its chat ref, `changes` a JSON list of what moved. */
export const CHAT_CHANGES_SCHEMA = `create table if not exists changes (seq integer primary key autoincrement,
  at text not null, chat text, source text, changes text not null, typing text, newest text, readThrough text);
create table if not exists typing (chat text primary key, names text not null, until text not null);
create table if not exists in_place (source text, chat text, fingerprint text not null, primary key (source, chat));
${NETWORK_REACH_TABLE};
create table if not exists cursors (source text primary key, cursor text not null)`;

/** What `chat-sync` recorded that the chat list folds: its newest fact past typing, the chats moved since, each network's reach. */
export interface SyncState {
  moved: { chat: string; source: string }[];
  reach: Map<string, NetworkReach>;
  seq: number;
}

const TYPING_ONLY = JSON.stringify(["typing"]);

/**
 * The facts past `after` that are not typing (receipts, in-place unread, reactions: what moves a row), the newest one's
 * `seq`, and each of `sources`' network reach (ok before `chat-sync` wrote one). Nothing while the file is absent.
 */
export function readSyncState(
  after: number,
  sources: readonly string[],
  path = CHAT_CHANGES
): SyncState {
  const none: SyncState = {
    moved: [],
    reach: new Map(sources.map((s) => [s, { state: "ok" }])),
    seq: 0,
  };
  return withReadOnlyDb(
    path,
    (db) => {
      withMissingTablesEmpty(db, CHAT_CHANGES_SCHEMA);
      const rows = db
        .query<{ chat: string; seq: number; source: string }, [number, string]>(
          "select seq, chat, source from changes where seq > ? and changes <> ? and chat is not null order by seq"
        )
        .all(after, TYPING_ONLY);
      const newest =
        db
          .query<{ seq: number | null }, [string]>(
            "select max(seq) as seq from changes where changes <> ?"
          )
          .get(TYPING_ONLY)?.seq ?? 0;
      return {
        moved: rows.map(({ chat, source }) => ({ chat, source })),
        reach: readStoredNetworkReach(db, sources),
        seq: newest,
      };
    },
    none
  );
}
