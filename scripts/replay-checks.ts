// `bun scripts/replay-checks.ts --rows <key,…> [--defer <key,…>] [--keep]`: step 3's evidence checks and waits on a
// replayed copy of his Life (docs/operations.md, "The replay"), the rows named by his cases' keys. Spends observer calls.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { clock } from "@life/server/src/core/clock";
import { readJson } from "@life/server/src/core/files";
import { z } from "zod";
import { alone } from "./question-cases";
import {
  CASES,
  COPIES,
  envOf,
  makeCopy,
  nightlyAt,
  RESULTS,
  ReplayCases,
  unpackAt,
} from "./replay";

/** A matter's wait in the checks table: whether a match ends it, resumes it, or none is set. */
const waitLabelOf = (w?: { ends: boolean } | null) => {
  if (!w) {
    return "-";
  }
  return w.ends ? "ends" : "resume";
};

/**
 * A copy of his Life at the window's last nightly commit, the rows' open
 * matters looked at now by the observer (his Not now given first to the `defer` rows') through `sweep-matters`, and
 * what each became kept in his data: state, wait, next check, deferral, whether it would interrupt. The keys are his
 * cases' (given on the command line, never written here). Prints counts, never his words.
 */
export async function runChecks(
  c: ReplayCases,
  keys: readonly string[],
  deferKeys: readonly string[],
  keep: boolean
) {
  const run = clock().toISOString().replaceAll(":", "-");
  const dir = join(COPIES, run);
  const out = join(RESULTS, `checks-${run}.json`);
  const rows = keys.map((key) => ({
    defer: deferKeys.includes(key),
    ids: c.rows.find((r) => r.key === key)?.life.matters.map((m) => m.id) ?? [],
    key,
  }));
  try {
    makeCopy(dir, c.to);
    await unpackAt(join(dir, "data"), await nightlyAt(c.to));
    const child = Bun.spawn(
      [
        "bun",
        "life",
        "memory",
        "sweep-matters",
        out,
        "--only",
        rows.flatMap((r) => r.ids).join(","),
        "--defer",
        rows.flatMap((r) => (r.defer ? r.ids : [])).join(","),
      ],
      {
        env: { ...process.env, ...envOf(dir) },
        stderr: "inherit",
        stdout: "ignore",
      }
    );
    if ((await child.exited) !== 0) {
      throw new Error("sweep-matters failed");
    }
    const result = z
      .looseObject({
        matters: z.array(
          z.looseObject({
            deferredAt: z.string().nullable(),
            id: z.string(),
            interrupts: z.boolean(),
            nextCheck: z.string().nullable(),
            state: z.string(),
            wait: z.looseObject({ ends: z.boolean() }).nullable(),
          })
        ),
        open: z.number(),
        openWithoutNextCheck: z.number(),
      })
      .parse(readJson(out));
    console.table(
      Object.fromEntries(
        rows.flatMap((r) =>
          result.matters
            .filter((m) => r.ids.includes(m.id))
            .map((m) => [
              `${r.key} ${m.id.slice(-4)}`,
              {
                deferred: Boolean(m.deferredAt),
                interrupts: m.interrupts,
                nextCheck: Boolean(m.nextCheck),
                state: m.state,
                wait: waitLabelOf(m.wait),
              },
            ])
        )
      )
    );
    console.table({
      open: result.open,
      openWithoutNextCheck: result.openWithoutNextCheck,
    });
    console.log(out);
  } finally {
    if (!keep) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      defer: { type: "string" },
      keep: { type: "boolean" },
      rows: { type: "string" },
    },
  });
  const keysOf = (v?: string) => v?.split(",").filter(Boolean) ?? [];
  await alone(() =>
    runChecks(
      ReplayCases.parse(readJson(CASES)),
      keysOf(values.rows),
      keysOf(values.defer),
      Boolean(values.keep)
    )
  );
}
