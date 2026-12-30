// Inputs to the public binaries, independent of the development OTA cadence.
// An unknown build input selects every platform. Keep both names of a rename.
import { appendFileSync, readFileSync } from "node:fs";

import { execSyncResult } from "../shared/script-cli";
import { onlySideOf } from "./release-only";

const NON_RELEASE_PATTERNS: readonly RegExp[] = [
  /^(?:plan|openspec|fixtures|\.claude|apps\/(?:android|web-relay|design|ios\/LifeE2E)|scripts\/(?:bench|e2e|doors|gates|evals))\//u,
  /(?:\.test\.ts|_test\.go|Tests\.swift)$/u,
  /^apps\/push-relay\/(?:Dockerfile$|fly\.toml$|image\/|\.dockerignore$|relay\.ts$)/u,
  /^scripts\/packaging\/check-windows-/u,
  /^scripts\/release\/(?:release-(?:assets|cut(?:-state|-fixture)?|notes|only|platforms|gh-fixture|main-fixture)|embed-release-notes|sparkle-signature|check-[^/]+)\.(?:ts|py)$/u,
  /^(?:tools\/(?:promote|release-main|merge-pr|sweep|close-epic)\.sh|apps\/voice-server\/scripts\/test_[^/]+\.py)$/u,
  /(?:^|\/)(?:Tests|test-support|test-data)\//u,
  /^(?:apps\/.*\/(?:AGENTS|CLAUDE|README|CONTRIBUTING|SECURITY)\.md|[^/]+\.md|\.github\/workflows\/[^/]+\.yml)$/u,
];

const isNonReleasePath = (path: string): boolean => {
  if (
    !path ||
    path === "pilot-ios.json" ||
    path === "scripts/release/pilot-feed.ts"
  ) {
    return true;
  }
  if (
    path.startsWith("docs/") &&
    !path.startsWith("docs/plans/2026-12-10-rebuild-data-changes/")
  ) {
    return true;
  }
  return NON_RELEASE_PATTERNS.some((pattern) => pattern.test(path));
};

const platformTargetsOf = (
  path: string
): { ios?: boolean; mac?: boolean; windows?: boolean } | "all" => {
  // The Mac app's window is built from the iPhone app's folder.
  if (path.startsWith("apps/ios/")) {
    return { ios: true, mac: true };
  }
  if (
    /^scripts\/release\/(?:phone-|install-phone|testflight|ota-)/u.test(path)
  ) {
    return { ios: true };
  }
  if (
    /^(?:apps\/mac\/|scripts\/packaging\/app\.ts$|scripts\/release\/release\.ts$)/u.test(
      path
    )
  ) {
    return { mac: true };
  }
  if (
    /^(?:apps\/server\/src\/host\/(?:windows\/|platform\/(?:backup-windows|children|computer-windows|host-platform-windows|job-object|open-page|phone-link|power-windows|resource-windows|screen-windows|speech-windows)\.)|apps\/windows-screen\/|scripts\/packaging\/windows)/u.test(
      path
    )
  ) {
    return { windows: true };
  }
  if (
    /^(?:apps\/(?:server|voice-server|voice-identity|push-relay)|prompts|scripts\/(?:packaging|voice)|licenses|docs)\//u.test(
      path
    ) ||
    (path.startsWith("assets/") && !path.startsWith("assets/fonts/"))
  ) {
    return { mac: true, windows: true };
  }
  return "all";
};

export function platformsOf(paths: string[]) {
  let mac = false;
  let windows = false;
  let ios = false;
  for (const path of paths) {
    if (isNonReleasePath(path)) {
      continue;
    }
    const target = platformTargetsOf(path);
    if (target === "all") {
      return { ios: true, mac: true, windows: true };
    }
    mac ||= target.mac === true;
    windows ||= target.windows === true;
    ios ||= target.ios === true;
  }
  return { ios, mac, windows };
}

function output(command: string[]) {
  const result = execSyncResult(command);
  if (result.code !== 0) throw new Error("Cannot determine release inputs");
  return result.stdout;
}

export function changedPlatforms(base: string, head: string) {
  output(["git", "merge-base", "--is-ancestor", base, head]);
  return platformsOf(
    output([
      "git",
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      head,
      "--",
    ]).split("\0")
  );
}

// A disabled Windows build can leave a Full package older than the most recent public tag.
export function windowsBaseline(names: string[]) {
  const versions = names.flatMap(
    (name) => /^LifeApp-(\d+\.\d+\.0)-full\.nupkg$/u.exec(name)?.[1] ?? []
  );
  if (versions.length !== 1)
    throw new Error("Expected one previous Windows release");
  return `v${versions[0]}`;
}

/** The release that built the Mac app the previous one carries: older after a release that shipped mobile alone. */
export function macBaseline(names: string[]) {
  const versions = names.flatMap(
    (name) => /^Life-(\d+\.\d+\.0)\.zip$/u.exec(name)?.[1] ?? []
  );
  if (versions.length !== 1)
    throw new Error("Expected one previous Mac release");
  return `v${versions[0]}`;
}

/** The Mac app a public feed carries: older than its release when that one changed nothing on the Mac. */
export const appcastVersionOf = (appcast: string) =>
  /<sparkle:version>(\d+\.\d+\.\d+)<\/sparkle:version>/u.exec(appcast)?.[1];

if (import.meta.main) {
  const {
    GITHUB_OUTPUT,
    GITHUB_SHA,
    GITHUB_EVENT_NAME,
    MAC_ONLY,
    WINDOWS_ENABLED,
  } = process.env;
  if (GITHUB_OUTPUT === undefined || GITHUB_SHA === undefined)
    throw new Error("Missing GitHub release context");
  const rehearsal = GITHUB_EVENT_NAME === "workflow_dispatch";
  let previous = "";
  let mac = true;
  let windows = MAC_ONLY !== "true";
  let mobile = true;
  if (!rehearsal) {
    const notes = readFileSync("dist/approved-notes.md", "utf8");
    const tag = /^Since: (v\d+\.\d+\.0)$/mu.exec(notes)?.[1];
    if (tag === undefined || GITHUB_EVENT_NAME !== "push")
      throw new Error("Missing verified release baseline");
    previous = tag;
    const only = onlySideOf(notes);
    mobile = only !== "host";
    // GitHub receives the previous public tag only, using the existing release read.
    const names = output([
      "gh",
      "release",
      "view",
      tag,
      "--json",
      "assets",
      "--jq",
      ".assets[].name",
    ]);
    mac =
      only !== "mobile" &&
      changedPlatforms(
        `refs/tags/${macBaseline(names.split("\n"))}`,
        GITHUB_SHA
      ).mac;
    const baseline = windowsBaseline(names.split("\n"));
    windows =
      only !== "mobile" &&
      WINDOWS_ENABLED === "enabled" &&
      changedPlatforms(`refs/tags/${baseline}`, GITHUB_SHA).windows;
  }
  const plan = `previous=${previous}\nmac=${mac}\nwindows=${windows}\nmobile=${mobile}\n`;
  appendFileSync(GITHUB_OUTPUT, plan);
  process.stdout.write(plan);
}
