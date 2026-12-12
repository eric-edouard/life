import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// Spawning real OS subprocesses inside app/package unit tests drives slow tails and exposed Bun's #1650 hang.
// Existing calls are capped per file and can only shrink (tracked in `scripts/gates/baselines.ts`); new files start at 0.
const SUBPROCESS =
  /\bBun\s*\.\s*spawn(?:Sync)?\(|(?<![\w$]|\.\s*)(?:(?:child_process|cp)\s*\.\s*)?(?:spawn|spawnSync|execFile|execFileSync|execSync|execOk)\(/gu;
const COMMENT = /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gmu;
const HOW_TO =
  "inject a fake runner/process boundary instead of spawning real OS subprocesses in unit tests";

const CAPS: Record<string, number> = {
  "apps/server/src/agent-service/agent-service.test.ts": 1,
  "apps/server/src/agent-service/main-session/main-session-design.test.ts": 3,
  "apps/server/src/agent-service/moves/continue-on-mac.test.ts": 4,
  "apps/server/src/agent-service/runtimes/codex/codex-sessions.test.ts": 1,
  "apps/server/src/agent-service/runtimes/pi/pi-extension.test.ts": 2,
  "apps/server/src/agent-service/runtimes/pi/pi-runtime-session.test.ts": 2,
  "apps/server/src/agent-service/runtimes/pi/pi-runtime.test.ts": 1,
  "apps/server/src/agent-service/runtimes/pi/pi-terminal.test.ts": 1,
  "apps/server/src/agent-service/runtimes/provider-pause.test.ts": 1,
  "apps/server/src/agent-service/test-support/runtime-fakes.test.ts": 1,
  "apps/server/src/agent-service/wakes/wake-recovery.test.ts": 1,
  "apps/server/src/core/clock.test.ts": 2,
  "apps/server/src/core/files.test.ts": 1,
  "apps/server/src/core/hash.test.ts": 1,
  "apps/server/src/core/lock.test.ts": 1,
  "apps/server/src/core/paths.test.ts": 1,
  "apps/server/src/core/proc.test.ts": 2,
  "apps/server/src/core/settings.test.ts": 1,
  "apps/server/src/core/sqlite.test.ts": 2,
  "apps/server/src/host/backups/export.test.ts": 1,
  "apps/server/src/host/backups/restore.test.ts": 1,
  "apps/server/src/host/cli-owner-writes.test.ts": 1,
  "apps/server/src/host/commands/bridge-command.test.ts": 1,
  "apps/server/src/host/http/oauth-lock.test.ts": 1,
  "apps/server/src/host/messaging/bridges.test.ts": 1,
  "apps/server/src/host/night/nightly.test.ts": 2,
  "apps/server/src/host/setup/init.test.ts": 1,
  "apps/server/src/memory/identity/read-truth.test.ts": 1,
  "apps/server/src/memory/matters/matter-index.test.ts": 2,
  "apps/server/src/memory/pages/pages-batches.test.ts": 1,
  "apps/server/src/memory/pages/status-inputs.test.ts": 1,
  "apps/server/src/memory/units/message-files.test.ts": 2,
  "apps/server/src/models/prompt-metadata.test.ts": 1,
  "apps/server/src/test-data/only-in-tests.test.ts": 1,
  "apps/voice-server/scripts/build-server-native.test.ts": 2,
  "apps/voice-server/src/store/custody-crash.test.ts": 1,
};

const scanFile = async (
  file: string
): Promise<{ file: string; hits: string[] }> => {
  const source = await Bun.file(join(LIFE_CODE_DIR, file)).text();
  const code = source.replace(COMMENT, (comment): string =>
    comment.replace(/[^\n]/gu, " ")
  );
  const hits = [...code.matchAll(SUBPROCESS)].map(
    (match): string =>
      `${file}:${code.slice(0, match.index).split("\n").length}: ${match[0].replace(/\s+/gu, "")}`
  );
  return { file, hits };
};

describe("test-spawns", (): void => {
  it("no new unit test spawns OS subprocesses: CAPS holds each older file's exact count", async (): Promise<void> => {
    const files = repoFiles(
      LIFE_CODE_DIR,
      ["apps", "packages"],
      [".test.ts", ".test.tsx"]
    );
    const scanned = await Promise.all(files.map(scanFile));
    const counts = Object.fromEntries(
      scanned
        .filter((entry): boolean => entry.hits.length > 0)
        .map((entry): [string, number] => [entry.file, entry.hits.length])
    );
    const over = scanned.flatMap((entry): string[] =>
      entry.hits.length > (CAPS[entry.file] ?? 0) ? entry.hits : []
    );
    expect(over.length === 0 ? "" : `${over.join("\n")}\n${HOW_TO}`).toBe("");
    expect(counts).toStrictEqual(CAPS);
  });
});
