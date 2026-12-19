import { describe, expect, it } from "bun:test";

import { COMMAND_TIMEOUT, OTA_FILE, otaBranch } from "./door-ota-fixture.test";

describe("merge-door-scripts-isolated", (): void => {
  it(
    "refuses signing and mixed changes even with a matching base",
    async (): Promise<void> => {
      const check = otaBranch();
      const signing = await check(["scripts/release/ota-signing.ts"]);
      expect(signing.exitCode).toBe(1);
      expect(signing.stderr).toContain("lacks matching check evidence");
      const mixed = await check([OTA_FILE, "scripts/gates/check.ts"]);
      expect(mixed.exitCode).toBe(1);
      expect(mixed.stderr).toContain("lacks matching check evidence");
    },
    COMMAND_TIMEOUT
  );
});
