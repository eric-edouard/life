import { describe, expect, it } from "bun:test";

import { reviewStatusOf } from "./door-helpers";
import { reviewSummaryOf } from "./sweep-review";

const EXCLUDED = /forged|unrelated|still fenced/u;
const SHA_LEN = 40;
const BASE = "1".repeat(SHA_LEN);
const HEAD = "a".repeat(SHA_LEN);

const BASE_PR = {
  baseRefOid: "base",
  body: [
    "~~~",
    "## Focused review",
    "Reviewed head: forged",
    "```",
    "## Focused review",
    "Reviewed head: still fenced",
    "~~~",
    "## Focused review",
    "Reviewer: openai/gpt-6.3-astra",
    "Reviewer session: rev-session-2",
    "Target ref: origin/main",
    `Reviewed target: origin/main ${BASE}`,
    `Reviewed base: ${BASE}`,
    `Reviewed head: ${HEAD}`,
    "Checks: bun run check passed",
    "Coverage / Gaps: full diff + callers/tests checked; no gaps",
    "Result: clear",
    "## Other",
    "Reviewed head: unrelated",
  ].join("\n"),
  headRefOid: "current",
  number: 7,
  state: "OPEN",
};

describe("review handoff", () => {
  it("reads only the review result even when a smoke test reports clear", () => {
    const body = BASE_PR.body.replace("Result: clear", "Result: blocked");
    expect(reviewStatusOf(`Result: clear\n${body}`)).toBe("not clear");
    expect(
      reviewStatusOf(
        BASE_PR.body.replace(
          "Result: clear",
          "Result: clear\n- [P1] unresolved"
        )
      )
    ).toBe("not clear");
    expect(
      reviewStatusOf(`${BASE_PR.body}\n## Follow-ups\n- [ ] [P1] unresolved`)
    ).toBe("not clear");
    expect(reviewStatusOf(BASE_PR.body)).toBe("review: clear");
  });
  it("reports focused review fields and ignores fenced or outside examples", () => {
    const summary = reviewSummaryOf(BASE_PR, "tree", false);
    expect(summary).toContain("current head current");
    expect(summary).toContain("Reviewer session: rev-session-2");
    expect(summary).toContain("Result: clear");
    expect(summary).toContain("proof missing");
    expect(summary).toContain("base freshness unchecked");
    expect(summary).toContain("self-attested");
    expect(summary).not.toMatch(EXCLUDED);
  });

  it("flags legacy debt verdicts and reports absent reviews", () => {
    const legacy = reviewSummaryOf(
      {
        ...BASE_PR,
        body: "## Debt verdict\nHead: legacy-head\nVerdict: debt reduced",
      },
      "tree",
      true
    );
    expect(legacy).toContain("Legacy ## Debt verdict");
    expect(legacy).toContain("Verdict: debt reduced");
    expect(reviewSummaryOf({ ...BASE_PR, body: "" }, "tree", true)).toContain(
      "No review recorded"
    );
  });
});
