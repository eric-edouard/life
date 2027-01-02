// Advisory only. Compare the completed jobs in this attempt, never their exit codes as proof of a pass.
import { join } from "node:path";

import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";

const JobSchema = z.object({
  conclusion: z.string().nullish(),
  id: z.number(),
  name: z.string(),
  steps: z
    .array(
      z.object({
        conclusion: z.string().nullish(),
        name: z.string(),
      })
    )
    .default([]),
});
type Job = z.infer<typeof JobSchema>;
const macRunner = /^(?:xcode|macos)-/u;
const newline = /\r?\n/u;
const timestamp = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /u;
const duration = /\[[\d.]+(?:ms|s)\]/gu;
const location =
  /(?<file>[\w./+-]+)(?:\((?<ts>\d+),\d+\)|:(?<line>\d+)(?::\d+)?)(?=[: )]|$)/gu;
const outcome = /^\[[\d.]+s\] (?<gate>.+) failed \((?<exit>\d+)\)$/u;
const frame = /^\s*\d+ \| /u;
const source = new Map<string, string[]>();
const readLine = (
  sha: string,
  file: string,
  line: number
): string | undefined => {
  const key = `${sha}:${file}`;
  if (!source.has(key)) {
    const result = execSyncResult(["git", "show", key]);
    source.set(key, result.code === 0 ? result.stdout.split(newline) : []);
  }
  return source.get(key)?.[line - 1]?.trim();
};

type ReadLine = typeof readLine;
const normalized = (row: string, sha: string, lookup: ReadLine): string =>
  row
    .replaceAll(`${Bun.env.GITHUB_WORKSPACE ?? process.cwd()}/`, "")
    .replaceAll("/Users/runner/work/life/life/", "")
    .replace(duration, "")
    .replace(frame, "| ")
    .replace(
      location,
      (_match, file: string, ts: string | undefined, line: string) =>
        JSON.stringify([
          file,
          lookup(sha, file, Number(ts ?? line)) ?? `unknown at ${sha}`,
        ])
    )
    .trim();

interface Failure {
  exit: string;
  lines: string[];
}

// Require a complete gate block and the matching final failure list, including every unexpected line.
const gatesOf = (
  log: string,
  group: string,
  sha: string
): Map<string, Failure> => {
  const lines = Bun.stripANSI(log)
    .split(newline)
    .map((row) => row.replace(timestamp, ""));
  const start = lines.indexOf(`checked ${group} ${sha}`);
  const summary = lines.findLastIndex((row) =>
    row.startsWith("error: Failed hosted checks: ")
  );
  const gates = new Map<string, Failure>();
  if (start === -1 || summary <= start) {
    return gates;
  }
  const isInvalid = lines.slice(start, summary).some((row, offset) => {
    const { gate, exit } = outcome.exec(row)?.groups ?? {};
    if (
      !(gate !== undefined && gate !== "" && exit !== undefined && exit !== "")
    ) {
      return false;
    }
    const before = lines.slice(start, start + offset);
    const begin = before.findLastIndex(
      (text) =>
        text === `##[group]${gate}` || text.startsWith(`##[group]${gate} (`)
    );
    if (begin === -1 || gates.has(gate)) {
      return true;
    }
    gates.set(gate, {
      exit,
      lines: before.slice(begin + 1).filter((text) => text.trim() !== ""),
    });
    return false;
  });
  return !isInvalid &&
    lines[summary] ===
      `error: Failed hosted checks: ${[...gates.keys()].join(", ")}`
    ? gates
    : new Map<string, Failure>();
};

const scopeOfLog = (
  log: string,
  group: string,
  sha: string
): string | undefined => {
  const lines = Bun.stripANSI(log)
    .split(newline)
    .map((row) => row.replace(timestamp, ""));
  const start = lines.indexOf(`checked ${group} ${sha}`);
  const summary = lines.findLastIndex((row) =>
    row.startsWith("error: Failed hosted checks: ")
  );
  if (start === -1 || summary <= start) {
    return undefined;
  }
  const prefix = `scope ${group} `;
  const match = lines
    .slice(start + 1, summary)
    .find((row) => row.startsWith(prefix));
  return match?.slice(prefix.length);
};

const labelsOf = (
  group: string,
  head: string,
  base: string,
  headLog: string,
  baseLog: string,
  lookup: ReadLine = readLine
): string[] => {
  const previous = gatesOf(baseLog, group, base);
  const gates = gatesOf(headLog, group, head);
  if (gates.size === 0) {
    return [`new: ${group}: missing or incomplete head diagnostics`];
  }
  const headScope = scopeOfLog(headLog, group, head);
  const baseScope = scopeOfLog(baseLog, group, base);
  if (previous.size > 0 && headScope !== baseScope) {
    return [`new: ${group}: scope mismatch between head and base`];
  }
  return [...gates].flatMap(([gate, { exit, lines }]) => {
    const prior = previous.get(gate);
    if (prior && prior.exit !== exit) {
      return [`new: ${group} / ${gate}: exit ${exit} (base ${prior.exit})`];
    }
    if (prior && lines.length < prior.lines.length) {
      return [`new: ${group} / ${gate}: shorter output than base`];
    }
    const counts = new Map<string, number>();
    const baseLines = prior?.lines ?? [];
    for (const text of baseLines) {
      const key = normalized(text, base, lookup);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const extra = lines.filter((text) => {
      const key = normalized(text, head, lookup);
      const count = counts.get(key) ?? 0;
      counts.set(key, count - 1);
      return count <= 0;
    });
    if (lines.length === 0) {
      return [`new: ${group} / ${gate}: missing diagnostics`];
    }
    return extra.length > 0
      ? extra.map((text) => `new: ${group} / ${gate}: ${text}`)
      : [`inherited: ${group} / ${gate}`];
  });
};

const readLog = async (dir: string, job?: Job): Promise<string> => {
  if (
    job?.steps.some(
      (step) =>
        step.name === "Run synthetic checks" && step.conclusion === "failure"
    ) !== true
  ) {
    return "";
  }
  return await Bun.file(join(dir, `${job.id}.log`))
    .text()
    .catch(() => "");
};

if (import.meta.main) {
  const { RUNNER_TEMP: dir, MATRIX, BASE: base, GITHUB_SHA: head } = Bun.env;
  if (
    !(
      dir !== undefined &&
      dir !== "" &&
      MATRIX !== undefined &&
      MATRIX !== "" &&
      base !== undefined &&
      base !== "" &&
      head !== undefined &&
      head !== ""
    )
  ) {
    throw new Error("Missing comparison inputs");
  }
  const MatrixItemSchema = z.object({
    group: z.string(),
    label: z.string(),
    runner: z.string().optional(),
  });
  const { jobs } = z
    .object({ jobs: z.array(JobSchema) })
    .parse(await Bun.file(join(dir, "jobs.json")).json());
  const matrix = MatrixItemSchema.array().parse(JSON.parse(MATRIX));
  process.stdout.write(`Comparing head ${head} with main base ${base}\n`);
  await Promise.all(
    matrix.map(async ({ group, label, runner }) => {
      const job = jobs.find((j) => j.name === label);
      if (job?.conclusion === "success") {
        return;
      }
      const other = jobs.find((j) => j.name === `Base / ${label}`);
      if (other === undefined && macRunner.test(runner ?? "")) {
        process.stdout.write(
          `not compared: ${label}: no base check ran (Mac groups never start one)\n`
        );
        return;
      }
      const labels = labelsOf(
        group,
        head,
        base,
        await readLog(dir, job),
        other === undefined ? "" : await readLog(dir, other)
      );
      for (const line of labels) {
        process.stdout.write(`${line}\n`);
      }
    })
  );
}

export { labelsOf };
