import { describe, expect, it } from "bun:test";

import { TIMEOUT_MS } from "./check-runner-fixture";
import { runInvalidatedCheck } from "./check-runner-requeue-fixture";

describe("invalidated-light-check", (): void => {
  if (process.platform !== "darwin") {
    return;
  }
  it(
    "releases light for a quick job before requeuing a stale branch check",
    async (): Promise<void> => {
      const runner = [process.execPath, "--no-env-file"];
      expect(await runInvalidatedCheck(runner, false)).toStrictEqual([
        "light",
        "light",
        "default",
      ]);
    },
    TIMEOUT_MS
  );
});
