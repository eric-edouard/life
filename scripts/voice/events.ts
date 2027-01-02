// Every step of the chains, in time order, from the server and the phone (GET /events, through scripts/server.ts:
// managed loopback only).
//   bun run events [--since 10m|2h|1d] [name prefix ...]
// A prefix keeps only events whose name starts with it ("apns").

import { clock } from "@life/server/src/core/clock";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import { serverFetch } from "./server";

const UNITS = new Map<string, number>([
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
  ["s", 1000],
]);
const SPAN = /^(\d+)([smhd])$/;
const EventSchema = z.object({
  at: z.string(),
  fields: z.record(z.string(), z.unknown()),
  name: z.string(),
  source: z.string(),
});

const { positionals: prefixes, values } = parseScriptArgs({
  allowPositionals: true,
  options: {
    since: { default: "10m", type: "string" },
  },
});
const match = SPAN.exec(values.since);
const unitMs = match?.[2] === undefined ? undefined : UNITS.get(match[2]);
if (!match || unitMs === undefined) {
  throw new Error("usage: bun run events [--since 10m|2h|1d] [prefix ...]");
}
const since = new Date(clock().getTime() - Number(match[1]) * unitMs);

interface Line {
  at: Date;
  name: string;
  source: string;
  text: string;
}

const res = await serverFetch(
  `/events?${new URLSearchParams({ limit: "5000", since: since.toISOString() })}`
);
const events = EventSchema.array().parse(await res.json());
const lines: Line[] = events.map((e) => ({
  at: new Date(e.at),
  name: e.name,
  source: e.source === "app" ? "phone" : "server",
  text: `${e.name}  ${Object.entries(e.fields)
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)}`
    )
    .join(" ")}`,
}));

const shown = lines
  .filter(
    (l) => prefixes.length === 0 || prefixes.some((p) => l.name.startsWith(p))
  )
  .sort((a, b) => a.at.getTime() - b.at.getTime());
for (const l of shown) {
  // Local time, to the millisecond.
  const time = `${l.at.toLocaleString("sv-SE")}.${String(l.at.getMilliseconds()).padStart(3, "0")}`;
  process.stdout.write(`${time}  ${l.source.padEnd(6)}  ${l.text}\n`);
}
if (shown.length === 0) {
  process.stdout.write(`Nothing since ${since.toLocaleString("sv-SE")}.\n`);
}
