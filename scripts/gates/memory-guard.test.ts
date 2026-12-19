import { expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";

test("memory-guard-shared-thresholds: Bash and zsh share boundaries and unavailable-reading defaults", () => {
  using dir = testWorkspace();
  for (const shell of ["bash", "zsh"]) {
    for (const [free, swap, blocked] of [
      [9, 0, true],
      [10, 20_000, false],
      [100, 20_001, true],
      ["", "", false],
    ] as const) {
      for (const [name, output] of [
        [
          "memory_pressure",
          free === "" ? "" : `System-wide memory free percentage: ${free}%`,
        ],
        ["sysctl", swap === "" ? "" : `total = 200 used = ${swap}M free = 0`],
      ]) {
        const path = join(dir.path, name as string);
        writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
        chmodSync(path, 0o755);
      }
      const result = Bun.spawnSync(
        [
          shell,
          "-c",
          "source tools/memory-guard.sh; read_memory_guard; is_memory_blocked",
        ],
        {
          env: { ...process.env, PATH: `${dir.path}:${process.env.PATH}` },
        }
      );
      expect(result.exitCode === 0).toBe(blocked);
    }
  }
});
