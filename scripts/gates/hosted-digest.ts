// Deterministic per-group input digests for hosted CI proof reuse across follow-up commits.
import { git } from "@life/server/src/core/git";
import { sha256Hasher } from "@life/server/src/core/hash";

import {
  isDesignFile,
  isSwiftFile,
  isSwiftWire,
  SWIFT_DIR,
} from "./check-scope";
import { readSwiftTestReads } from "./check-swift-targets";

type HostedGroup = "apple" | "application" | "static" | "voice";

const SHARED_INPUT_FILES = new Set([
  ".github/workflows/portable.yml",
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "scripts/gates/check-commands.ts",
  "scripts/gates/check-scope.ts",
  "scripts/gates/check-swift-targets.ts",
  "scripts/gates/hosted-check.ts",
  "scripts/gates/hosted-digest.ts",
  "scripts/gates/hosted-plan.ts",
  "scripts/gates/swift-check-steps.ts",
  "tsconfig.json",
]);

const SHARED_INPUT_PREFIXES = ["patches/", "scripts/shared/"];
const DOC_APP_INPUTS = new Set([
  "AGENTS.md",
  "CONTRIBUTING.md",
  "docs/architecture.md",
  "docs/builders.md",
  "docs/operations.md",
]);
const SWIFT_GATE_INPUT =
  /^(?:rules\/swift\/|sgconfig\.yml$|\.swiftlint\.yml$|\.swift-format$|\.periphery\.yml$|scripts\/gates\/swift-)/u;
const APPLE_GATE_FILES = new Set([
  "apps/voice-server/scripts/build-server.ts",
  "apps/server/src/core/clock.ts",
  "apps/server/src/core/embedder.ts",
  "apps/server/src/core/git.ts",
  "apps/server/src/core/hash.ts",
  "apps/server/src/core/lock.ts",
  "apps/server/src/core/paths.ts",
  "apps/server/src/core/pinned.ts",
  "apps/server/src/core/platform.ts",
  "apps/server/src/core/proc.ts",
  "scripts/gates/baselines.ts",
  "scripts/gates/exemptions.ts",
  "scripts/gates/retiring.ts",
  "scripts/gates/heavy-lane.ts",
  "scripts/gates/run-step.ts",
  "scripts/gates/slow-tests.ts",
  "scripts/gates/scrub-check.ts",
  "scripts/gates/static-tests.json",
]);
const APPLE_BUILD_INPUT =
  /^(?:scripts\/gates\/(?:swiftlint-|periphery-|findings-baseline)|scripts\/packaging\/|tools\/heavy\.sh$)/u;
const VOICE_INPUT =
  /^(?:apps\/(?:voice-server|push-relay)\/|packages\/voice-db\/|apps\/server\/src\/core\/)/u;
const NON_APP_EXCLUSIVE = /^(?:apps\/voice-identity\/|plan\/)/u;

const isSharedInput = (file: string): boolean =>
  SHARED_INPUT_FILES.has(file) ||
  SHARED_INPUT_PREFIXES.some((prefix: string): boolean =>
    file.startsWith(prefix)
  );

const isExcludedDocForApplication = (file: string): boolean =>
  file.startsWith("docs/") && !isDesignFile(file) && !DOC_APP_INPUTS.has(file);

/** Whether a tracked file can affect the outcome of a hosted CI group. */
const doesAffectHostedGroup = (group: HostedGroup, file: string): boolean => {
  if (group === "static" || isSharedInput(file)) {
    return true;
  }
  if (group === "apple") {
    return (
      isSwiftFile(file) ||
      SWIFT_GATE_INPUT.test(file) ||
      APPLE_GATE_FILES.has(file) ||
      file.startsWith("rules/swift-tests/") ||
      APPLE_BUILD_INPUT.test(file)
    );
  }
  if (group === "voice") {
    return VOICE_INPUT.test(file) || isSwiftWire(file);
  }
  // `application`: default-include everything except files proven exclusive to Swift, voice, or prose docs.
  return !(
    (SWIFT_DIR.test(file) && !isSwiftWire(file)) ||
    SWIFT_GATE_INPUT.test(file) ||
    NON_APP_EXCLUSIVE.test(file) ||
    isExcludedDocForApplication(file)
  );
};

interface TreeEntry {
  blob: string;
  path: string;
}

const parseLsTree = (output: string): TreeEntry[] =>
  output
    .split("\n")
    .filter(Boolean)
    .flatMap((line: string): TreeEntry[] => {
      const tab = line.indexOf("\t");
      if (tab === -1) {
        return [];
      }
      const blob = line.slice(0, tab).split(" ")[2] ?? "";
      const path = line.slice(tab + 1);
      return blob.length > 0 && path.length > 0 ? [{ blob, path }] : [];
    });

const DIGEST_LENGTH = 16;

/** Computes a deterministic content digest for one hosted group from `git ls-tree` entries. */
const digestEntriesForGroup = (
  group: HostedGroup,
  entries: readonly TreeEntry[],
  extraInputs?: ReadonlySet<string>
): string => {
  const hasher = sha256Hasher();
  hasher.update(`hosted-group-v1:${group}\n`);
  for (const entry of entries) {
    if (
      doesAffectHostedGroup(group, entry.path) ||
      extraInputs?.has(entry.path) === true
    ) {
      hasher.update(`${entry.blob}\t${entry.path}\n`);
    }
  }
  return hasher.digest("hex").slice(0, DIGEST_LENGTH);
};

/** Computes per-group input digests for `rev` (default `HEAD`), or undefined if git fails. */
const readHostedGroupDigests = (
  cwd = ".",
  rev = "HEAD"
): Record<HostedGroup, string> | undefined => {
  const tree = git(cwd, ["ls-tree", "-r", rev]);
  if (tree.exitCode !== 0) {
    return undefined;
  }
  const entries = parseLsTree(tree.stdout.toString());
  if (entries.length === 0) {
    return undefined;
  }
  // Kit resolves paths from the server source root and Mac tests from its host directory.
  const swiftReads = new Set(
    readSwiftTestReads(cwd, rev).flatMap((file) => [
      `apps/server/src/${file}`,
      `apps/server/src/host/${file}`,
    ])
  );
  return {
    apple: digestEntriesForGroup("apple", entries, swiftReads),
    application: digestEntriesForGroup("application", entries),
    static: digestEntriesForGroup("static", entries),
    voice: digestEntriesForGroup("voice", entries),
  };
};

export type { HostedGroup, TreeEntry };
export {
  digestEntriesForGroup,
  doesAffectHostedGroup,
  parseLsTree,
  readHostedGroupDigests,
};
