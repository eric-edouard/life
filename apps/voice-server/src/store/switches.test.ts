import { expect, test } from "bun:test";

import { processingSwitches } from "@voice/db/schema";

import { testDb } from "../test-support/testing";
import { loadSwitches, setSwitches } from "./switches";

test("dictation-default-is-mac: mac-only-field-dictation ignores even an old instant preference", () => {
  const store = testDb();
  try {
    setSwitches(store.db, { transcriber: "local" });
    store.db
      .update(processingSwitches)
      .set({ dictationHeard: "instant" })
      .run();
    expect(loadSwitches(store.db)).not.toHaveProperty("dictationHeard");
    expect(setSwitches(store.db, { ai: true }).after.transcriber).toBe("local");
    store.db.delete(processingSwitches).run();
    expect(loadSwitches(store.db)).not.toHaveProperty("dictationHeard");
    expect(loadSwitches(store.db).transcriber).toBe("local");
  } finally {
    store.drop();
  }
});

test("legacy speech or scribe switch rows read as local without rewriting the database", () => {
  const store = testDb();
  try {
    setSwitches(store.db, { transcriber: "local" });
    for (const legacy of ["scribe", "speech"]) {
      store.db.$client.run(
        `update processing_switches set transcriber = '${legacy}' where id = 1`
      );
      expect(loadSwitches(store.db).transcriber).toBe("local");
      expect(
        store.db.$client
          .query("select transcriber from processing_switches where id = 1")
          .get()
      ).toEqual({ transcriber: legacy });
    }
  } finally {
    store.drop();
  }
});

test("instant detection starts on and a saved opt-out survives other settings and reload", () => {
  const store = testDb();
  try {
    expect(setSwitches(store.db, { ai: true }).after.heyLife).toBe(true);
    setSwitches(store.db, { heyLife: false });
    setSwitches(store.db, { ai: false });
    expect(loadSwitches(store.db).heyLife).toBe(false);
  } finally {
    store.drop();
  }
});
