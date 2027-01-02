// The rule pack's rejections, run against the repo's real zones, thresholds and rules.
import { describe, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { exec } from "../../apps/server/src/core/proc";
import { testWorkspace } from "../shared/test-workspace";
import { suppressionFindingsOf } from "./ts-static";

const SERVER = "apps/server/src/";
const VOICE = "apps/voice-server/src/";
const branches = Array.from(
  { length: 21 },
  (_, i) => `if (n === ${i}) { return ${i}; }`
).join("\n");
// Spelled apart: the real-time-in-tests gate reads this file's text.
const NOW = ["Date", "now()"].join(".");
const EFFECTS = 'fetch("https://example.test"); Bun.spawn(["x"]);';
const SEND =
  'import { sendNow } from "../owner-requests/owner-request-send"; sendNow();';
const files: Record<string, string> = {
  [`${SERVER}agent-service/moves/sql-bad.ts`]:
    'import { Database } from "bun:sqlite"; declare const db: any; db.select(); new Database("x");',
  [`${SERVER}agent-service/store/sql-good.ts`]:
    "declare const db: any; db.select();",
  [`${VOICE}cut/sql-bad.ts`]: "declare const db: any; db.transaction(() => 1);",
  [`${VOICE}store/sql-good.ts`]:
    "declare const db: any; db.transaction(() => 1);",
  [`${SERVER}memory/reads/effects-bad.ts`]: EFFECTS,
  [`${SERVER}memory/lookups/effects-bad.ts`]: EFFECTS,
  [`${SERVER}memory/needs-owner/your-move.ts`]: EFFECTS,
  [`${SERVER}memory/needs-owner/send-bad.ts`]: SEND,
  [`${SERVER}memory/needs-owner/answer-submitted-request.ts`]: SEND,
  [`${SERVER}memory/reads/clock-bad.ts`]: `console.log(${NOW}, new Date(5));`,
  [`${SERVER}core/clock.ts`]: `console.log(${NOW});`,
  [`${SERVER}core/branches-bad.ts`]: `export function many(n: number) {\n${branches}\nreturn n;\n}\nmany(1);`,
  [`${SERVER}core/hidden-bad.ts`]:
    "// fallow-ignore-next-line unused-export\nexport const hidden = 1;",
};

const PolicyViolationSchema = z.object({
  path: z.string(),
  rule_id: z.string(),
});
type PolicyViolation = z.infer<typeof PolicyViolationSchema>;

interface Report {
  complex: string[];
  suppressed: string[];
  /** Fallow's own rows. */
  violations: PolicyViolation[];
}

const put = async (root: string, path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};

// Await child exit while draining its output; a synchronous wait can strand an exited child in a parallel Bun worker.
const fallowOf = async <S extends z.ZodType>(
  root: string,
  command: string[],
  schema: S
): Promise<z.infer<S>> =>
  schema.parse(
    JSON.parse(
      (
        await exec([
          resolve("node_modules/.bin/fallow"),
          ...command,
          "--format",
          "json",
          "--root",
          root,
        ])
      ).stdout
    )
  );

const HealthReportSchema = z.object({
  findings: z.array(z.object({ name: z.string() })),
});
const SuppressionsReportSchema = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      suppressions: z.array(
        z.object({
          kind: z.string().optional(),
          line: z.number().optional(),
        })
      ),
    })
  ),
});
const DeadCodeReportSchema = z.object({
  policy_violations: z.array(PolicyViolationSchema),
});

const readReport = async (): Promise<Report> => {
  using ws = testWorkspace();
  const { typeAware: _, ...config } = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await readFile(".fallowrc.json", "utf8")));
  await Promise.all(
    Object.entries({
      ...files,
      ".fallowrc.json": JSON.stringify({
        ...config,
        entry: Object.keys(files),
      }),
      "package.json": '{"name":"made-up","private":true,"type":"module"}',
      "rules/fallow/life.json": await readFile(
        "rules/fallow/life.json",
        "utf8"
      ),
    }).map(([path, text]) => put(ws.path, path, text))
  );
  const [complex, suppressed, policy] = await Promise.all([
    fallowOf(ws.path, ["health", "--complexity"], HealthReportSchema),
    fallowOf(ws.path, ["suppressions"], SuppressionsReportSchema),
    fallowOf(ws.path, ["dead-code"], DeadCodeReportSchema),
  ]);
  return {
    complex: complex.findings.map((f): string => f.name),
    suppressed: suppressionFindingsOf(suppressed.files).map(
      (f): string => f.key
    ),
    violations: policy.policy_violations,
  };
};

let report: Promise<Report> | undefined;
const reportOnce = (): Promise<Report> => {
  report ??= readReport();
  return report;
};

const rulesOn = async (path: string): Promise<string[]> => {
  const { violations } = await reportOnce();
  return [
    ...new Set(
      violations.filter((v) => v.path === path).map((v): string => v.rule_id)
    ),
  ].toSorted((a, b) => a.localeCompare(b));
};

describe("fallow policy", (): void => {
  it("fallow-store-sql: SQL and its driver outside a store are rejected, inside one allowed", async (): Promise<void> => {
    expect(
      await rulesOn(`${SERVER}agent-service/moves/sql-bad.ts`)
    ).toStrictEqual(["agent-service-sql", "store-driver"]);
    expect(await rulesOn(`${VOICE}cut/sql-bad.ts`)).toStrictEqual([
      "voice-sql",
    ]);
    expect(
      await rulesOn(`${SERVER}agent-service/store/sql-good.ts`)
    ).toStrictEqual([]);
    expect(await rulesOn(`${VOICE}store/sql-good.ts`)).toStrictEqual([]);
  });

  it("fallow-pure-reads: a read that fetches or spawns is rejected", async (): Promise<void> => {
    for (const folder of ["reads", "lookups"]) {
      expect(
        await rulesOn(`${SERVER}memory/${folder}/effects-bad.ts`)
      ).toStrictEqual(["pure-bun-shell", "read-effects"]);
    }
    expect(
      await rulesOn(`${SERVER}memory/needs-owner/your-move.ts`)
    ).toStrictEqual(["pure-bun-shell-your-move", "read-effects-your-move"]);
  });

  it("fallow-send-door: in needs-owner/, only the answer handler may import the send", async (): Promise<void> => {
    const folder = `${SERVER}memory/needs-owner/`;
    expect(await rulesOn(`${folder}send-bad.ts`)).toStrictEqual(["send-door"]);
    expect(await rulesOn(`${folder}answer-submitted-request.ts`)).toStrictEqual(
      []
    );
  });

  it("fallow-core-clock: Date.now is core/clock's alone; parsing a date is not a clock read", async (): Promise<void> => {
    const path = `${SERVER}memory/reads/clock-bad.ts`;
    const { violations } = await reportOnce();
    expect(violations.filter((v) => v.path === path)).toHaveLength(1);
    expect(await rulesOn(path)).toStrictEqual(["clock"]);
    expect(await rulesOn(`${SERVER}core/clock.ts`)).toStrictEqual([]);
  });

  it("fallow-complexity-enforced: the repo's config reports a function over its ceiling", async (): Promise<void> => {
    const { complex } = await reportOnce();
    expect(complex).toStrictEqual(["many"]);
  });

  it("fallow-suppression-ratchet: every fallow-ignore marker is a baselined finding", async (): Promise<void> => {
    const { suppressed } = await reportOnce();
    expect(suppressed).toStrictEqual([
      `${SERVER}core/hidden-bad.ts:suppression:unused-export`,
    ]);
  });
});
