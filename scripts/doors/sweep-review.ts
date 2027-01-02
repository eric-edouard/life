import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import { hasPublicationProof } from "../gates/check-trees";
import { parseScriptArgs } from "../shared/script-cli";
import {
  parseMarkdown,
  reviewSectionOf,
  reviewStatusOf,
  runGhOrExit,
} from "./door-helpers";

const ReviewSchema = z
  .object({
    baseRefOid: z.string(),
    body: z.string(),
    headRefOid: z.string(),
    number: z.number(),
    state: z.string(),
  })
  .loose();
type Review = z.infer<typeof ReviewSchema>;

const FOCUSED_DETAIL =
  /^\s*(?:(?:[-*+]|\d+\.)\s+)?(?:\*\*)?(?:Reviewer session|Reviewer|Target ref|Reviewed target|Reviewed base|Reviewed head|Checks|Coverage\s*\/\s*Gaps|Result)(?:\*\*)?:/iu;
const LEGACY_DETAIL =
  /^\s*(?:(?:[-*+]|\d+\.)\s+)?(?:\*\*)?(?:Reviewed-by|Head|Plan|Findings|Fixes after review|Tracked issues|Verdict)(?:\*\*)?:/iu;

const reviewDetailsOf = (
  section: ReturnType<typeof reviewSectionOf>
): string[] => {
  if (section.kind === "focused") {
    const details = section.lines
      .map(({ text }: { text: string }): string => text)
      .filter((line: string): boolean => FOCUSED_DETAIL.test(line));
    return [
      ...(section.count > 1
        ? ["Warning: multiple ## Focused review sections found (ambiguous)."]
        : []),
      ...(details.length > 0
        ? details
        : ["No review fields recorded in ## Focused review."]),
    ];
  }
  if (section.kind === "legacy") {
    const details = section.lines
      .map(({ text }: { text: string }): string => text)
      .filter((line: string): boolean => LEGACY_DETAIL.test(line));
    return [
      "Legacy ## Debt verdict (retired):",
      ...(details.length > 0 ? details : ["No legacy fields recorded."]),
    ];
  }
  return ["No review recorded."];
};

const reviewSummaryOf = (
  pr: Review,
  tree: string,
  hasProof: boolean
): string => {
  const { lines, hasOpenFence } = parseMarkdown(pr.body);
  if (hasOpenFence) {
    throw new Error("Unclosed Markdown fence in PR body");
  }
  const section = reviewSectionOf(lines);
  return [
    `#${pr.number} ${pr.state} · base ${pr.baseRefOid} · current head ${pr.headRefOid}`,
    `Tree ${tree} · head tree only, base freshness unchecked · applicable local proof ${hasProof ? "recorded" : "missing"}`,
    "Reported review only (self-attested historical text). Any head or target move invalidates review.",
    ...reviewDetailsOf(section),
  ].join("\n");
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({ allowPositionals: true });
  const [pr] = positionals;
  if (pr === "summary" && positionals.length === 1) {
    const rows = z
      .array(z.object({ body: z.string() }).loose())
      .parse(JSON.parse(await Bun.stdin.text()));
    for (const row of rows) {
      row.body = reviewStatusOf(row.body);
    }
    process.stdout.write(JSON.stringify(rows));
  } else {
    if (
      !(pr !== undefined && pr !== "" && /^\d+$/u.test(pr)) ||
      positionals.length !== 1
    ) {
      throw new Error("Usage: tools/sweep.sh --review NUMBER");
    }
    const data = ReviewSchema.parse(
      JSON.parse(
        runGhOrExit([
          "pr",
          "view",
          pr,
          "--json",
          "number,state,headRefOid,baseRefOid,body",
        ])
      )
    );
    const tree = gitOut(".", [
      "rev-parse",
      "--verify",
      `${data.headRefOid}^{tree}`,
    ]);
    const files = gitOut(".", [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      `${data.baseRefOid}...${data.headRefOid}`,
    ]).split("\0");
    const summary = reviewSummaryOf(
      data,
      tree,
      hasPublicationProof(".", tree, data.baseRefOid, files)
    );
    process.stdout.write(`${summary}\n`);
  }
}

export { reviewSummaryOf };
