// GitHub receives a read of public release and PR metadata only when preparing or verifying notes.
// A fresh changelog agent drafts notes from public changes; the owner's release-tags approval admits the signing job.
import { gitOut } from "../../apps/server/src/core/git";
import { parseScriptArgs } from "../shared/script-cli";
import type { ReleaseRangeInfo } from "./release-notes-github";
import {
  compare,
  formatChangesDocument,
  gatherChanges,
  isPatchTag,
  numericTag,
  readPublished,
} from "./release-notes-github";
import type { ReleaseSide } from "./release-only";
import { onlySideOf, shipsLinesOf } from "./release-only";

const minorTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const speculativeRcTag =
  /^v(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.0-rc\.(?<short>[0-9a-f]{8})(?:-(?<seq>[1-9]\d*))?$/u;
const COMMIT_SHA = /^[0-9a-f]{40}$/u;
const MAX_GENERATED_COMMITS = 200;
const SHORT_RC_SHA = 8;
const BASELINE_TAG = "v0.9.0";
const contract = "apps/voice-server/openapi.json";
const AUDIT_LINE = /^independent privacy audit:/imu;
const HEADER_START = /^Life v\d+\.\d+\.\d+\nCommit: [0-9a-f]{40}\b/u;

const isPromotedCommit = (cwd: string, commit: string): boolean =>
  gitOut(cwd, ["tag", "--points-at", commit, "--list", "v*"])
    .split("\n")
    .filter(Boolean)
    .some((tag: string): boolean => tag === BASELINE_TAG || isPatchTag(tag));

const nextMinorOf = (latest: string | undefined): string => {
  if (latest === undefined) {
    return "v0.1.0";
  }
  const [major = "v0", minor = "0"] = latest.split(".");
  return `${major}.${Number(minor) + 1}.0`;
};

const versions = (
  cwd: string,
  tag: string | undefined,
  isVerifying: boolean,
  published: string[],
  laterHostReleases: string[]
): { previous: string | undefined; version: string } => {
  // Only later production patches can postdate this cut. A newer minor still reserves its version.
  const laterPatches = new Set(
    isVerifying
      ? gitOut(cwd, [
          "tag",
          "--contains",
          "HEAD",
          "--merged",
          "refs/remotes/origin/production",
          "--no-merged",
          "HEAD",
          "--list",
          "v*",
        ])
          .split("\n")
          .filter(isPatchTag)
      : []
  );
  const reserved = gitOut(cwd, ["tag", "--list", "v*"])
    .split("\n")
    .filter(
      (t: string): boolean =>
        numericTag.test(t) &&
        !laterPatches.has(t) &&
        !laterHostReleases.includes(t) &&
        !(isVerifying && t === tag)
    )
    .sort(compare);
  const latest = reserved.at(-1);
  const previous = published.toSorted(compare).at(-1);
  if (previous !== undefined && !reserved.includes(previous)) {
    throw new Error(
      "Published release tag missing from checkout or already published"
    );
  }
  const version = tag ?? nextMinorOf(latest);
  if (
    !minorTag.test(version) ||
    (latest !== undefined && compare(version, latest) <= 0)
  ) {
    throw new Error("Expected a newer minor release tag (vX.Y.0)");
  }
  return { previous, version };
};

const productionCommit = (cwd: string, isVerifying: boolean): string => {
  const commit = gitOut(cwd, ["rev-parse", "HEAD"]);
  if (
    gitOut(cwd, ["rev-parse", "--is-shallow-repository"]) !== "false" ||
    (!isVerifying &&
      commit !== gitOut(cwd, ["rev-parse", "refs/remotes/origin/production"]))
  ) {
    throw new Error(
      "Release requires the current production tip with full history"
    );
  }
  gitOut(cwd, [
    "merge-base",
    "--is-ancestor",
    commit,
    "refs/remotes/origin/production",
  ]);
  if (!isPromotedCommit(cwd, commit)) {
    throw new Error(
      `Release requires a promoted commit (a patch tag or ${BASELINE_TAG})`
    );
  }
  return commit;
};

const speculativeTagParts = (
  tag: string
): { intendedVersion: string; seq: number; shortSha: string } | undefined => {
  const match = speculativeRcTag.exec(tag);
  if (match?.groups === undefined) {
    return undefined;
  }
  const major = match.groups.major ?? "";
  const minor = match.groups.minor ?? "";
  const shortSha = match.groups.short ?? "";
  const seq = match.groups.seq === undefined ? 1 : Number(match.groups.seq);
  return { intendedVersion: `v${major}.${minor}.0`, seq, shortSha };
};

const rcTagOf = (
  intendedVersion: string,
  candidate: string,
  seq = 1
): string => {
  if (!minorTag.test(intendedVersion)) {
    throw new Error(
      `Expected a public minor release tag vX.Y.0, got ${intendedVersion}`
    );
  }
  if (!COMMIT_SHA.test(candidate)) {
    throw new Error(`Expected a 40-char commit SHA, got ${candidate}`);
  }
  const base = `${intendedVersion}-rc.${candidate.slice(0, SHORT_RC_SHA)}`;
  return seq <= 1 ? base : `${base}-${seq}`;
};

const readTagMessage = (cwd: string, tag: string): string =>
  gitOut(cwd, ["tag", "--list", "--format", "%(contents)", tag]);

/** The newest of `published` that shipped `side`. */
const lastReleaseOf = (
  cwd: string,
  published: string[],
  side: ReleaseSide
): string | undefined =>
  published
    .toSorted((a, b) => compare(b, a))
    .find((tag) => (onlySideOf(readTagMessage(cwd, tag)) ?? side) === side);

const changesSince = (
  cwd: string,
  published: string[],
  only: ReleaseSide | undefined
): string | undefined => {
  const sides: ReleaseSide[] = only === undefined ? ["host", "mobile"] : [only];
  const last = sides.flatMap(
    (side) => lastReleaseOf(cwd, published, side) ?? []
  );
  return last.length === sides.length ? last.toSorted(compare)[0] : undefined;
};

const buildRangeInfo = (
  cwd: string,
  commit: string,
  version: string,
  previous: string | undefined,
  published: string[],
  only?: ReleaseSide
): ReleaseRangeInfo => {
  const base = previous === undefined ? "" : `refs/tags/${previous}`;
  if (base) {
    gitOut(cwd, ["merge-base", "--is-ancestor", base, commit]);
  }
  const range = base ? `${base}..${commit}` : commit;
  const hasChange = Boolean(
    gitOut(cwd, ["log", "-1", "--format=%H", range, "--", contract])
  );
  const header = [
    `Life ${version}`,
    `Commit: ${commit}`,
    `Since: ${previous ?? "initial commit"}`,
    `Voice server contract: ${hasChange ? "changed" : "unchanged"}`,
    ...shipsLinesOf(only),
  ].join("\n");
  const since = changesSince(cwd, published, only);
  return {
    commit,
    header,
    previous,
    range: since === undefined ? commit : `refs/tags/${since}..${commit}`,
    since,
    version,
  };
};

const releaseRange = (
  cwd: string,
  tag?: string,
  isVerifying = false,
  published: string[] = [],
  only?: ReleaseSide,
  laterHostReleases: string[] = []
): ReleaseRangeInfo => {
  const commit = productionCommit(cwd, isVerifying);
  const { previous, version } = versions(
    cwd,
    tag,
    isVerifying,
    published,
    laterHostReleases
  );
  return buildRangeInfo(cwd, commit, version, previous, published, only);
};

/** Computes release range for a verifier-approved candidate not yet on production. */
const speculativeRange = (
  cwd: string,
  candidate: string,
  tag?: string,
  published: string[] = []
): ReleaseRangeInfo => {
  if (gitOut(cwd, ["rev-parse", "--is-shallow-repository"]) !== "false") {
    throw new Error("Speculative release requires full git history");
  }
  if (
    !COMMIT_SHA.test(candidate) ||
    gitOut(cwd, ["rev-parse", "--verify", `${candidate}^{commit}`]) !==
      candidate
  ) {
    throw new Error(`Invalid candidate commit: ${candidate}`);
  }
  const { previous, version } = versions(cwd, tag, false, published, []);
  return buildRangeInfo(cwd, candidate, version, previous, published);
};

const validateNotesBody = (notes: string): string => {
  const body = notes.trim();
  if (body === "") {
    throw new Error("Release notes cannot be empty");
  }
  if (AUDIT_LINE.test(body) || HEADER_START.test(body)) {
    throw new Error(
      "Write only the release notes body without the generated header or audit line"
    );
  }
  return body;
};

const formatTagMessage = (header: string, notes: string): string =>
  `${header}\nIndependent privacy audit: safe\n\n${validateNotesBody(notes)}\n`;

const speculativeHeaderOf = (info: ReleaseRangeInfo): string => {
  const voiceLine =
    info.header
      .split("\n")
      .find((line) => line.startsWith("Voice server contract: ")) ??
    "Voice server contract: unchanged";
  return [
    `Speculative release candidate for ${info.version}`,
    `Commit: ${info.commit}`,
    `Intended-Version: ${info.version}`,
    `Since: ${info.previous ?? "initial commit"}`,
    voiceLine,
  ].join("\n");
};

const formatSpeculativeTagMessage = (
  info: ReleaseRangeInfo,
  notes: string
): string =>
  `${speculativeHeaderOf(info)}\nIndependent privacy audit: safe\n\n${validateNotesBody(notes)}\n`;

/** `laterHostReleases`: newer tags that shipped the host alone, which never supersede a phone build on its way. */
const verifiedNotes = (
  cwd: string,
  tag: string,
  sha: string,
  published: string[] = [],
  laterHostReleases: string[] = []
): string => {
  const message = readTagMessage(cwd, tag);
  const { commit, header } = releaseRange(
    cwd,
    tag,
    true,
    published,
    onlySideOf(message),
    laterHostReleases
  );
  const ref = `refs/tags/${tag}`;
  if (
    sha !== commit ||
    gitOut(cwd, ["cat-file", "-t", ref]) !== "tag" ||
    gitOut(cwd, ["rev-parse", `${ref}^{commit}`]) !== commit
  ) {
    throw new Error("Expected an annotated tag for this exact main commit");
  }
  const prefix = `${header}\nIndependent privacy audit: safe\n\n`;
  if (!(message.startsWith(prefix) && message.slice(prefix.length).trim())) {
    throw new Error(
      "Missing release notes, exact change range, contract disclosure or safe audit"
    );
  }
  return message;
};

/**
 * Verifies an annotated speculative RC tag (`vX.Y.0-rc.<short8>` or `-<n>`) for a candidate not yet on production,
 * and returns the canonical approved notes text (identical to what `verify` will emit for `vX.Y.0`).
 */
const verifiedSpeculativeNotes = (
  cwd: string,
  rcTag: string,
  sha: string,
  published: string[] = []
): string => {
  const parts = speculativeTagParts(rcTag);
  if (parts === undefined || !COMMIT_SHA.test(sha)) {
    throw new Error(
      `Expected a speculative RC tag vX.Y.0-rc.<short8>, got ${rcTag}`
    );
  }
  if (parts.shortSha !== sha.slice(0, SHORT_RC_SHA)) {
    throw new Error(
      `Speculative tag ${rcTag} does not match commit ${sha.slice(0, SHORT_RC_SHA)}`
    );
  }
  const info = speculativeRange(cwd, sha, parts.intendedVersion, published);
  const ref = `refs/tags/${rcTag}`;
  if (
    gitOut(cwd, ["cat-file", "-t", ref]) !== "tag" ||
    gitOut(cwd, ["rev-parse", `${ref}^{commit}`]) !== sha
  ) {
    throw new Error(
      "Expected an annotated speculative tag for this exact commit"
    );
  }
  const message = readTagMessage(cwd, rcTag);
  const prefix = `${speculativeHeaderOf(info)}\nIndependent privacy audit: safe\n\n`;
  if (!(message.startsWith(prefix) && message.slice(prefix.length).trim())) {
    throw new Error(
      "Missing speculative release header, intended version, contract disclosure or safe audit"
    );
  }
  return `${info.header}\nIndependent privacy audit: safe\n\n${message.slice(prefix.length)}`;
};

/**
 * Generates plain Markdown release notes from the commits that actually landed in `commit` since the newest prior
 * minor release tag (`vX.Y.0`), grouped by patch tag. Used by `workflow_dispatch` builds (promoted `mac_only` builds
 * and rehearsals) so packaged apps never ship an empty `release-notes.md`.
 */
const generateBundledNotes = (
  cwd: string,
  version: string,
  commit = "HEAD"
): string => {
  if (!numericTag.test(`v${version}`)) {
    throw new Error(`Expected numeric release version x.y.z, got "${version}"`);
  }
  const head = gitOut(cwd, ["rev-parse", "--verify", `${commit}^{commit}`]);
  const tagLines = gitOut(cwd, [
    "for-each-ref",
    "--merged",
    head,
    "refs/tags/v*",
    "--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)%09%(refname:short)",
  ])
    .split("\n")
    .filter(Boolean);

  const priorMinors: string[] = [];
  const patchTagsByCommit = new Map<string, string>();
  for (const line of tagLines) {
    const [sha = "", tag = ""] = line.split("\t");
    if (minorTag.test(tag) && sha !== head) {
      priorMinors.push(tag);
    } else if (isPatchTag(tag)) {
      const existing = patchTagsByCommit.get(sha);
      if (existing === undefined || compare(tag, existing) > 0) {
        patchTagsByCommit.set(sha, tag);
      }
    }
  }
  const sinceTag = priorMinors.toSorted(compare).at(-1);
  const range =
    sinceTag === undefined ? head : `refs/tags/${sinceTag}..${head}`;
  const rawLog =
    gitOut(cwd, [
      "log",
      "--first-parent",
      `--max-count=${MAX_GENERATED_COMMITS}`,
      "--format=%H%x09%s",
      range,
    ]) || gitOut(cwd, ["log", "-1", "--format=%H%x09%s", head]);

  const commits = rawLog
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      return {
        sha: tab === -1 ? "" : line.slice(0, tab),
        subject: tab === -1 ? line : line.slice(tab + 1).trim(),
      };
    })
    .filter(({ subject }) => subject !== "");

  if (commits.length === 0) {
    throw new Error(`No commits found for release notes of v${version}`);
  }

  const sections: { heading: string; items: string[] }[] = [];
  let currentHeading = `v${version}`;
  for (const { sha, subject } of commits) {
    const tag = patchTagsByCommit.get(sha);
    if (tag !== undefined && tag !== currentHeading) {
      currentHeading = tag;
    }
    const last = sections.at(-1);
    if (last?.heading === currentHeading) {
      last.items.push(`- ${subject}`);
    } else {
      sections.push({ heading: currentHeading, items: [`- ${subject}`] });
    }
  }

  const header =
    sinceTag === undefined
      ? [`# Life ${version}`]
      : [`# Life ${version}`, "", `Changes since ${sinceTag}:`];
  const body = sections.map(
    ({ heading, items }) => `## ${heading}\n${items.join("\n")}`
  );
  return `${header.join("\n")}\n\n${body.join("\n\n")}\n`;
};

const printLine = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

if (import.meta.main) {
  const {
    positionals: [action, tag],
  } = parseScriptArgs({ allowPositionals: true });
  if (action === "verify") {
    const version = Bun.env.LIFE_VERSION;
    if (
      version === undefined ||
      version === "" ||
      Bun.env.GITHUB_REF !== `refs/tags/v${version}`
    ) {
      throw new Error("Unexpected release ref");
    }
    printLine(
      verifiedNotes(
        ".",
        `v${version}`,
        Bun.env.GITHUB_SHA ?? "",
        readPublished()
      )
    );
  } else if (action === "verify-speculative") {
    const version = Bun.env.LIFE_VERSION;
    const ref = Bun.env.GITHUB_REF ?? "";
    const rcTag = ref.startsWith("refs/tags/")
      ? ref.slice("refs/tags/".length)
      : "";
    const parts = speculativeTagParts(rcTag);
    if (
      version === undefined ||
      version === "" ||
      parts?.intendedVersion !== `v${version}`
    ) {
      throw new Error("Unexpected speculative release ref");
    }
    printLine(
      verifiedSpeculativeNotes(
        ".",
        rcTag,
        Bun.env.GITHUB_SHA ?? "",
        readPublished()
      )
    );
  } else if (action === "generate") {
    const version = Bun.env.LIFE_VERSION;
    if (version === undefined || version === "") {
      throw new Error("Missing LIFE_VERSION for generated release notes");
    }
    const sha = Bun.env.GITHUB_SHA;
    process.stdout.write(
      generateBundledNotes(
        ".",
        version,
        sha !== undefined && sha !== "" ? sha : "HEAD"
      )
    );
  } else if (action === "prepare") {
    const info = releaseRange(".", tag, false, readPublished());
    const changes = gatherChanges(".", info.range);
    printLine(formatChangesDocument(info, changes));
  } else {
    throw new Error(
      "Expected prepare [vX.Y.0], generate, verify or verify-speculative"
    );
  }
}

export type {
  ReadPrTitles,
  ReleaseRangeInfo,
  ReleaseWorkflowRun,
  RemoteTagDetails,
  RemoteTagLookup,
} from "./release-notes-github";
export {
  formatChangesDocument,
  gatherChanges,
  readPrTitlesFromGitHub,
  readPublished,
  readReleaseRunFromGitHub,
  readRemoteTagDetailsIn,
  readRemoteTagIn,
} from "./release-notes-github";
export {
  formatSpeculativeTagMessage,
  formatTagMessage,
  generateBundledNotes,
  lastReleaseOf,
  nextMinorOf,
  rcTagOf,
  readTagMessage,
  releaseRange,
  speculativeRange,
  speculativeTagParts,
  verifiedNotes,
  verifiedSpeculativeNotes,
};
