import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { execOk } from "@life/server/src/core/proc";
import { parseScriptArgs } from "../shared/script-cli";
import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { isSwiftTest, swiftCommand, swiftPath } from "./swift-baseline";
import { SWIFT_PACKAGES, swiftCacheArgs } from "./swift-check-steps";

const BUILD_TIMEOUT_MS = 1_800_000;
const SCAN_TIMEOUT_MS = 300_000;
const LOCATION = /^(?<capture1>.*):(?<capture2>\d+):\d+$/u;
interface PeripheryFinding {
  hints: string[];
  kind: string;
  location: string;
  name: string;
}

const ensureIndex = async (
  root: string,
  name: string,
  built: string[]
): Promise<void> => {
  if (
    built.includes(name) &&
    (await stat(resolve(`.build/${name}/out/v5`)).then(
      (file) => file.isDirectory(),
      () => false
    ))
  ) {
    return;
  }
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

const findingsOf = (root: string, rows: PeripheryFinding[]): GateFinding[] =>
  rows.flatMap(
    (
      row: PeripheryFinding
    ): { key: string; line: number; message: string; path: string }[] => {
      const location = LOCATION.exec(row.location);
      if (!location) {
        throw new Error(`Invalid Periphery location: ${row.location}`);
      }
      const path = swiftPath(location[1] ?? "");
      if (!path.startsWith(`${root}/`) || isSwiftTest(path)) {
        return [];
      }
      return row.hints.map(
        (
          hint: string
        ): { key: string; line: number; message: string; path: string } => ({
          key: `${path}:${row.kind}:${row.name}:${hint}`,
          line: Number(location[2]),
          message: `Periphery ${hint}: ${row.name}`,
          path,
        })
      );
    }
  );

const readPackageFindings = async (
  root: string,
  name: string,
  built: string[]
): Promise<GateFinding[]> => {
  await ensureIndex(root, name, built);
  // Swift 6.4 stores the index at out/, not debug/index/store.
  const output = await execOk(
    [
      "periphery",
      "scan",
      "--project-root",
      root,
      "--config",
      resolve(".periphery.yml"),
      "--index-store-path",
      resolve(`.build/${name}/out`),
    ],
    { timeout: SCAN_TIMEOUT_MS }
  );
  return findingsOf(root, JSON.parse(output));
};

export const readPeripheryFindings = async (
  names: string[] = SWIFT_PACKAGES.map(
    ([, name]:
      | readonly ["apps/ios/LifeWire", "life-wire"]
      | readonly ["apps/ios/Kit", "kit"]
      | readonly ["apps/mac", "life-mac"]
      | readonly ["apps/voice-quiet", "voice-quiet"]):
      | "life-wire"
      | "kit"
      | "voice-quiet"
      | "life-mac" => name
  ),
  built: string[] = []
): Promise<GateFinding[]> => {
  if (swiftCommand(["periphery", "version"]).trim() !== "3.8.0") {
    throw new Error("Periphery 3.8.0 required");
  }
  const packages = SWIFT_PACKAGES.filter(
    ([, name]:
      | readonly ["apps/ios/LifeWire", "life-wire"]
      | readonly ["apps/ios/Kit", "kit"]
      | readonly ["apps/mac", "life-mac"]
      | readonly ["apps/voice-quiet", "voice-quiet"]): boolean =>
      names.includes(name)
  );
  return (
    await Promise.all(
      packages.map(
        ([root, name]:
          | readonly ["apps/ios/LifeWire", "life-wire"]
          | readonly ["apps/ios/Kit", "kit"]
          | readonly ["apps/mac", "life-mac"]
          | readonly ["apps/voice-quiet", "voice-quiet"]): Promise<
          GateFinding[]
        > => readPackageFindings(root, name, built)
      )
    )
  ).flat();
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: { built: { type: "string", multiple: true } },
    usage:
      "Usage: bun scripts/gates/swift-periphery.ts [package…] [--built package…]",
  });
  const names =
    positionals.length > 0
      ? positionals
      : SWIFT_PACKAGES.map(
          ([, name]:
            | readonly ["apps/ios/LifeWire", "life-wire"]
            | readonly ["apps/ios/Kit", "kit"]
            | readonly ["apps/mac", "life-mac"]
            | readonly ["apps/voice-quiet", "voice-quiet"]):
            | "life-wire"
            | "kit"
            | "voice-quiet"
            | "life-mac" => name
        );
  if (
    [...names, ...(values.built ?? [])].some((name: string): boolean =>
      SWIFT_PACKAGES.every(
        ([, known]:
          | readonly ["apps/ios/LifeWire", "life-wire"]
          | readonly ["apps/ios/Kit", "kit"]
          | readonly ["apps/mac", "life-mac"]
          | readonly ["apps/voice-quiet", "voice-quiet"]): boolean =>
          name !== known
      )
    )
  ) {
    throw new Error("Unknown Swift package");
  }
  try {
    const findings = await readPeripheryFindings(names, values.built);
    runFindingGate((): void =>
      checkFindingBaseline(
        "scripts/gates/periphery-baseline.json",
        findings,
        [],
        SWIFT_PACKAGES.filter(
          ([, name]:
            | readonly ["apps/ios/LifeWire", "life-wire"]
            | readonly ["apps/ios/Kit", "kit"]
            | readonly ["apps/mac", "life-mac"]
            | readonly ["apps/voice-quiet", "voice-quiet"]): boolean =>
            names.includes(name)
        ).map(
          ([root]:
            | readonly ["apps/ios/LifeWire", "life-wire"]
            | readonly ["apps/ios/Kit", "kit"]
            | readonly ["apps/mac", "life-mac"]
            | readonly ["apps/voice-quiet", "voice-quiet"]): string =>
            `${root}/`
        )
      )
    );
  } catch (error) {
    runFindingGate((): never => {
      throw error;
    });
  }
}
