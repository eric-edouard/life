import { expect, test } from "bun:test";
import { voiceStore } from "../test-data/store-fixtures";
import { readNamingContext } from "./naming-day";
import { readPeople } from "./who";

test("voice-refold-naming-context-rejected: naming cannot use a partially replayed voice context", async () => {
  const store = voiceStore();
  store.db.run("update feed_state set refolding = 1");
  const basis = {
    company: new Map(),
    direct: new Map(),
    events: [],
    people: await readPeople(),
    queue: new Map(),
    since: new Date(0),
  };
  await expect(readNamingContext(basis, [], () => store)).rejects.toThrow(
    "voice feed is refolding"
  );
});
