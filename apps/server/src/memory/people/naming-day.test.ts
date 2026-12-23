import { expect, spyOn, test } from "bun:test";

import { voiceStore } from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { readNamingContext } from "./naming-day";
import { readPeople } from "./read-people";

test("voice-refold-naming-context-rejected: naming cannot use a partially replayed voice context", async () => {
  const sources = await import("../units/sources");
  const on = spyOn(sources, "listening").mockReturnValue(true);
  const store = voiceStore();
  voiceDbOf(store).run("update feed_state set refolding = 1");
  const basis = {
    company: new Map(),
    direct: new Map(),
    events: [],
    people: await readPeople(),
    queue: new Map(),
    since: new Date(0),
  };
  try {
    await expect(readNamingContext(basis, [], () => store)).rejects.toThrow(
      "Life is rebuilding its recordings"
    );
  } finally {
    on.mockRestore();
  }
});
