import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import {
  lintSuppressionShardOf,
  mergeLintSuppressionShards,
  readLintSuppressions,
  withLintSuppressionsFile,
  writeLintSuppressions,
} from "./lint-suppressions";

describe("lint-suppressions sharding", () => {
  test("maps file paths deterministically to area shards", () => {
    expect(lintSuppressionShardOf("apps/server/src/agent-service/run.ts")).toBe(
      "apps-server-agent.json"
    );
    expect(
      lintSuppressionShardOf("apps/server/src/agent-service-reads/x.ts")
    ).toBe("apps-server-agent.json");
    expect(lintSuppressionShardOf("apps/server/src/host/cli.ts")).toBe(
      "apps-server-host.json"
    );
    expect(lintSuppressionShardOf("apps/server/src/memory/fold.ts")).toBe(
      "apps-server-memory.json"
    );
    expect(lintSuppressionShardOf("apps/server/src/sources/mail.ts")).toBe(
      "apps-server-sources.json"
    );
    expect(lintSuppressionShardOf("apps/server/src/core/git.ts")).toBe(
      "apps-server-other.json"
    );
    expect(lintSuppressionShardOf("scripts/gates/baselines.ts")).toBe(
      "scripts.json"
    );
    expect(lintSuppressionShardOf("apps/design/src/catalog.ts")).toBe(
      "other.json"
    );
  });

  test("rejects duplicate file keys across shards", () => {
    expect(() =>
      mergeLintSuppressionShards([
        {
          data: { "scripts/a.ts": { "eslint/eqeqeq": { count: 1 } } },
          name: "scripts.json",
        },
        {
          data: { "scripts/a.ts": { "eslint/eqeqeq": { count: 1 } } },
          name: "other.json",
        },
      ])
    ).toThrow('Duplicate lint suppression key "scripts/a.ts"');
  });

  test("round-trips shards, writes back pruned entries, and cleans up temp files", () => {
    using ws = testWorkspace();
    const dir = join(ws.path, "lint-suppressions");
    const initial = {
      "apps/server/src/host/cli.ts": { "eslint/eqeqeq": { count: 2 } },
      "scripts/gates/baselines.ts": { "eslint/eqeqeq": { count: 1 } },
    };
    writeLintSuppressions(initial, dir);
    expect(readLintSuppressions(dir)).toStrictEqual(initial);

    let capturedPath = "";
    withLintSuppressionsFile(
      (tempPath) => {
        capturedPath = tempPath;
        expect(existsSync(tempPath)).toBe(true);
        const data = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(readFileSync(tempPath, "utf8")));
        delete data["scripts/gates/baselines.ts"];
        writeFileSync(tempPath, `${JSON.stringify(data, undefined, 2)}\n`);
      },
      { dir, writeBack: true }
    );

    expect(existsSync(capturedPath)).toBe(false);
    expect(existsSync(join(dir, "scripts.json"))).toBe(false);
    expect(readLintSuppressions(dir)).toStrictEqual({
      "apps/server/src/host/cli.ts": { "eslint/eqeqeq": { count: 2 } },
    });
  });
});
