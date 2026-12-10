import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// tools/release-targets.zsh, release-main.sh's pure parts. One zsh call per group, each with a time limit (#1790).
// The relay group loops every image file through zsh: pure CPU, no race, but past 15 s at load 120 (9 Dec).
const ZSH_LIMIT_MS = 60_000;
const zsh = (script: string, stdin: string, ...args: string[]) =>
  Bun.spawnSync(
    [
      "zsh",
      "-fc",
      `source tools/release-targets.zsh; ${script}`,
      "zsh",
      ...args,
    ],
    { stdin: Buffer.from(stdin), timeout: ZSH_LIMIT_MS }
  ).stdout.toString();

/** Each path's targets, "path: mac relay", as release-main.sh decides them under `dockerignore`. */
const targetsOf = (paths: string[], dockerignore: string) =>
  zsh(
    'while read p; do print -rn -- "$p:"; for t in mac phone relay; do print -r -- $p | touches $t "$1" && print -n " $t"; done; print; done',
    `${paths.join("\n")}\n`,
    dockerignore
  )
    .trim()
    .split("\n");

const DOCKERIGNORE = readFileSync(".dockerignore", "utf8");
// The image's files, read here apart from the script: each `!path` no later `path/*` empties again.
const LEAVES = DOCKERIGNORE.split("\n")
  .filter((l) => l.startsWith("!"))
  .map((l) => l.slice(1))
  .filter((p) => !DOCKERIGNORE.split("\n").includes(`${p}/*`));

// Regression case: release-targets-follow-dockerignore (#2699). The relay's file list was a hand copy of .dockerignore:
// a path it missed skipped the relay's release without a word.
test(
  "release-targets-follow-dockerignore: the relay releases on each file its image holds, and only those",
  () => {
    expect(LEAVES.length).toBeGreaterThan(0);
    const relay = (paths: string[], dockerignore = DOCKERIGNORE) =>
      targetsOf(paths, dockerignore).map((l) => l.endsWith(" relay"));
    expect(
      relay([
        ...LEAVES,
        ".dockerignore",
        "apps/push-relay/fly.toml",
        "apps/push-relay/relay.ts",
      ])
    ).toEqual(Array.from({ length: LEAVES.length + 3 }, () => true));
    expect(
      relay([
        "apps/voice/apps/server/src/made-up.ts",
        "apps/server/src/core/clockx.ts",
      ])
    ).toEqual([false, false]);
    // A leaf a PR adds releases the relay from that PR on.
    expect(
      relay(
        ["apps/server/src/core/made-up.ts"],
        `${DOCKERIGNORE}\n!apps/server/src/core/made-up.ts\n`
      )
    ).toEqual([true]);
  },
  ZSH_LIMIT_MS
);

test("each target releases on its own paths; docs and tools release nothing", () => {
  expect(
    targetsOf(
      [
        "apps/push-relay/push.ts",
        "apps/push-relay/fly.toml",
        "apps/server/src/core/clock.ts",
        "apps/server/src/memory/units.ts",
        "apps/voice/apps/ios/Life/App.swift",
        "docs/operations.md",
        "tools/release-main.sh",
        "README.md",
      ],
      DOCKERIGNORE
    )
  ).toEqual([
    "apps/push-relay/push.ts: mac relay",
    "apps/push-relay/fly.toml: relay",
    "apps/server/src/core/clock.ts: mac",
    "apps/server/src/memory/units.ts: mac",
    "apps/voice/apps/ios/Life/App.swift: phone",
    "docs/operations.md:",
    "tools/release-main.sh:",
    "README.md:",
  ]);
});

test("the PR numbers come from squash and merge subjects only", () => {
  expect(
    zsh(
      "pr_numbers",
      "A fix (#12)\nMerge pull request #34 from made-up/branch\nA plain commit\nMentions (#56) mid-subject\n"
    ).split("\n")
  ).toEqual(["12", "34", ""]);
});
