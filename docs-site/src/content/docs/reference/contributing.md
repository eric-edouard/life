---
title: Contributing
description: Repository setup, tests and pull requests.
---

Life's source repository is private today. This page covers how someone with repository access sets up a clone, runs tests and submits a change.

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
- iOS and Android are both first-class phone apps. Ship user-facing phone changes on both platforms together unless an explicit difference is approved.
- `apps/ios/Life/` builds for both iPhone and Mac Catalyst; keep shared views together and put platform-specific code in `Phone/` and `Mac/` folders.

## Submitting a change

Open a pull request on a topic branch, or send a patch with `git format-patch --stdout <base>..HEAD` through an approved private channel. Include:

- What changed and why.
- Which checks ran locally or in CI, and what remains unverified.
- A regression test for any bug fix, using only synthetic fixtures.

Next: [How it works and maps](how-it-works-and-maps.md).
