import { expect, test } from "bun:test";
import { BLOCKS } from "../records/answer-blocks";
import { MAIN_BRIEF } from "./main-session";

test("the real main-session brief includes the guide and example of every answer block", () => {
  for (const [kind, spec] of Object.entries(BLOCKS)) {
    expect(MAIN_BRIEF).toContain(
      `\`${kind}\` (${spec.guide}; e.g. \`${JSON.stringify(spec.example)}\`)`
    );
  }
});
