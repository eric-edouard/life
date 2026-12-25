// Deterministic platform-parity tripwire: fails when a branch edits only one side of a platform pair
// (iOS <-> Android, or Mac <-> Windows) unless a commit on the branch carries `Parity-exempt: <reason>`.
import { execSyncResult } from "../shared/script-cli";

const DOC_FILE = /(?:^|\/)(?:AGENTS|CLAUDE|README)\.md$/u;
const EXEMPT_TRAILER = /^Parity-exempt:\s*\S.*$/imu;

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

const PAIRS: readonly PlatformPair[] = [
  {
    a: {
      hint: "apps/ios/",
      label: "iOS",
      match: (file) => file.startsWith("apps/ios/"),
    },
    b: {
      hint: "apps/android/",
      label: "Android",
      match: (file) => file.startsWith("apps/android/"),
    },
    name: "phone",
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

/** Returns one actionable message per one-sided platform pair in `changed`. Pure. */
export const platformParityIssuesOf = (
  changed: readonly string[],
  commitMessages: string
): string[] => {
  if (EXEMPT_TRAILER.test(commitMessages)) {
    return [];
  }
  const codeFiles = changed.filter((file) => !DOC_FILE.test(file));
  const issues: string[] = [];
  for (const pair of PAIRS) {
    const aFiles = codeFiles.filter(pair.a.match);
    const bFiles = codeFiles.filter(pair.b.match);
    if (aFiles.length > 0 === bFiles.length > 0) {
      continue;
    }
    const [touched, touchedFiles, missing] =
      aFiles.length > 0 ? [pair.a, aFiles, pair.b] : [pair.b, bFiles, pair.a];
    issues.push(
      `platform parity (${pair.name}): changed ${touched.label} (${previewOf(touchedFiles)}) without touching ${missing.label} (${missing.hint}). Port the change to ${missing.label}, or add a \`Parity-exempt: <reason>\` trailer to a commit message on this branch if it is genuinely ${touched.label}-only.`
    );
  }
  return issues;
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
