// Slow tests (rule 13, owner, 10 Dec 2026): a test file over 5 s alone is deleted in the push that met it (its case
// re-homed first), and logged on #3004. A passing test step's report names the files over 5 s under load; each (the 10
// slowest at most) reruns alone, and one still over 5 s fails the step. Per-file times go to
// `derived/check/test-times.jsonl` either way. Exempt: a dated `slow-tests` row in `exemptions.json`.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import process from "node:process";
import { iso, realTime } from "@life/server/src/core/clock";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import { isExempt } from "./exemptions";

export const SLOW_SECONDS = 5;
// ponytail: the 10 slowest rerun, each alone; a report with more slow files fails on those first.
const MAX_RERUNS = 10;
const SUITE = /<testsuite\b[^>]*?\bfile="([^"]+)"[^>]*?\btime="([\d.]+)"/g;

/** Each test file's seconds in a bun junit report. Pure. */
export const fileTimesOf = (junit: string) =>
  [...junit.matchAll(SUITE)].map((m) => ({
    file: String(m[1]),
    seconds: Number(m[2]),
  }));

/** The files to rerun alone: over the limit in the report, not exempt, slowest first, at most MAX_RERUNS. Pure. */
export const slowCandidatesOf = (
  times: { file: string; seconds: number }[],
  exempt: (file: string) => boolean
) =>
  times
    .filter((t) => t.seconds > SLOW_SECONDS && !exempt(t.file))
    .toSorted((a, b) => b.seconds - a.seconds)
    .slice(0, MAX_RERUNS);

/** `file` run alone, in seconds. */
const secondsAlone = (file: string) => {
  const started = performance.now();
  execSyncResult(["bun", "test", "--timeout", "30000", `./${file}`]);
  return (performance.now() - started) / 1000;
};

if (import.meta.main) {
  const usage = "Usage: bun scripts/gates/slow-tests.ts <junit report>";
  const [report] = parseScriptArgs({
    allowPositionals: true,
    options: {},
    usage,
  }).positionals;
  if (!report) {
    console.error(usage);
    process.exit(2);
  }
  const times = fileTimesOf(readFileSync(report, "utf8"));
  mkdirSync("derived/check", { recursive: true });
  const at = iso(realTime());
  appendFileSync(
    "derived/check/test-times.jsonl",
    times.map((t) => `${JSON.stringify({ at, ...t })}\n`).join("")
  );
  const slow = slowCandidatesOf(times, (file) => isExempt("slow-tests", file))
    .map((t) => ({ ...t, alone: secondsAlone(t.file) }))
    .filter((t) => t.alone > SLOW_SECONDS);
  for (const t of slow) {
    console.error(
      `  slow: ${t.file} took ${t.alone.toFixed(1)} s alone (over ${SLOW_SECONDS} s): delete it in this push, its case re-homed first (rule 13, log it on #3004)`
    );
  }
  process.exit(slow.length > 0 ? 1 : 0);
}
