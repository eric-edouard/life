import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { checkboxesOf } from "./door-helpers";

const REFERENCE =
  /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/\d+(?:#issuecomment-\d+)?|#\d+\b/g;

export function closureEvidenceOf(
  body: string,
  resolve: (reference: string) => string | undefined
): { comment: string; errors: string[] } {
  const errors: string[] = [];
  const proofs = checkboxesOf(body).flatMap(({ line, text: box, isTicked }) => {
    if (!isTicked) {
      return [];
    }
    const references = box.match(REFERENCE) ?? [];
    const links = references
      .map(resolve)
      .filter((link): link is string => Boolean(link));
    if (links.length === 0) {
      errors.push(
        `ticked checkbox at line ${line} has no verified PR, closed issue or comment proof: ${box}`
      );
    }
    return [`- ${box}: ${links.join(", ")}`];
  });
  return {
    comment: [
      "Closure evidence (checked against origin/main):",
      ...proofs,
    ].join("\n"),
    errors,
  };
}

const EvidenceRecordSchema = z.object({
  html_url: z.string().optional(),
  merged_at: z.string().nullish(),
  pull_request: z.object({ url: z.string() }).optional(),
  state: z.string().optional(),
  state_reason: z.string().nullish(),
});
type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>;
const NUMBERED =
  /^(?:#(\d+)|https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+))$/;
const COMMENT =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)#issuecomment-(\d+)$/;

function readEvidence(path: string): EvidenceRecord | undefined {
  const res = execSyncResult(["gh", "api", path]);
  return res.code === 0
    ? EvidenceRecordSchema.parse(JSON.parse(res.stdout))
    : undefined;
}

function readEvidenceLink(
  reference: string,
  repository: string,
  issue: string,
  read: typeof readEvidence
): string | undefined {
  const comment = COMMENT.exec(reference);
  if (comment) {
    if (comment[1] !== repository || comment[2] !== issue) {
      return undefined;
    }
    const data = read(`repos/${repository}/issues/comments/${comment[3]}`);
    return data?.html_url === reference ? reference : undefined;
  }
  const numbered = NUMBERED.exec(reference);
  if (
    !numbered ||
    (numbered[2] !== undefined &&
      numbered[2] !== "" &&
      numbered[2] !== repository)
  ) {
    return undefined;
  }
  const data = read(`repos/${repository}/issues/${numbered[1] ?? numbered[4]}`);
  if (data?.pull_request) {
    const pr = read(data.pull_request.url);
    return typeof pr?.merged_at === "string" && pr.merged_at !== ""
      ? pr.html_url
      : undefined;
  }
  return data?.state === "closed" &&
    data.state_reason !== "not_planned" &&
    data.html_url !== `https://github.com/${repository}/issues/${issue}`
    ? data.html_url
    : undefined;
}

export function evidenceReaderOf(
  repository: string,
  issue: string,
  read = readEvidence
) {
  return (reference: string) =>
    readEvidenceLink(reference, repository, issue, read);
}
