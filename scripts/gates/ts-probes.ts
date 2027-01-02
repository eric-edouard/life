// Harvest probes emit candidates, never a pass/fail judgment about the code.

import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import probes from "./ts-probes.json";

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  usage: "Usage: bun scripts/gates/ts-probes.ts <1..62>",
});
const probe = probes.find((row) => String(row.id) === positionals[0]);
if (!probe) {
  process.stderr.write(
    "scripts/gates/ts-probes.ts:1: expected probe id 1..62\n"
  );
  process.exitCode = 2;
} else {
  const result = execSyncResult(
    probe.command[0] === "ast-grep"
      ? [...probe.command, "--json=compact"]
      : probe.command
  );
  const isRg = probe.command[0] === "rg";
  if (result.code > 1) {
    process.stderr.write(
      `scripts/gates/ts-probes.ts:1: ${result.stderr.trim()}\n`
    );
    process.exitCode = result.code;
  } else if (isRg) {
    process.stdout.write(result.stdout);
  } else {
    const rows = z
      .array(
        z.object({
          file: z.string(),
          range: z.object({ start: z.object({ line: z.number() }) }),
          text: z.string(),
        })
      )
      .parse(JSON.parse(result.stdout || "[]"));
    for (const row of rows) {
      process.stdout.write(
        `${row.file}:${row.range.start.line + 1}:${row.text.replaceAll(/\s*\n\s*/g, " ")}\n`
      );
    }
  }
}
