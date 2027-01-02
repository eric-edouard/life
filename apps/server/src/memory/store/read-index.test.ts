import { expect, test } from "bun:test";

import { readIndex } from "./read-index";

test("readIndex takes no async read: the index closes when the read returns", () => {
  // @ts-expect-error a promise would settle after the index is closed (`bun run check` types this file)
  const refused = () => readIndex(() => Promise.resolve(1));
  expect(refused).toBeFunction();
});
