import { expect, spyOn, test } from "bun:test";

import * as git from "../core/git";
import * as lock from "../core/lock";
import * as settingsFile from "../core/settings";
import * as todoList from "../todo-list/backend";
import { gateway } from "./gateway";
import * as http from "./http/server";
import * as runningCode from "./processes/running-code";

test("the gateway serves the phone's path in, says whether Life can act, and returns on new code", async (): Promise<void> => {
  const spies = [
    spyOn(runningCode, "untilNewCodeOrSources").mockResolvedValue(undefined),
    // An update's old settings, not converted yet: never read before the gateway converts them.
    spyOn(settingsFile, "settings").mockImplementation(() => {
      throw new Error("Unrecognized key");
    }),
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

test("the gateway outlives settings it can't read yet, and restarts on new code or sources", async () => {
  let sources: string[] | undefined;
  let code = "one";
  let waits = 0;
  const kept = settingsFile.settings();
  const spies = [
    spyOn(git, "codeAt").mockImplementation(() => code),
    spyOn(settingsFile, "settings").mockImplementation(() => {
      if (!sources) {
        throw new Error("Unrecognized key");
      }
      return { ...kept, sources };
    }),
    spyOn(Bun, "sleep").mockImplementation(() => {
      waits += 1;
      // Converted during the first wait; he turns one more on during the third.
      sources = waits < 3 ? ["notes"] : ["notes", "mail"];
      return Promise.resolve();
    }),
  ];
  try {
    await runningCode.untilNewCodeOrSources("one", "/code");
    expect(waits).toBe(3);
    code = "two";
    await runningCode.untilNewCodeOrSources("one", "/code");
    expect(waits).toBe(3);
  } finally {
    for (const s of spies) {
      s.mockRestore();
    }
  }
});
