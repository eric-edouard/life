import { expect, test } from "bun:test";
import { processingSwitches } from "@voice/db/schema";
import { testDb } from "../test-support/testing";
import { loadSwitches } from "./switches";

test("dictation-default-is-mac: a fresh row and no row both hear dictation on the Mac", () => {
  const store = testDb();
  try {
    expect(loadSwitches(store.db).dictationHeard).toBe("mac");
    store.db.delete(processingSwitches).run();
    expect(loadSwitches(store.db).dictationHeard).toBe("mac");
  } finally {
    store.drop();
  }
});
