import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import emptyProject from "./periphery-project.json" with { type: "json" };
import { isSwiftTest, swiftCommand, swiftPath } from "./swift-baseline";
import {
  phoneBuildCommand,
  SWIFT_PACKAGES,
  swiftCacheArgs,
} from "./swift-check-steps";

const BUILD_TIMEOUT_MS = 1_800_000;
const SCAN_TIMEOUT_MS = 300_000;
const LOCATION = /^(?<path>.*):(?<line>\d+):\d+$/u;
interface PeripheryFinding {
  hints: string[];
  kind: string;
  location: string;
  name: string;
}

/** Incremental: a no-op when the check's own Swift steps just built. */
const buildPackage = async (root: string, name: string): Promise<void> => {
  // Sparkle is fetched and verified by the existing packaging door, never launched.
  if (name === "life-mac") {
    await execOk(["bun", "scripts/packaging/app.ts", "--sparkle"], {
      timeout: 120_000,
    });
  }
  await execOk(
    [
      "tools/heavy.sh",
      "swift",
      "build",
      "--package-path",
      root,
      "--scratch-path",
      resolve(`.build/${name}`),
      "--cache-path",
      resolve(process.env.HOME ?? "", "Library/Caches/life-spm"),
      "--build-tests",
      "--jobs",
      "2",
      ...swiftCacheArgs(),
    ],
    { timeout: BUILD_TIMEOUT_MS }
  );
};

const findingsOf = (rows: PeripheryFinding[]): GateFinding[] =>
  rows.flatMap((row: PeripheryFinding): GateFinding[] => {
    const location = LOCATION.exec(row.location);
    if (!location) {
      throw new Error(`Invalid Periphery location: ${row.location}`);
    }
    const path = swiftPath(location.groups?.path ?? "");
    if (!path.startsWith("apps/") || isSwiftTest(path)) {
      return [];
    }
    return row.hints.map((hint: string): GateFinding => ({
      key: `${path}:${row.kind}:${row.name}:${hint}`,
      line: Number(location.groups?.line),
      message: `Periphery ${hint}: ${row.name}`,
      path,
    }));
  });

const hasPath = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** Every client's index store, built or incrementally refreshed (reused when already built in the same run). */
const buildIndexes = async (shouldReuseIndexes = false): Promise<string[]> => {
  const checks = await Promise.all(
    SWIFT_PACKAGES.map(
      async (entry: (typeof SWIFT_PACKAGES)[number]): Promise<boolean> =>
        shouldReuseIndexes && (await hasPath(resolve(`.build/${entry[1]}/out`)))
    )
  );
  const missingPackages = SWIFT_PACKAGES.filter(
    (_, index: number): boolean => checks[index] !== true
  );
  if (missingPackages.length > 0) {
    await Promise.all(
      missingPackages.map(
        ([root, name]: (typeof SWIFT_PACKAGES)[number]): Promise<void> =>
          buildPackage(root, name)
      )
    );
  }
  const phoneIndex = resolve(".build/DerivedData/Index.noindex/DataStore");
  if (!(shouldReuseIndexes && (await hasPath(phoneIndex)))) {
    await execOk(["tools/heavy.sh", ...phoneBuildCommand()], {
      timeout: BUILD_TIMEOUT_MS,
    });
  }
  return [
    ...SWIFT_PACKAGES.map(([, name]: (typeof SWIFT_PACKAGES)[number]): string =>
      resolve(`.build/${name}/out`)
    ),
    phoneIndex,
  ];
};

const scan = async (indexstores: string[]): Promise<PeripheryFinding[]> => {
  const folder = await mkdtemp(join(tmpdir(), "life-periphery-"));
  try {
    const project = join(folder, "project.json");
    // The extensions' principal classes are named only in their Info.plists.
    const plists = await Array.fromAsync(
      new Bun.Glob("apps/ios/{*,Watch/*}/Info.plist").scan(".")
    );
    await writeFile(
      project,
      JSON.stringify({
        ...emptyProject,
        indexstores,
        plists: plists.map((path: string): string => resolve(path)),
      })
    );
    const output = await execOk(
      [
        "periphery",
        "scan",
        "--config",
        resolve(".periphery.yml"),
        "--generic-project-config",
        project,
      ],
      { timeout: SCAN_TIMEOUT_MS }
    );
    const PeripheryFindingSchema = z.object({
      hints: z.array(z.string()),
      kind: z.string(),
      location: z.string(),
      name: z.string(),
    });
    const rows: PeripheryFinding[] = PeripheryFindingSchema.array().parse(
      JSON.parse(output)
    );
    return rows;
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

/** One scan over every client's index: only then is an unused `public` in Kit or LifeWire really unused. */
export const readPeripheryFindings = async (
  shouldReuseIndexes = false
): Promise<GateFinding[]> => {
  if (swiftCommand(["periphery", "version"]).trim() !== "3.8.0") {
    throw new Error("Periphery 3.8.0 required");
  }
  return findingsOf(await scan(await buildIndexes(shouldReuseIndexes)));
};

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      "reuse-indexes": { type: "boolean" },
    },
    usage: "Usage: bun scripts/gates/swift-periphery.ts [--reuse-indexes]",
  });
  try {
    const findings = await readPeripheryFindings(
      Boolean(values["reuse-indexes"])
    );
    runFindingGate((): void =>
      checkFindingBaseline("scripts/gates/periphery-baseline.json", findings)
    );
  } catch (error) {
    runFindingGate((): never => {
      throw error;
    });
  }
}
