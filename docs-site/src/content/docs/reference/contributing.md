---
title: Contributing
description: Repository setup, tests, development folders and pull requests.
code:
  - package.json
  - .githooks/*
  - .github/workflows/portable.yml
  - scripts/gates/check.ts
  - scripts/gates/changed-lint.ts
  - scripts/doors/promotion.ts
  - tools/promote.sh
  - tools/merge-pr.sh
  - docs-site/scripts/generate-reference.ts
  - apps/android/app/build.gradle.kts
---

Life's source code is public on GitHub. This page covers how to set up a clone, run tests and submit a change.

## Prerequisites and setup

Install Git and Bun `1.5.0`. Generating the iOS project also needs XcodeGen. Use an isolated checkout without personal data, tokens or signing keys. The server test harness uses synthetic fixtures in `apps/server/src/test-data/`.

```sh
git switch -c my-change
bun install --frozen-lockfile --ignore-scripts
git config --local core.hooksPath .githooks
```

## Run tests and checks

Iterate locally with single-file tests and changed-file lint:

- **Single server or script test:** `bun test --isolate ./apps/server/src/core/clip-words.test.ts`
- **Changed-file lint and layer checks:** `bun run lint:changed`
- **Docs site build:** `cd docs-site && bun install && bun run build`
- **Reference docs freshness check:** `cd docs-site && bun scripts/generate-reference.ts --check`
- **Android unit tests and debug APK:** `cd apps/android && ./gradlew testDebugUnitTest assembleDebug`
- **iOS Xcode project generation:** `bun run ios:project`

## Platform expectations

- macOS and Windows are both first-class hosts. Check both paths for shared host changes and note any untested platform.
- The iPhone, Mac and Android apps are all first-class. Ship what a person sees on all three together, unless a difference is approved. A pull request that changes app code says what happens on each.
- `apps/ios/Life/` builds for both iPhone and Mac Catalyst; keep shared views together and put platform-specific code in `Phone/` and `Mac/` folders.

## Development code

None of this runs in the installed product. Tests sit beside the code they check.

| Path | What it holds |
| --- | --- |
| `scripts/gates/`, `rules/` | Checks for privacy, code layers, stored data and style (`bun run check`). |
| `scripts/doors/`, `tools/` | Merging, closing and promotion to the `production` branch. |
| `scripts/release/`, `scripts/packaging/` | Releases and the builds of the apps. |
| `scripts/evals/`, `scripts/bench/`, `scripts/e2e/`, `scripts/voice/` | Measures of AI answers, speed, complete user flows and voice. |
| `scripts/gen/`, `apps/design/`, `assets/` | Generated documents and code, the design viewer and brand files. |

Pushed branches can run the test groups on GitHub's runners (`.github/workflows/portable.yml`). Code reaches `production` only after a promoter has run the full checks on a snapshot of `main`; when one fails, it starts an agent to repair it.

## Submitting a change

Open a pull request on a topic branch, or send a patch with `git format-patch --stdout <base>..HEAD` through an approved private channel. Include:

- What changed and why.
- Which checks ran locally or in CI, and what remains unverified.
- A regression test for any bug fix, using only synthetic fixtures.

Next: [How it works](how-it-works.md).
