// `bun scripts/bench/bench-messaging.ts [--runs n] [--q <words>] [--triple]`: the Messaging reads' budgets (chats-tab spec §3.1),
// timed on his data through the connector's own tools. Run it on a copy only (`sqlite3 .backup` of the archive, chat.db
// and ChatStorage, with `HOME`, `LIFE_STATE_DIR`, `LIFE_MACHINE_DIR` and `LIFE_OWNER_DATA_DIR` pointed at it), never in
// the gate. `--triple` first triples the copy's messages (10 years ≈ 3× today) and fills its search index; without it the
// reads are read-only. Prints timings and sizes, never a word or a name; exits 1 on a missed budget.
// The `chat.changed` latencies are a live watch (§13), not timed here.

import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { clock, DAY, MIN } from "@life/server/src/core/clock";
import { LIFE_STATE_DIR, real } from "@life/server/src/core/paths";
import {
  isAppArchive,
  isAppState,
  isOwnLife,
} from "@life/server/src/core/platform";
import { exec } from "@life/server/src/core/proc";
import { openWritable } from "@life/server/src/core/sqlite";
import type { Caller } from "@life/server/src/host/connector/tool-call";
import type { LifeServer } from "@life/server/src/host/http/mcp-tool-format";
import { lifeServerOf } from "@life/server/src/host/http/mcp-tool-format";
import { messagingToolsOf } from "@life/server/src/host/http/tools/messaging-tools";
import { readSyncState } from "@life/server/src/host/messaging/chat-changes";
import { chatReadDepsNow } from "@life/server/src/host/messaging/chat-fold";
import { deletionsNow } from "@life/server/src/memory/corrections/corrections";
import { indexChatsOnce } from "@life/server/src/memory/search/chat-search-index";
import { enabledSources } from "@life/server/src/memory/units/sources";
import { ARCHIVE, archiveDb } from "@life/server/src/sources/archive/archived";
import { DB } from "@life/server/src/sources/imessage/imessage";
import { WHATSAPP } from "@life/server/src/sources/whatsapp/whatsapp-lids";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";

const { values } = parseScriptArgs({
  options: {
    q: { default: "ok", type: "string" },
    runs: { default: "20", type: "string" },
    triple: { default: false, type: "boolean" },
  },
});
const RUNS = Number(values.runs);
const missed: string[] = [];

const p95 = (ms: number[]) =>
  [...ms].sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1] ?? 0;

/** Times `run` once cold then `RUNS` times warm, against `warm` (and `cold`) ms; returns its last answer. */
async function timed<T>(
  label: string,
  run: () => Promise<T> | T,
  warm: number,
  cold?: number
) {
  let t = performance.now();
  let answer = await run();
  const first = performance.now() - t;
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    t = performance.now();
    answer = await run();
    ms.push(performance.now() - t);
  }
  const p = p95(ms);
  const isOver = p > warm || (cold !== undefined && first > cold);
  if (isOver) {
    missed.push(label);
  }
  process.stdout.write(
    `${isOver ? "MISS" : "ok  "} ${label}: cold ${first.toFixed(1)} ms${cold !== undefined && cold !== 0 ? ` (≤ ${cold})` : ""}, p95 ${p.toFixed(1)} ms (≤ ${warm})\n`
  );
  return answer;
}

function sized(label: string, answer: unknown, maxKb: number) {
  const kb = JSON.stringify(answer).length / 1024;
  if (kb > maxKb) {
    missed.push(label);
  }
  process.stdout.write(
    `${kb > maxKb ? "MISS" : "ok  "} ${label}: ${kb.toFixed(1)} KB (≤ ${maxKb})\n`
  );
}

/** Adds two copies of `table`'s rows matching `where`, each column `set` names rewritten for copy `k` (1, 2). */
function addTwoCopies(
  db: Database,
  table: string,
  where: string,
  set: Record<string, (k: number) => string>
) {
  const cols = db
    .query<{ name: string }, [string]>("select name from pragma_table_info(?)")
    .all(table)
    .map((c) => c.name);
  for (const k of [1, 2]) {
    db.run(
      `insert into "${table}" (${cols.map((c) => `"${c}"`).join(", ")})
       select ${cols.map((c) => set[c]?.(k) ?? `"${c}"`).join(", ")} from "${table}" where ${where}`
    );
  }
}

/** Triples one store's messages in one transaction, its triggers dropped first (chat.db's call functions only Messages has). */
function tripleStore(file: string, run: (db: Database) => void) {
  if (!existsSync(file)) {
    return;
  }
  const db = openWritable(file);
  try {
    db.transaction(() => {
      for (const { name } of db
        .query<{ name: string }, []>(
          "select name from sqlite_master where type = 'trigger'"
        )
        .all()) {
        db.run(`drop trigger "${name}"`);
      }
      run(db);
    })();
  } finally {
    db.close();
  }
  process.stdout.write(`tripled ${file.slice(file.lastIndexOf("/") + 1)}\n`);
}

const maxOf = (db: Database, sql: string) =>
  db.query<{ n: number | null }, []>(sql).get()?.n ?? 0;

const WHITESPACE = /\s/u;
// The account's real home from the directory service by uid (Bun's `userInfo` follows HOME and USER), compared by
// realpath: a trailing slash, `//` or a symlink in HOME can't slip his own Messages or WhatsApp store past the guard.
const ownHome = async () => {
  const out = await exec([
    "/usr/bin/dscl",
    ".",
    "-search",
    "/Users",
    "UniqueID",
    String(process.getuid?.()),
  ]);
  const [name] = out.stdout.split(WHITESPACE);
  const home = (
    await exec([
      "/usr/bin/dscl",
      ".",
      "-read",
      `/Users/${name}`,
      "NFSHomeDirectory",
    ])
  ).stdout
    .replace("NFSHomeDirectory:", "")
    .trim();
  if (!(name !== undefined && name !== "" && home.startsWith("/"))) {
    throw new Error("--triple can't read this account's home: refusing");
  }
  return home;
};
const isInLibraryOf = (home: string) => (p: string) =>
  `${real(resolve(p))}${sep}`.startsWith(
    `${real(join(home, "Library"))}${sep}`
  );

/**
 * History tripled (§3.1: 10 years ≈ 600k messages, 3× today): each messaging store's messages copied twice under new
 * ids, in the same chats at the same times, then the copy's search index filled. Refuses anything but a copy.
 */
async function tripleCopy() {
  if (
    isOwnLife() ||
    isAppArchive(ARCHIVE) ||
    isAppState(LIFE_STATE_DIR) ||
    [DB, WHATSAPP].some(isInLibraryOf(await ownHome()))
  ) {
    throw new Error(
      "--triple writes its stores: point HOME, LIFE_STATE_DIR, LIFE_MACHINE_DIR and LIFE_OWNER_DATA_DIR at a copy"
    );
  }
  tripleStore(DB, (db) => {
    const n = maxOf(db, "select max(ROWID) as n from message");
    addTwoCopies(db, "message", `ROWID <= ${n}`, {
      guid: (k) => `guid || '~${k}'`,
      ROWID: (k) => `ROWID + ${k * n}`,
    });
    addTwoCopies(db, "chat_message_join", `message_id <= ${n}`, {
      message_id: (k) => `message_id + ${k * n}`,
    });
  });
  tripleStore(join(WHATSAPP, "ChatStorage.sqlite"), (db) => {
    const n = maxOf(db, "select max(Z_PK) as n from ZWAMESSAGE");
    addTwoCopies(db, "ZWAMESSAGE", `Z_PK <= ${n}`, {
      Z_PK: (k) => `Z_PK + ${k * n}`,
      ZSTANZAID: (k) => `ZSTANZAID || '~${k}'`,
    });
  });
  for (const d of enabledSources()) {
    if (!d.messaging) {
      continue;
    }
    const isWhatsapp = d.name === "whatsapp";
    // Messaging reads WhatsApp's archive and each bridged network's (Matrix-shaped: `eventId`); iMessage reads chat.db.
    tripleStore(archiveDb(d.name), (db) => {
      const isBridged = db
        .query(
          "select 1 from pragma_table_info('messages') where name = 'eventId'"
        )
        .get();
      if (!(isWhatsapp || Boolean(isBridged))) {
        return;
      }
      const n = maxOf(db, "select max(rowid) as n from messages");
      addTwoCopies(
        db,
        "messages",
        `rowid <= ${n}`,
        isWhatsapp
          ? { id: (k) => `id || '~${k}'` }
          : {
              eventId: (k) => `eventId || '~${k}'`,
              id: (k) => `id + ${k * n}`,
            }
      );
      if (!isWhatsapp) {
        addTwoCopies(db, "files", "eventId not like '%~_'", {
          eventId: (k) => `eventId || '~${k}'`,
        });
      }
    });
  }
  const sources = enabledSources().flatMap((d) =>
    d.messaging ? [{ messaging: d.messaging, name: d.name }] : []
  );
  let isDone = false;
  while (!isDone) {
    // One slice per source per pass, until no cursor moves.
    ({ isDone } = indexChatsOnce(sources, deletionsNow()));
  }
  process.stdout.write("search index filled\n");
}

if (values.triple) {
  await tripleCopy();
}

// A WhatsApp chat `chat-sync` names as moved on every read once set: the fold's miss re-reads that chat alone (§3.4).
let movedChat: string | undefined;
let seq = 0;
const tools = new Map(
  messagingToolsOf({
    ...chatReadDepsNow,
    sync: (after, sources) => {
      const state = readSyncState(after, sources);
      if (movedChat === undefined || movedChat === "") {
        return state;
      }
      seq += 1;
      return {
        ...state,
        moved: [...state.moved, { chat: movedChat, source: "whatsapp" }],
        seq: state.seq + seq,
      };
    },
  }).map((t) => [t.name, t])
);
const BENCH_CALLER: Caller<LifeServer> = {
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: true,
    requiresSaid: false,
    word: "his",
    writesQuietLine: false,
  },
  reader: { kind: "owner" },
  report: () => undefined,
  server: lifeServerOf(
    "connector",
    new McpServer({ name: "bench", version: "0" })
  ),
};

const ChatRowSchema = z
  .object({
    isGroup: z.boolean().optional(),
    members: z.number().optional(),
    merged: z.array(z.unknown()).nullable().optional(),
    person: z.string().optional(),
    ref: z.string().nullable().optional(),
    source: z.string().optional(),
  })
  .loose();
const ChatListSchema = z
  .object({
    chats: z.array(ChatRowSchema).optional(),
  })
  .loose();

function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = tools.get(name);
  if (!tool) {
    throw new Error(`no ${name}: is a messaging source on?`);
  }
  return Promise.resolve(tool.run(args, BENCH_CALLER));
}

// The 4 ms warm list target is the plan’s (docs/plans/2026-12-10-chat-10x/plan.md); cold budgets stay as measured.
const list = ChatListSchema.parse(
  await timed(
    "read_chat_list, 50 rows",
    () => call("read_chat_list", { limit: 50 }),
    4,
    250
  )
);
sized("list page", list, 40);
movedChat =
  (list.chats ?? []).find((r) => r.source === "whatsapp" && Boolean(r.ref))
    ?.ref ?? undefined;
if (movedChat !== undefined && movedChat !== "") {
  await timed(
    "read_chat_list, one WhatsApp chat moved",
    () => call("read_chat_list", { limit: 50 }),
    250
  );
  movedChat = undefined;
}
const merged = ChatListSchema.parse(
  await call("read_chat_list", { limit: 100, merged: true })
);
const rows = list.chats ?? [];
const [group] = rows
  .filter((r) => r.isGroup === true && Boolean(r.ref))
  .sort((a, b) => (b.members ?? 0) - (a.members ?? 0));
const chat = group ?? rows.find((r) => Boolean(r.ref));
if (chat) {
  // Owner, 10 Dec 2026 acceptance: "2 ms chat page is OK".
  const page = await timed(
    "read_messaging_chat_page, 50 messages",
    () => call("read_messaging_chat_page", { chat: chat.ref, limit: 50 }),
    2,
    40
  );
  sized("thread page", page, 60);
}
const person = (merged.chats ?? []).find(
  (r) => Boolean(r.person) && (r.merged?.length ?? 0) > 1
)?.person;
if (person !== undefined && person !== "") {
  await timed(
    "merged person page",
    () => call("read_messaging_chat_page", { limit: 50, person }),
    40,
    100
  );
}
await timed(
  "search_chat_messages, 30 hits",
  () => call("search_chat_messages", { limit: 30, q: values.q }),
  50
);

await timed(
  "search_chat_messages, 2-char Thai",
  () => call("search_chat_messages", { limit: 30, q: "ไป" }),
  50
);

for (const d of enabledSources()) {
  const inPlace = d.messaging?.inPlace;
  if (inPlace) {
    await timed(`${d.name} inPlace fingerprint pass`, () => inPlace(), 20);
  }
}
// WhatsApp's window reads: the churned row once scanned whole on each (§3.2).
const whatsapp = enabledSources().find((d) => d.name === "whatsapp");
const read = whatsapp && "read" in whatsapp ? whatsapp.read : undefined;
if (read) {
  const now = clock().getTime();
  await timed(
    "whatsapp read, 10 min",
    () => read(new Date(now - 10 * MIN)),
    250
  );
  await timed(
    "whatsapp read, 7 days",
    () => read(new Date(now - 7 * DAY)),
    1000
  );
}

process.stdout.write(
  `${missed.length ? `Missed: ${missed.join(", ")}` : "Every budget held."}\n`
);
process.exit(missed.length ? 1 : 0);
