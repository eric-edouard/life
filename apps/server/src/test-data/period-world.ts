import "./only-in-tests";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PeriodDeps } from "../memory/units/changed-periods";
import type { SourceEvent } from "../records/source";

/** A made-up chat source as the changed-periods cursor reads it: its store's stamp moves with each new list, every read counted. */
export function periodWorld(failing = false, byRow = false) {
  let events: SourceEvent[] = [];
  let version = 0;
  const reads: string[] = [];
  const deps: PeriodDeps = {
    path: join(mkdtempSync(join(tmpdir(), "histories-")), "p.sqlite"),
    read: (_name, since, before) => {
      if (failing) {
        throw new Error("made-up failure");
      }
      reads.push(`${since.toISOString()}..${before?.toISOString() ?? ""}`);
      // A time no one can read comes back with every read, as a store would give it.
      return events.filter((e) => {
        const t = Date.parse(e.at);
        return (
          Number.isNaN(t) ||
          (t >= since.getTime() && (!before || t < before.getTime()))
        );
      });
    },
    sources: () => [
      byRow
        ? {
            // A store of rows: each new message is a new row, placed by its instant.
            incoming: (from?: number) => ({
              end: events.length,
              rows:
                from === undefined
                  ? []
                  : events
                      .slice(from)
                      .map((e, i) => ({ at: e.at, id: e.id, row: from + i })),
            }),
            messageAt: (id: string) => {
              const e = events.find((x) => x.id === id);
              return e && { first: e.at, last: e.at };
            },
            name: "whatsapp",
          }
        : {
            holding: () => ({
              count: version,
              earliest: null,
              noun: "messages" as const,
            }),
            name: "whatsapp",
          },
    ],
  };
  return {
    deps,
    reads,
    set: (list: SourceEvent[]) => {
      events = list;
      version += 1;
    },
  };
}
