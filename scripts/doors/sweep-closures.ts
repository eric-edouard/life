import { DAY, iso, realTime } from "@life/server/src/core/clock";
import { z } from "zod";

import type { GrepResult, RetiringEntry } from "../gates/retiring";
import {
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { checkEpicForClose } from "./close-epic";
import { baseFetchOf, runGhOrExit, runOrExit } from "./door-helpers";

const ClosedSchema = z.object({ body: z.string(), number: z.number() });
type Closed = z.infer<typeof ClosedSchema>;

const closureWarnings = (
  issues: Closed[],
  retiringEntries: RetiringEntry[],
  search: (args: string[]) => GrepResult
): string[] =>
  issues.flatMap(({ body, number }: Closed): string[] => {
    const errors = checkEpicForClose({
      body,
      issueNumber: number,
      retiringEntries,
      search,
    });
    return errors.map((error: string): string => `Issue #${number} · ${error}`);
  });

const DAYS = 14;
const LIMIT = 1000;
const readClosed = (since: string): Closed[] => {
  const rows = ClosedSchema.array().parse(
    JSON.parse(
      runGhOrExit([
        "issue",
        "list",
        "--state",
        "closed",
        "--search",
        `closed:>=${since}`,
        "--limit",
        String(LIMIT),
        "--json",
        "number,body",
      ])
    )
  );
  if (rows.length >= LIMIT) {
    throw new Error("Incomplete issue history at the GitHub search limit");
  }
  return rows;
};

if (import.meta.main) {
  runOrExit(baseFetchOf("main"));
  const since = iso(realTime() - DAYS * DAY);
  const warnings = closureWarnings(
    readClosed(since),
    parseRetiringList(readRetiringAt("origin/main")),
    (args: string[]): GrepResult => runGitGrep(args, { ref: "origin/main" })
  );
  await Bun.write(
    Bun.stdout,
    [
      `Closure checks since ${since} · ${warnings.length} warnings`,
      ...warnings,
      "",
    ].join("\n")
  );
}

export { closureWarnings };
