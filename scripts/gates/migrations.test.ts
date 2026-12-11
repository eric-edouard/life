import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readGateCode } from "@life/server/src/test-data/architecture-gate";
import {
  RELEASE_ROOTS,
  releaseMutationsOf,
  releaseRunnerProblems,
  unmarkedReleaseCalls,
} from "./release-entry-source";
import normal from "./release-normal-writers.json" with { type: "json" };

// Under the rebuild ruling (docs/plans/2026-12-10-rebuild-data-changes.md), live-data release migrations are gone.
test("architecture-migration-legacy-ratchet: retired host/migrate.ts does not return", (): void => {
  expect(
    existsSync(join(LIFE_CODE_DIR, "apps/server/src/host/migrate.ts"))
  ).toBe(false);
});

test("architecture-release-runner: checkpoint and transformation calls stay inside the guarded barrier", (): void => {
  const source = readFileSync(
    join(LIFE_CODE_DIR, "apps/server/src/host/release-steps/release-steps.ts"),
    "utf8"
  );
  expect(releaseRunnerProblems(source)).toStrictEqual([]);
  expect(
    releaseRunnerProblems(source.replace("deps.authorized()", "true"))
  ).not.toStrictEqual([]);
  expect(
    releaseRunnerProblems(source.replace("deps.barrier", "unguarded"))
  ).not.toStrictEqual([]);
  expect(
    releaseRunnerProblems(
      source.replace("deps.write(state)", "saveElsewhere(state)")
    )
  ).not.toStrictEqual([]);
});

test("architecture-release-entry-ratchet: every startup mutation is an exact named normal operation or runner checkpoint", (): void => {
  const found = releaseMutationsOf(readGateCode(["apps/server/src/host"]));
  expect(unmarkedReleaseCalls(found, normal)).toStrictEqual([]);
  expect(
    Object.keys(normal).filter((key) => !(key in found.calls))
  ).toStrictEqual([]);
  for (const [file, names] of Object.entries(RELEASE_ROOTS)) {
    for (const name of names) {
      expect(found.visited).toContain(`${file}:${name}`);
    }
  }
});

const HOST = "apps/server/src/host/";
function fixture(
  main: string,
  helper: string,
  normalCalls: Record<string, number> = {}
) {
  return unmarkedReleaseCalls(
    releaseMutationsOf(
      [
        { file: `${HOST}cli.ts`, source: main },
        { file: `${HOST}ordinary.ts`, source: helper },
      ],
      { [`${HOST}cli.ts`]: ["main"] }
    ),
    normalCalls
  );
}
test("architecture-release-entry-ratchet: aliases, namespaces, module effects, callbacks and renamed repairs cannot hide a rewrite", (): void => {
  const entry =
    'import {ordinary} from "./ordinary"; export function main(){ ordinary() }';
  for (const helper of [
    'import { writeFileSync } from "node:fs"; export function ordinary(){ writeFileSync("marker", "done") }',
    'import { writeWhole as save } from "../../apps/server/src/core/files"; export function ordinary(){ save("marker", "done") }',
    'import * as files from "node:fs"; export function ordinary(){ files.appendFileSync("marker", "done") }',
    'import { writeFileSync } from "node:fs"; writeFileSync("marker", "done"); export function ordinary(){}',
    'export function ordinary(){ onFileChange({ run: () => Bun.write("marker", "done") }) }',
    "export function ordinary(){ import(variable) }",
    "export function ordinary(){ eval(code) }",
    'export function ordinary(){ db.query("UPDATE records SET state = 1").run() }',
    "export function ordinary(){ db.run(sql) }",
    'export function ordinary(){ Bun.file("marker").writer() }',
    'import {openSync} from "node:fs"; export function ordinary(){ openSync("marker", "w") }',
  ]) {
    expect(fixture(entry, helper).length).toBeGreaterThan(0);
  }
  expect(
    fixture(
      'export async function main(){ const m = await import("./ordinary"); m.ordinary() }',
      'export function ordinary(){ Bun.write("marker", "done") }'
    ).length
  ).toBeGreaterThan(0);
  expect(
    fixture(
      'import {save as rewrite} from "./ordinary"; export function main(){rewrite("marker", "done")}',
      'export {writeFileSync as save} from "node:fs";'
    ).length
  ).toBeGreaterThan(0);
  expect(
    fixture(
      'export async function main(){const ordinary = await import("./ordinary"); ordinary.save("marker", "done")}',
      'export {writeFileSync as save} from "node:fs";'
    ).length
  ).toBeGreaterThan(0);
  expect(
    fixture(
      'import * as ordinary from "./ordinary"; export function main(){ordinary.save("marker", "done")}',
      'export {writeFileSync as save} from "node:fs";'
    ).length
  ).toBeGreaterThan(0);
});
test("architecture-release-entry-ratchet: routine capture is allowed only at its frozen call target and count", (): void => {
  const main = 'export function main(){ Bun.write("capture", "entry") }';
  const captured = releaseMutationsOf(
    [{ file: `${HOST}cli.ts`, source: main }],
    { [`${HOST}cli.ts`]: ["main"] }
  );
  expect(fixture(main, "", captured.calls)).toStrictEqual([]);
  expect(
    fixture(main.replace('"capture"', '"marker"'), "", captured.calls).length
  ).toBeGreaterThan(0);
  expect(
    fixture(
      main.replace(
        'Bun.write("capture", "entry")',
        'Bun.write("capture", "entry"); Bun.write("capture", "entry")'
      ),
      "",
      captured.calls
    ).length
  ).toBeGreaterThan(0);
  const template = `export function main(){ Bun.write(\`capture/\${part}\`, "entry") }`;
  const kept = releaseMutationsOf(
    [{ file: `${HOST}cli.ts`, source: template }],
    { [`${HOST}cli.ts`]: ["main"] }
  );
  expect(
    fixture(template.replace("capture/", "marker/"), "", kept.calls).length
  ).toBeGreaterThan(0);
});
