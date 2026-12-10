import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { resolve } from "node:path";

import { isSwiftTest, swiftCommand, swiftPath } from "./swift-baseline";

const LOCATION = /^(.*):(\d+):\d+$/;
const PACKAGES = [
  ["apps/ios/LifeWire", "life-wire"],
  ["apps/ios/Kit", "kit"],
  ["apps/mac", "life-mac"],
  ["apps/mac-quiet", "mac-quiet"],
] as const;
interface PeripheryFinding {
  hints: string[];
  kind: string;
  location: string;
  name: string;
}

export function readPeripheryFindings(): GateFinding[] {
  if (swiftCommand(["periphery", "version"]).trim() !== "3.8.0") {
    throw new Error("Periphery 3.8.0 required");
  }
  const findings: GateFinding[] = [];
  for (const [root, name] of PACKAGES) {
    // Sparkle is fetched and verified by the existing packaging door, never launched.
    if (name === "life-mac") {
      swiftCommand(["bun", "scripts/packaging/app.ts", "--sparkle"]);
    }
    const scratch = resolve(`.build/periphery/${name}`);
    swiftCommand([
      "tools/heavy.sh",
      "swift",
      "build",
      "--package-path",
      root,
      "--scratch-path",
      scratch,
      "--cache-path",
      resolve(process.env.HOME ?? "", "Library/Caches/life-spm"),
      "--build-tests",
      "--jobs",
      "8",
    ]);
    // Swift 6.4 stores the index at out/, not debug/index/store.
    const rows = JSON.parse(
      swiftCommand([
        "periphery",
        "scan",
        "--project-root",
        root,
        "--config",
        resolve(".periphery.yml"),
        "--index-store-path",
        `${scratch}/out`,
      ])
    ) as PeripheryFinding[];
    for (const row of rows) {
      const location = LOCATION.exec(row.location);
      if (!location) {
        throw new Error(`Invalid Periphery location: ${row.location}`);
      }
      const path = swiftPath(location[1] ?? "");
      if (!path.startsWith(`${root}/`) || isSwiftTest(path)) {
        continue;
      }
      for (const hint of row.hints) {
        findings.push({
          key: `${path}:${row.kind}:${row.name}:${hint}`,
          line: Number(location[2]),
          message: `Periphery ${hint}: ${row.name}`,
          path,
        });
      }
    }
  }
  return findings;
}
if (import.meta.main) {
  runFindingGate(() =>
    checkFindingBaseline(
      "scripts/gates/periphery-baseline.json",
      readPeripheryFindings()
    )
  );
}
