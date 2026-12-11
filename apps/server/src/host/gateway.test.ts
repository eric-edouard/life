import { expect, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as lock from "../core/lock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as todoList from "../todo-list/backend";
import { gateway } from "./gateway";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as http from "./http/server";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as runningCode from "./processes/running-code";

test("the gateway serves the phone's path in, says whether Life can act, and returns on new code", async (): Promise<void> => {
  const spies = [
    spyOn(runningCode, "readRunning").mockReturnValue("same"),
    spyOn(runningCode, "untilNewCode").mockResolvedValue(undefined),
    spyOn(http, "serve").mockImplementation(() => undefined),
    spyOn(todoList, "checks").mockResolvedValue([]),
    // The service lock is the machine's: a test takes none.
    spyOn(lock, "hold").mockResolvedValue(undefined),
  ];
  try {
    expect(await gateway()).toStrictEqual({ state: "restarting" });
    expect(http.serve).toHaveBeenCalledTimes(1);
  } finally {
    for (const s of spies) {
      s.mockRestore();
    }
  }
});
