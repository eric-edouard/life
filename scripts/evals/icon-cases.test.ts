import { describe, expect, it, spyOn } from "bun:test";

import * as spending from "../../apps/server/src/host/status/spending";
import { CASES, runIconCasesCli, STEP_CASES } from "./icon-cases";

describe("icon-fixture-check-in-process", (): void => {
  it("icon-fixture-check-in-process: --check validates all icon fixtures in-process without querying any provider or spend guard", async (): Promise<void> => {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (): Promise<Response> => {
          throw new Error("provider read in fixture validation");
        },
        { preconnect: (): void => undefined }
      )
    );
    const spendSpy = spyOn(spending, "spendGuard").mockRejectedValue(
      new Error("spend guard reached in fixture validation")
    );
    try {
      const summary = await runIconCasesCli(["--check"]);
      expect([
        summary,
        fetchSpy.mock.calls.length,
        spendSpy.mock.calls.length,
      ]).toStrictEqual([
        `icon fixtures valid: ${CASES.length + STEP_CASES.length}`,
        0,
        0,
      ]);
    } finally {
      fetchSpy.mockRestore();
      spendSpy.mockRestore();
    }
  });
});
