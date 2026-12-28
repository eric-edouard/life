// Deterministic platform-parity tripwire: fails when a branch edits only one side of a platform pair
// (iOS <-> Android, Watch <-> Wear, or Mac <-> Windows) unless a commit on the branch carries
// `Parity-exempt(<pair>): <reason>` (or `Parity-exempt: <reason>` when only one pair is one-sided).
import { execSyncResult } from "../shared/script-cli";

const DOC_FILE = /(?:^|\/)(?:AGENTS|CLAUDE|README)\.md$/u;
const EXEMPT_TRAILER = /^Parity-exempt(?:\(([a-z-]+)\))?:\s*\S.*$/gimu;

const MAC_PATH =
  /^(?:apps\/mac\/|apps\/server\/src\/host\/(?:platform\/(?:.*-mac\.|mac-)|setup\/mac-|updates\/mac-|status\/mac\.ts$))/u;
const WINDOWS_PATH =
  /^(?:apps\/windows-screen\/|apps\/server\/src\/host\/(?:windows\/|platform\/.*-windows\.))/u;

interface PlatformSide {
  hint: string;
  label: string;
  match: (file: string) => boolean;
}

interface PlatformPair {
  a: PlatformSide;
  b: PlatformSide;
  name: string;
}

const CATALYST_ONLY_IOS_PATH =
  /^(?:apps\/ios\/Catalyst\.entitlements|apps\/ios\/Life\/(?:.+\/)?Mac\/)/u;

const PAIRS: readonly PlatformPair[] = [
  {
    a: {
      hint: "apps/ios/ (excluding Watch/ and Mac Catalyst-only files)",
      label: "iOS",
      match: (file) =>
        file.startsWith("apps/ios/") &&
        !file.startsWith("apps/ios/Watch/") &&
        !CATALYST_ONLY_IOS_PATH.test(file),
    },
    b: {
      hint: "apps/android/ (excluding wear/)",
      label: "Android",
      match: (file) =>
        file.startsWith("apps/android/") &&
        !file.startsWith("apps/android/wear/"),
    },
    name: "phone",
  },
  {
    a: {
      hint: "apps/ios/Watch/",
      label: "watchOS",
      match: (file) => file.startsWith("apps/ios/Watch/"),
    },
    b: {
      hint: "apps/android/wear/",
      label: "Wear OS",
      match: (file) => file.startsWith("apps/android/wear/"),
    },
    name: "watch",
  },
  {
    a: {
      hint: "apps/mac/ or apps/server/src/host/platform/*-mac.*",
      label: "Mac",
      match: (file) => MAC_PATH.test(file),
    },
    b: {
      hint: "apps/server/src/host/windows/ or apps/server/src/host/platform/*-windows.*",
      label: "Windows",
      match: (file) => WINDOWS_PATH.test(file),
    },
    name: "host",
  },
];

const previewOf = (files: readonly string[]): string => {
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3 ? `${shown} (+${files.length - 3} more)` : shown;
};

const exemptionsOf = (commitMessages: string) => {
  const scoped = new Set<string>();
  let hasUnscoped = false;
  for (const match of commitMessages.matchAll(EXEMPT_TRAILER)) {
    const scope = match[1]?.toLowerCase();
    if (scope !== undefined && scope.length > 0) {
      scoped.add(scope);
    } else {
      hasUnscoped = true;
    }
  }
  return { hasUnscoped, scoped };
};

/** Returns one actionable message per one-sided platform pair in `changed`. Pure. */
export const platformParityIssuesOf = (
  changed: readonly string[],
  commitMessages: string
): string[] => {
  const codeFiles = changed.filter((file) => !DOC_FILE.test(file));
  const oneSided: {
    pair: PlatformPair;
    touched: PlatformSide;
    touchedFiles: string[];
    missing: PlatformSide;
  }[] = [];
  for (const pair of PAIRS) {
    const aFiles = codeFiles.filter(pair.a.match);
    const bFiles = codeFiles.filter(pair.b.match);
    if (aFiles.length > 0 === bFiles.length > 0) {
      continue;
    }
    const [touched, touchedFiles, missing] =
      aFiles.length > 0 ? [pair.a, aFiles, pair.b] : [pair.b, bFiles, pair.a];
    oneSided.push({ missing, pair, touched, touchedFiles });
  }
  const { scoped, hasUnscoped } = exemptionsOf(commitMessages);
  const allowUnscoped = hasUnscoped && oneSided.length === 1;
  return oneSided.flatMap(({ pair, touched, touchedFiles, missing }) => {
    if (scoped.has(pair.name) || allowUnscoped) {
      return [];
    }
    const trailer =
      oneSided.length > 1
        ? `Parity-exempt(${pair.name}): <reason>`
        : `Parity-exempt: <reason> (or Parity-exempt(${pair.name}): <reason>)`;
    return [
      `platform parity (${pair.name}): changed ${touched.label} (${previewOf(touchedFiles)}) without touching ${missing.label} (${missing.hint}). Port the change to ${missing.label}, or add a \`${trailer}\` trailer to a commit message on this branch if it is genuinely ${touched.label}-only.`,
    ];
  });
};

const gitOut = (args: string[]): string => {
  const result = execSyncResult(["git", ...args]);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
};

/** Checks branch changes against `base` for one-sided platform edits. */
export const checkPlatformParity = (
  changed: readonly string[],
  base: string
): boolean => {
  const messages = gitOut(["log", "--format=%B", `${base}..HEAD`]);
  const issues = platformParityIssuesOf(changed, messages);
  if (issues.length === 0) {
    process.stdout.write("platform parity: clear\n");
    return true;
  }
  for (const issue of issues) {
    process.stderr.write(`${issue}\n`);
  }
  return false;
};

if (import.meta.main) {
  const base = gitOut(["merge-base", "origin/main", "HEAD"]);
  const changed = [
    ...gitOut(["diff", "--name-only", "--no-renames", base]).split("\n"),
    ...gitOut(["ls-files", "--others", "--exclude-standard"]).split("\n"),
  ].filter(Boolean);
  process.exitCode = checkPlatformParity(changed, base) ? 0 : 1;
}
