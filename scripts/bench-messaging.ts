// `bun scripts/bench-messaging.ts [--runs n] [--q <words>]`: the Messaging reads' budgets (chats-tab spec §3.1), timed on
// his data through the connector's own tools, read-only. Run it on a copy (`sqlite3 .backup` of the archive, chat.db and
// ChatStorage, with `LIFE_STATE_DIR` and the archive pointed at it), never in the gate. Prints timings and sizes, never a
// word or a name; exits 1 on a missed budget.
// ponytail: times today's history, not tripled; the `chat.changed` latencies are a live watch (§13), not timed here.

import { parseArgs } from "node:util";
import { clock, DAY, MIN } from "@life/server/src/core/clock";
import { messagingToolsOf } from "@life/server/src/host/http/tools/messaging-tools";
import { enabledSources } from "@life/server/src/memory/sources";

const { values } = parseArgs({
  options: {
    q: { default: "ok", type: "string" },
    runs: { default: "20", type: "string" },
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
    // biome-ignore lint/performance/noAwaitInLoops: each run is timed alone
    answer = await run();
    ms.push(performance.now() - t);
  }
  const p = p95(ms);
  const isOver = p > warm || (cold !== undefined && first > cold);
  if (isOver) {
    missed.push(label);
  }
  console.log(
    `${isOver ? "MISS" : "ok  "} ${label}: cold ${first.toFixed(1)} ms${cold ? ` (≤ ${cold})` : ""}, p95 ${p.toFixed(1)} ms (≤ ${warm})`
  );
  return answer;
}

function sized(label: string, answer: unknown, maxKb: number) {
  const kb = JSON.stringify(answer).length / 1024;
  if (kb > maxKb) {
    missed.push(label);
  }
  console.log(
    `${kb > maxKb ? "MISS" : "ok  "} ${label}: ${kb.toFixed(1)} KB (≤ ${maxKb})`
  );
}

const tools = new Map(messagingToolsOf().map((t) => [t.name, t]));
function call(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name);
  if (!tool) {
    throw new Error(`no ${name}: is a messaging source on?`);
  }
  // biome-ignore lint/suspicious/noExplicitAny: a bench reads each tool's own answer
  return tool.run(args as never, {} as never) as Promise<any>;
}

const list = await timed(
  "read_chat_list, 50 rows",
  () => call("read_chat_list", { limit: 50 }),
  20,
  250
);
sized("list page", list, 40);
const merged = await call("read_chat_list", { limit: 100, merged: true });
const rows = (list.chats ?? []) as {
  isGroup: boolean;
  members: number;
  ref: string | null;
}[];
const [group] = rows
  .filter((r) => r.isGroup && r.ref)
  .sort((a, b) => b.members - a.members);
const chat = group ?? rows.find((r) => r.ref);
if (chat) {
  const page = await timed(
    "read_chat_page, 50 messages",
    () => call("read_chat_page", { chat: chat.ref, limit: 50 }),
    15,
    40
  );
  sized("thread page", page, 60);
}
const person = (
  merged.chats as { merged: unknown[] | null; person?: string }[]
).find((r) => r.person && (r.merged?.length ?? 0) > 1)?.person;
if (person) {
  await timed(
    "merged person page",
    () => call("read_chat_page", { limit: 50, person }),
    40,
    100
  );
}
await timed(
  "search_chat_messages, 30 hits",
  () => call("search_chat_messages", { limit: 30, q: values.q }),
  50
);

for (const d of enabledSources()) {
  const inPlace = d.messaging?.inPlace;
  if (inPlace) {
    // biome-ignore lint/performance/noAwaitInLoops: each source is timed alone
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

console.log(
  missed.length ? `Missed: ${missed.join(", ")}` : "Every budget held."
);
process.exit(missed.length ? 1 : 0);
