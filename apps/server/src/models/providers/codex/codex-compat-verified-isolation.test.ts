import { describe, expect, it } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "../../../core/paths";
import { isMac } from "../../../core/platform";
import { CODEX } from "../../../test-data/codex-fixture";
import {
  resolveTrustedCodexBinary,
  stageAndVerifyCodexBinary,
} from "./codex-trust";
import type { CodexVerificationReport } from "./codex-verify";
import { probeCodexBinary } from "./codex-verify";

const PRIVATE_DIR_MODE = 0o700;
const PROBE_INPUT_TOKENS = 12;
const PROBE_CACHED_TOKENS = 4;
const PROBE_OUTPUT_TOKENS = 6;

const resolveVerifiedCodexBinary = async (
  stagingRoot: string
): Promise<string | undefined> => {
  const local = await resolveTrustedCodexBinary({
    publisherCache: new Map(),
    stagingRoot,
  });
  if (local.ok) {
    return local.binary.stagedPath;
  }
  const bundled = await stageAndVerifyCodexBinary(join(LIFE_CODE_DIR, CODEX), {
    publisherCache: new Map(),
    stagingRoot,
  });
  return bundled.ok ? bundled.binary.stagedPath : undefined;
};

const summarizeProbe = (
  r: CodexVerificationReport
): {
  exitCode: number;
  finalText: string;
  isStrictOk: boolean;
  leakedSentinels: string[];
  persistedSessions: string[];
  tokens: CodexVerificationReport["tokens"];
  unexpectedExecuted: string[];
} => ({
  exitCode: r.exitCode,
  finalText: r.finalText,
  isStrictOk: r.ok,
  leakedSentinels: r.leakedSentinels,
  persistedSessions: r.persistedSessions,
  tokens: r.tokens,
  unexpectedExecuted: r.executedTools,
});

const EXPECTED_PROBE_SUMMARY: ReturnType<typeof summarizeProbe> = {
  exitCode: 0,
  finalText: '{"ok":true}',
  isStrictOk: true,
  leakedSentinels: [],
  persistedSessions: [],
  tokens: {
    cached: PROBE_CACHED_TOKENS,
    input: PROBE_INPUT_TOKENS,
    output: PROBE_OUTPUT_TOKENS,
  },
  unexpectedExecuted: [],
};

const probeBothModes = (binPath: string): Promise<CodexVerificationReport[]> =>
  Promise.all([
    probeCodexBinary(binPath, {
      callerMode: "memory",
      effort: "low",
      model: "gpt-6.1-sol",
    }),
    probeCodexBinary(binPath, {
      callerMode: "voice",
      effort: "low",
      model: "gpt-6.1-sol",
    }),
  ]);

describe.skipIf(!isMac)(
  "local-codex-compatibility: verified binary loopback isolation",
  (): void => {
    // Run bundled and staged probes in separate cases so their catalog reads don't compete.
    it("codex-zero-tools: bundled Sol refuses tools in memory and voice", async (): Promise<void> => {
      const reports = await probeBothModes(join(LIFE_CODE_DIR, CODEX));
      for (const report of reports) {
        expect(report.ok, report.detail).toBe(true);
      }
    });
    it("verifies hardened memory + voice isolation including collaboration.spawn_agent", async (): Promise<void> => {
      const dir = await mkdtemp(join(tmpdir(), "life-codex-live-"));
      await chmod(dir, PRIVATE_DIR_MODE);
      try {
        const verifiedPath = await resolveVerifiedCodexBinary(dir);
        expect(verifiedPath).toBeDefined();
        const reports = await probeBothModes(verifiedPath ?? "");
        expect(reports.map(summarizeProbe)).toStrictEqual([
          EXPECTED_PROBE_SUMMARY,
          EXPECTED_PROBE_SUMMARY,
        ]);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    });
  }
);
