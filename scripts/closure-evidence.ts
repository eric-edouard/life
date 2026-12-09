import { PIPE, unfencedLines } from "./door-helpers";

const TICKED = /^\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+\[[xX]\]\s*(.*)$/;
const REFERENCE = /https:\/\/github\.com\/[^\s)<>]+|#\d+\b/g;

export function closureEvidenceOf(
  body: string,
  resolve: (reference: string) => string | undefined
): { comment: string; errors: string[] } {
  const errors: string[] = [];
  const proofs = unfencedLines(body).flatMap(({ line, text }) => {
    const box = TICKED.exec(text)?.[1];
    if (box === undefined) {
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

interface EvidenceRecord {
  html_url?: string;
  issue_url?: string;
  merged_at?: string;
  pull_request?: { url: string };
  state?: string;
  state_reason?: string;
}
const NUMBERED =
  /^(?:#(\d+)|https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+))$/;
const COMMENT =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)#issuecomment-(\d+)$/;

function readEvidence(path: string): EvidenceRecord | undefined {
  const res = Bun.spawnSync(["gh", "api", path], PIPE);
  return res.exitCode === 0 ? JSON.parse(res.stdout.toString()) : undefined;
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
    return data?.html_url === reference &&
      data.issue_url ===
        `https://api.github.com/repos/${repository}/issues/${issue}`
      ? reference
      : undefined;
  }
  const numbered = NUMBERED.exec(reference);
  if (!numbered || (numbered[2] && numbered[2] !== repository)) {
    return undefined;
  }
  const data = read(`repos/${repository}/issues/${numbered[1] ?? numbered[4]}`);
  if (data?.pull_request) {
    const pr = read(data.pull_request.url);
    return pr?.merged_at ? pr.html_url : undefined;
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
  const cache = new Map<string, string | undefined>();
  return (reference: string): string | undefined => {
    if (!cache.has(reference)) {
      cache.set(
        reference,
        readEvidenceLink(reference, repository, issue, read)
      );
    }
    return cache.get(reference);
  };
}
