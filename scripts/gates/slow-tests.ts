// Slow tests (rule 13, owner, 10 Dec 2026): a test file over 5 s alone is deleted in the push that met it (its case
// re-homed first), and logged on #3004. A passing test step's report names the files over 8 s under load; each (the 5
// slowest at most) reruns alone, and one still over 5 s fails the step. Per-file times go to
// `derived/check/test-times.jsonl` either way. Exempt: a dated `slow-tests` row in `exemptions.json`.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import process from "node:process";
import { iso, MIN, realTime, SECOND } from "@life/server/src/core/clock";
import { exec } from "@life/server/src/core/proc";
import { parseScriptArgs } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import { isExempt } from "./exemptions";

const APPS_VOICE_SERVER_PATTERN =
  /^(?:apps\/voice-server|packages\/voice-db|scripts\/bench\/stt-bench)\//u;

const RERUN_MINUTES = 5;
const TEST_TIMEOUT_MS = { voice: 60_000, other: 30_000 };
export const SLOW_SECONDS = 5;
// Load can inflate a healthy file; only the five slowest over 8 s rerun, with two workers.
const MAX_RERUNS = 5;
const LOADED_SECONDS = 8;
const SUITE =
  /<testsuite\b[^>]*?\bfile="(?<capture1>[^"]+)"[^>]*?\btime="(?<capture2>[\d.]+)"/gu;

/** Each test file's seconds in a bun junit report. Pure. */
export const fileTimesOf = (
  junit: string
): { file: string; seconds: number }[] =>
  [...junit.matchAll(SUITE)].map(
    (m: RegExpExecArray): { file: string; seconds: number } => ({
      file: String(m[1]),
      seconds: Number(m[2]),
    })
  );

/** The files to rerun alone: over the limit in the loaded report, not exempt, slowest first, at most MAX_RERUNS. Pure. */
export const slowCandidatesOf = (
  times: { file: string; seconds: number }[],
  exempt: (file: string) => boolean
): { file: string; seconds: number }[] =>
  times
    .filter(
      (t: { file: string; seconds: number }): boolean =>
        t.seconds > LOADED_SECONDS && !exempt(t.file)
    )
    .toSorted(
      (
        a: { file: string; seconds: number },
        b: { file: string; seconds: number }
      ): number => b.seconds - a.seconds
    )
    .slice(0, MAX_RERUNS);

/** `file` run alone, in seconds. */
const secondsAlone = async (file: string): Promise<number> => {
  const started = performance.now();
  const result = await exec(
    [
      "bun",
      "test",
      "--timeout",
      String(
        file.startsWith("apps/voice-server/")
          ? TEST_TIMEOUT_MS.voice
          : TEST_TIMEOUT_MS.other
      ),
      `./${file}`,
    ],
    { timeout: RERUN_MINUTES * MIN }
  );
  if (result.code !== 0) {
    throw new Error(`${file} failed on its slow-test rerun: ${result.stderr}`);
  }
  return (performance.now() - started) / SECOND;
};

/** Bun's --timings format is an object of file paths to milliseconds; merge reports rather than losing the sibling suite. */
export const timingMapOf = (
  times: { file: string; seconds: number }[]
): Record<string, number> =>
  Object.fromEntries(
    times.map(
      ({
        file,
        seconds,
      }: {
        file: string;
        seconds: number;
      }): [string, number] => [file, seconds * SECOND]
    )
  );

/** Reuse the latest recorded file durations on the first optimized run, too. Timings never decide pass/fail. */
const readTimingLog = async (
  log: string
): Promise<{ file: string; seconds: number }[]> => {
  const times: { file: string; seconds: number }[] = [];
  const contents = await Bun.file(log).text();
  for (const line of contents.split("\n").filter(Boolean)) {
    try {
      const row = JSON.parse(line);
      if (
        typeof row.file === "string" &&
        Number.isFinite(row.seconds) &&
        row.seconds >= 0
      ) {
        times.push(row);
      }
    } catch {
      /* A stopped check can leave its last timing line incomplete. */
    }
  }
  return times;
};

export const prepareTestTimings = async (): Promise<void> => {
  const log = "derived/check/test-times.jsonl";
  if (!(await Bun.file(log).exists())) {
    return;
  }
  const times = await readTimingLog(log);
  const suites: readonly (readonly [string, boolean])[] = [
    ["test-times", false],
    ["voice-test-times", true],
  ];
  await Promise.all(
    suites.map(
      async ([name, voice]: readonly [string, boolean]): Promise<void> => {
        const selected = times.filter(
          ({ file }: { file: string; seconds: number }): boolean =>
            APPS_VOICE_SERVER_PATTERN.test(file) === voice
        );
        const timingFile = `derived/check/${name}.json`;
        if (!(await Bun.file(timingFile).exists())) {
          await Bun.write(
            timingFile,
            JSON.stringify({ version: 1, files: timingMapOf(selected) })
          );
        }
      }
    )
  );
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
    times
      .map(
        (t: { file: string; seconds: number }): string =>
          `${JSON.stringify({ at, ...t })}\n`
      )
      .join("")
  );
  // Each suite has its own timings file: concurrent voice/server reports cannot overwrite one another.
  const timingFile = report.includes("voice test-")
    ? "derived/check/voice-test-times.json"
    : "derived/check/test-times.json";
  const previous = (await Bun.file(timingFile).exists())
    ? await Bun.file(timingFile).json()
    : {};
  await Bun.write(
    timingFile,
    JSON.stringify({
      version: 1,
      files: { ...previous.files, ...timingMapOf(times) },
    })
  );
  const slow = (
    await mapPool(
      slowCandidatesOf(times, (file: string): boolean =>
        isExempt("slow-tests", file)
      ),
      2,
      async (t: {
        file: string;
        seconds: number;
      }): Promise<{ alone: number; file: string; seconds: number }> => ({
        ...t,
        alone: await secondsAlone(t.file),
      })
    )
  ).filter(
    (t: { alone: number; file: string; seconds: number }): boolean =>
      t.alone > SLOW_SECONDS
  );
  for (const t of slow) {
    console.error(
      `  slow: ${t.file} took ${t.alone.toFixed(1)} s alone (over ${SLOW_SECONDS} s): delete it in this push, its case re-homed first (rule 13, log it on #3004)`
    );
  }
  process.exit(slow.length > 0 ? 1 : 0);
}
