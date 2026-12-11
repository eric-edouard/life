import { expect, test as it } from "bun:test";

// tools/release-targets.zsh, release-main.sh's pure parts. One zsh call per group, each with a time limit (#1790).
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

/** Each path's targets, "path: mac relay", as release-main.sh decides them. */
const targetsOf = (paths: string[]) =>
  zsh(
    'while read p; do print -rn -- "$p:"; for t in $RELEASE_TARGETS; do print -r -- $p | touches $t && print -n " $t"; done; print; done',
    `${paths.join("\n")}\n`
  )
    .trim()
    .split("\n");

// Regression case: release-targets-follow-dockerignore (#2699). The relay's file list was a hand copy of .dockerignore:
// a path it missed skipped the relay's release without a word. Each relay's image is now its own folder.
// Regression case: web-relay-not-mac-release (10 Dec 2026): a web relay edit rebuilt the Mac app and deployed nothing.
it(
  "release-targets-follow-dockerignore, web-relay-not-mac-release: each target releases on its own paths, and only those",
  () => {
    expect(
      targetsOf([
        "apps/push-relay/push.ts",
        "apps/push-relay/relay.ts",
        "apps/push-relay/fly.toml",
        "apps/push-relay/image/bun.lock",
        "apps/push-relay/relay.test.ts",
        "apps/web-relay/relay.ts",
        "apps/web-relay/fly.toml",
        "apps/web-relay/relay.test.ts",
        "apps/web-relay/test-support/attestation.ts",
        "apps/push-relay/.dockerignore",
        "apps/web-relay/.dockerignore",
        "apps/server/src/core/clock.ts",
        "apps/server/src/memory/units/units.ts",
        "apps/ios/Life/App.swift",
        "assets/fonts/Inter.ttf",
        "docs/operations.md",
        "tools/release-main.sh",
        "README.md",
      ])
    ).toStrictEqual([
      "apps/push-relay/push.ts: mac relay",
      "apps/push-relay/relay.ts: mac relay",
      "apps/push-relay/fly.toml: relay",
      "apps/push-relay/image/bun.lock: relay",
      "apps/push-relay/relay.test.ts: mac",
      "apps/web-relay/relay.ts: web",
      "apps/web-relay/fly.toml: web",
      "apps/web-relay/relay.test.ts:",
      "apps/web-relay/test-support/attestation.ts:",
      "apps/push-relay/.dockerignore: relay",
      "apps/web-relay/.dockerignore: web",
      "apps/server/src/core/clock.ts: mac",
      "apps/server/src/memory/units/units.ts: mac",
      "apps/ios/Life/App.swift: phone",
      "assets/fonts/Inter.ttf: mac phone",
      "docs/operations.md:",
      "tools/release-main.sh:",
      "README.md:",
    ]);
  },
  ZSH_LIMIT_MS
);

it("the PR numbers come from squash and merge subjects only", () => {
  expect(
    zsh(
      "pr_numbers",
      "A fix (#12)\nMerge pull request #34 from made-up/branch\nA plain commit\nMentions (#56) mid-subject\n"
    ).split("\n")
  ).toStrictEqual(["12", "34", ""]);
});
