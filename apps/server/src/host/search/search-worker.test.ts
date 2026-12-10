import { expect, test } from "bun:test";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import type { Reader } from "../../memory/corrections/visibility";
import { searchFor } from "./search-worker";

test("the worker searches without what is hidden from the reader its message names", async () => {
  const reader = { id: "agt_one", kind: "agent" as const };
  const asked: Reader[] = [];
  let seen: unknown;
  await searchFor(
    { range: {}, reader, words: "lantern" },
    (words, _range, hiddenOf) => {
      expect(words).toBe("lantern");
      seen = hiddenOf?.();
      return Promise.resolve("");
    },
    (r) => {
      asked.push(r);
      return NO_DELETIONS;
    }
  );
  expect(seen).toBe(NO_DELETIONS);
  expect(asked).toEqual([reader]);
});
