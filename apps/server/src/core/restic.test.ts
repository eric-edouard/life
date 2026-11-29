import { expect, test } from "bun:test";
import { isNoResticRepository } from "./restic";

test("no repository there: exit 10, or an older restic's words; any other answer is no answer to this question", () => {
  expect(
    isNoResticRepository(
      1,
      "Fatal: repository does not exist: unable to open config file"
    )
  ).toBe(true);
  expect(isNoResticRepository(10, "")).toBe(true);
  expect(isNoResticRepository(0, "")).toBe(false);
  expect(isNoResticRepository(1, "Fatal: wrong password or no key found")).toBe(
    false
  );
});
