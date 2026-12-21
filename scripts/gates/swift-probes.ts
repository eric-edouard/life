import { parseScriptArgs } from "../shared/script-cli";
import { runFindingGate } from "./findings-baseline";
import { swiftCommand } from "./swift-baseline";

const PROBES: Record<string, string[]> = {
  "background-budget": [
    "rg",
    "-n",
    "--no-heading",
    "BGTaskScheduler|Timer\\.publish|Task\\.sleep",
    "apps/ios/Kit/Sources",
  ],
  catches: [
    "ast-grep",
    "run",
    "-l",
    "swift",
    "-k",
    "catch_block",
    "--json=compact",
    "apps/mac",
    "apps/voice-quiet",
  ],
  "client-state": [
    "rg",
    "-n",
    "--no-heading",
    "var .*:\\s*\\[.*:.*\\]|var .*Cache",
    "apps/ios/Kit/Sources",
  ],
  "failure-tests": [
    "rg",
    "-n",
    "--no-heading",
    "@Test|func test",
    "apps/mac/Tests",
    "apps/voice-quiet/Tests",
  ],
  "kit-data": [
    "ast-grep",
    "run",
    "-l",
    "swift",
    "-p",
    "func $F($$$P) async throws -> Data { $$$B }",
    "--json=compact",
    "apps/ios/Kit/Sources",
  ],
  "supervision-tests": [
    "rg",
    "-n",
    "--no-heading",
    "crash|sleep|update|rollback",
    "apps/mac/Tests",
    "apps/voice-quiet/Tests",
  ],
};

runFindingGate(() => {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage: `Usage: bun scripts/gates/swift-probes.ts <${Object.keys(PROBES).join("|")}>`,
  });
  const command =
    positionals.length === 1 ? PROBES[positionals[0] ?? ""] : undefined;
  if (!command) {
    throw new Error(`Choose a Swift probe: ${Object.keys(PROBES).join(", ")}`);
  }
  const output = swiftCommand(command, [0, 1]);
  if (command[0] === "ast-grep") {
    const rows = JSON.parse(output) as {
      file: string;
      range: { start: { line: number } };
      text: string;
    }[];
    for (const row of rows) {
      console.log(
        `${row.file}:${row.range.start.line + 1}:${row.text.replaceAll(/\s+/g, " ")}`
      );
    }
  } else {
    process.stdout.write(output);
  }
});
