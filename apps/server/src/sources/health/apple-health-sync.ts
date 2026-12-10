import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { openWritable } from "../../core/sqlite";
import { call } from "../voice-server/voice-server-call";
import { WATCH } from "../voice-server/voice-store";

const instant = z.iso.datetime({ offset: true });
const span = { endAt: instant, id: z.string(), startAt: instant };
/**
 * The measurements in the voice server's REST contract, never its database. The voice server checks what it stores (ids, activity
 * names); Life reads only what it uses, so a stricter reader can never stall the copy.
 */
export const Measurement = z.discriminatedUnion("kind", [
  z.object({
    ...span,
    kind: z.literal("sleep"),
    stage: z.enum(["in_bed", "awake", "core", "deep", "rem", "asleep"]),
  }),
  z.object({
    ...span,
    activity: z.string(),
    kcal: z.number().optional(),
    kind: z.literal("workout"),
  }),
]);
export type Measurement = z.infer<typeof Measurement>;
export const AppleHealthPage = z.object({
  measurements: z.array(Measurement.and(z.object({ seq: z.int().positive() }))),
});

export const copyPathOf = (dir: string) => join(dir, "apple-health.sqlite");

/** Whether this host has ever synced an Apple Health copy from the voice server. */
export const hasAppleHealthCopy = (dir = WATCH) => existsSync(copyPathOf(dir));

// Apple Health synced from the voice server: its measurements folded into a rebuildable local copy.

/** Whether the voice server already holds at least one Apple Health measurement uploaded by a paired phone. */
export async function hasUploadedAppleHealth() {
  const page = AppleHealthPage.parse(
    await call("/apple-health?after=0&limit=1")
  );
  return page.measurements.length > 0;
}

/** Fold each page into a rebuildable copy; its highest sequence is its cursor. Avoids creating an empty copy before the first page succeeds. */
export async function syncAppleHealth(dir = WATCH) {
  const file = copyPathOf(dir);
  let firstPage: z.infer<typeof AppleHealthPage> | undefined;
  if (!existsSync(file)) {
    firstPage = AppleHealthPage.parse(
      await call("/apple-health?after=0&limit=1000")
    );
    if (firstPage.measurements.length === 0) {
      return;
    }
  }
  mkdirSync(dir, { recursive: true });
  const db = openWritable(file);
  try {
    db.run(`create table if not exists measurements (
      id text primary key, seq integer not null unique, start_at text not null, end_at text not null, body text not null)`);
    db.run(
      "create index if not exists measurements_start on measurements(start_at)"
    );
    let cursor =
      db
        .query<{ seq: number }, []>(
          "select coalesce(max(seq), 0) as seq from measurements"
        )
        .get()?.seq ?? 0;
    const put = db.query(
      "insert or replace into measurements values (?, ?, ?, ?, ?)"
    );
    for (;;) {
      const page =
        firstPage ??
        AppleHealthPage.parse(
          // biome-ignore lint/performance/noAwaitInLoops: each page starts after the one just stored.
          await call(`/apple-health?after=${cursor}&limit=1000`)
        );
      firstPage = undefined;
      const last = page.measurements.at(-1);
      if (!last) {
        return;
      }
      if (last.seq <= cursor) {
        throw new Error("Apple Health page did not advance its cursor");
      }
      db.transaction(() => {
        for (const m of page.measurements) {
          put.run(
            m.id,
            m.seq,
            new Date(m.startAt).toISOString(),
            new Date(m.endAt).toISOString(),
            JSON.stringify(m)
          );
        }
      })();
      cursor = last.seq;
    }
  } finally {
    db.close();
  }
}
