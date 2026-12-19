import { describe, expect, it } from "bun:test";

import { writeWaitChecks } from "./matter-look-commands";

describe("matter-wait-checks-current-state", () => {
  it("writeWaitChecks refuses outside a measured copy", async () => {
    await expect(
      writeWaitChecks("/tmp/out.json", ["matter_00000000c001"])
    ).rejects.toThrow("measured copy");
  });
});
