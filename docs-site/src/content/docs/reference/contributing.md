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

Life's source code is public on GitHub. This page covers setting up an isolated clone, running local checks, and submitting changes.

## Prerequisites and setup

Install Git and Bun `1.5.0`. Generating the iOS Xcode project also requires XcodeGen.

> **Note:** Work in an isolated checkout with no personal data, tokens, or signing keys. The server test harness runs against synthetic fixtures in `apps/server/src/test-data/`.

```sh
git switch -c my-change
bun install --frozen-lockfile --ignore-scripts
git config --local core.hooksPath .githooks
```

## Run tests and checks

Iterate locally with single-file tests and changed-file lint before pushing a branch:

| Check | Command |
| --- | --- |
| Single server or script test | `bun test --isolate ./apps/server/src/core/clip-words.test.ts` |
| Changed-file lint and layer checks | `bun run lint:changed` |
| Docs site build | `cd docs-site && bun install && bun run build` |
| Reference docs freshness check | `cd docs-site && bun scripts/generate-reference.ts --check` |
| Android unit tests and debug APK | `cd apps/android && ./gradlew testDebugUnitTest assembleDebug` |
| iOS Xcode project generation | `bun run ios:project` |

## Platform expectations

- **Desktop hosts**: macOS and Windows are both first-class hosts. Check both paths for shared host changes and note any untested platform.
- **Apps**: The iPhone, Mac, and Android apps are all first-class. Ship user-visible changes across all three together unless a difference is approved, and state what happens on each platform in any pull request that touches app code.
- **Apple shared code**: `apps/ios/Life/` builds for both iPhone and Mac Catalyst. Keep shared views together and place platform-specific code in `Phone/` and `Mac/` folders.

## Development code

None of the folders below ship in the installed product. Unit tests sit alongside the source files they cover.

| Path | What it holds |
| --- | --- |
| `scripts/gates/`, `rules/` | Checks for privacy, code layers, stored data, and style (`bun run check`). |
| `scripts/doors/`, `tools/` | Merging, closing, and promotion to the `production` branch. |
| `scripts/release/`, `scripts/packaging/` | Releases and app packaging builds. |
| `scripts/evals/`, `scripts/bench/`, `scripts/e2e/`, `scripts/voice/` | Measurements for AI answers, performance, end-to-end flows, and voice. |
| `scripts/gen/`, `apps/design/`, `assets/` | Generated documents and code, the design viewer, and brand files. |

Pushed branches can run test groups on GitHub's runners (`.github/workflows/portable.yml`). Code reaches `production` only after a promoter runs the full checks on a snapshot of `main`; if a check fails, it starts an agent to repair it.

## Submitting a change

Open a pull request from a topic branch, or send a patch generated with `git format-patch --stdout <base>..HEAD` through an approved private channel. Include:

- What changed and why
- Which checks ran locally or in CI, and what remains unverified
- A regression test for any bug fix, using only synthetic fixtures

## Next steps

- [How it works](how-it-works.md): browse the 35 mechanism pages covering voice, memory, agents, and security
- [Architecture](architecture.md): see how programs, processes, ports, and server layers fit together
- [Memory files](memory-files.md): inspect the durable data and host state file formats
