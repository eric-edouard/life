import { describe, expect, it } from "bun:test";

import { COMMAND_TIMEOUT, OTA_FILE, otaBranch } from "./door-ota-fixture.test";

describe("merge-door-scripts-isolated", (): void => {
  it(
    "accepts only a pass for the exact base",
    async (): Promise<void> => {
      const check = otaBranch();
      const wrong = await check([OTA_FILE], true);
      expect(wrong.exitCode).toBe(1);
      expect(wrong.stderr).toContain("lacks matching check evidence");
      expect((await check([OTA_FILE])).exitCode).toBe(0);
    },
    COMMAND_TIMEOUT
  );
});
