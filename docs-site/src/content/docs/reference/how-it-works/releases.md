---
title: "Signed, verifiable releases"
description: "Builds, signs, attests and publishes releases from verified commits, and lets users or the app verify each file."
code:
  - .github/workflows/portable.yml
  - .github/workflows/release-cache.yml
  - .github/workflows/release.yml
  - apps/mac/Sources/LifeApp/MacUpdates.swift
  - apps/server/src/core/pinned.ts
  - apps/server/src/host/windows/update.ts
  - docs/releasing.md
  - docs/workflow.md
  - scripts/doors/merge-pr.ts
  - scripts/doors/promotion-run.ts
  - scripts/doors/promotion-swift.ts
  - scripts/doors/promotion.ts
  - scripts/packaging/app.ts
  - scripts/packaging/check-windows-install.ps1
  - scripts/packaging/windows.ts
  - scripts/release/check-mac-dmg.ts
  - scripts/release/check-mac-update.ts
  - scripts/release/embed-release-notes.ts
  - scripts/release/mac-delta.ts
  - scripts/release/release-assets.ts
  - scripts/release/release-cut.ts
  - scripts/release/release-notes.ts
  - scripts/release/release-platforms.ts
  - scripts/release/release-run.ts
  - scripts/release/release.ts
  - scripts/release/sparkle-signature.ts
  - scripts/release/testflight-delivery.ts
  - scripts/release/testflight-external.ts
  - scripts/release/testflight-ipa.ts
  - scripts/release/testflight-repair.ts
  - scripts/release/testflight.ts
  - tools/promote.sh
---

Public releases of Life are built from verified, tagged commits on GitHub runners. Each desktop file published by the GitHub workflow carries a public provenance attestation linking the binary to its exact commit and workflow, and the Mac app is signed with a Developer ID certificate and notarized by Apple. Installed apps verify updates before applying them, and the owner approves each installation.

| Platform | Code signature | GitHub provenance attestation | Update verification |
| --- | --- | --- | --- |
| macOS (GitHub release) | Developer ID + Apple notarization + EdDSA update signature | Yes | Sparkle verifies signature before install |
| macOS (manual release) | Developer ID + Apple notarization + EdDSA update signature | No | Sparkle verifies signature before install |
| Windows | Unsigned | Yes | Host verifies size and SHA-256 checksum against feed |
| iPhone (TestFlight) | Signed on maintainer's Mac | No | Distributed through Apple TestFlight |

> **Note:** A provenance attestation proves which commit and workflow built a file, not that the code is bug-free. Life does not guarantee byte-for-byte reproducible builds.

## Steps

1. **Merge on main** (GitHub): Reviewed changes land on the `main` development branch without being published.

   Because `main` moves quickly and can contain regressions, users never receive builds directly from it. The maintainer's own devices follow `main` as the first real-world test.

2. **Verified production version** (GitHub): All required checks run against one exact commit before the production branch advances to it.

   While `main` has unverified commits, the maintainer's Mac starts a verification round at most every 10 minutes, running the full check suite on GitHub runners and the remaining checks on the Mac. If GitHub's macOS Swift job ends without acquiring a runner, the maintainer's build Mac can run the full Swift check on a clean detached checkout of that exact commit and write a verified receipt; only a pass counts, and any failure or timeout still falls back to GitHub reruns.

   A failure holds the production branch in place and triggers a repair. Changes to the checks themselves require independent approval first. Each passing round receives an internal version number.

3. **Release decision and audit** (Owner): The maintainer selects a verified production commit to release, and a fresh agent audits that exact commit for privacy.

   Only a verified production commit can become a public release. The auditing agent did not work on the changes being released; it inspects the commit for data leaks, and only a `"safe"` verdict permits the release to proceed. The same decision approves the protected GitHub jobs for that release.

4. **Verified release tag** (GitHub): A version tag records the version number, release notes, and audit verdict, which GitHub validates before any signing runs.

   Public versions end in `.0` (such as `v1.2.0`). The first job verifies that the tag points to a verified production commit and contains the exact release notes plus the line `Independent privacy audit: safe`.

   Protected jobs wait for explicit human approval so a tag cannot reach signing keys automatically. A release can ship all platforms, desktop apps only, or mobile apps only, and the job selects which of Mac and Windows changed.

5. **Mac build on GitHub** (GitHub): Builds the Mac app on a GitHub runner from the tagged commit using pinned build action versions.

   The job checks out the exact commit, installs exact dependency versions from the lock file, and verifies fixed checksums on external downloads before use.

   To save build time, the job can reuse unsigned components from an earlier production build whose inputs did not change, rebuilding everything else. Because of this caching, Life makes no claim that two independent builds produce identical bytes.

6. **Signing and notarization** (GitHub): Signs the Mac app, submits it to Apple for notarization, and signs the update packages with a second key.

   The Developer ID signature identifies the signer and detects tampering. Apple's notarization is an automated malware scan (not a behavioral review) whose ticket is stapled to the app so macOS can verify it offline.

   The full update ZIP receives an EdDSA signature recorded in the update feed. Alongside it, the job builds a smaller EdDSA-signed delta package containing only changes since the previous public release; Macs on that exact version download the delta and fall back to the full ZIP if it fails. The first-install DMG is signed and notarized as well.

7. **Installation and update check** (GitHub): Validates the new app, the upgrade path from the previous release, and the previous release's installability before publication.

   The job confirms that the new app passes macOS security checks with its Apple ticket, has a higher version number, matches the previous release's update key, uses the same signer, and embeds the app window built, signed, and notarized from the same commit.

   It also verifies that the previous release still installs (preserving the rollback path), mounts the new DMG, and launches the app. Any failure halts publication.

8. **Provenance attestation** (GitHub): Publishes a signed record linking each new Mac and Windows binary to its source commit and workflow.

   GitHub signs a statement containing the file checksum, repository, commit, and workflow using the workflow's own GitHub identity, so Life stores no extra signing key for attestation. Installers and update packages receive attestations; the small feed files that list them do not.

9. **Public GitHub release** (GitHub): Publishes all downloads, update feeds, and approved release notes together once every selected build passes.

   When a desktop platform did not change (including in a mobile-only release), the job copies its files from the previous release after verifying their checksums so their original attestations remain valid. When Android is unchanged, the release marks it so phones look back to the last release containing an APK.

   When GitHub has no available Mac runner, the maintainer can publish a Mac release manually after running the same Mac checks. That binary is signed and notarized, but carries no GitHub attestation.

10. **Public attestation check** (Owner): Anyone can verify a downloaded file against its public build record with the GitHub CLI.

    ```bash
    gh attestation verify <file> --repo <life-repo>
    ```

    Success confirms that the exact file was built by a workflow in Life's repository. If no attestation is found, the file was modified, came from another source, or was published manually—the command cannot distinguish between those cases. On macOS, the Developer ID signature and Apple notarization can still be verified directly.

11. **Pre-install update check** (Computer): The installed app verifies each downloaded update and installs only after the owner accepts.

    On macOS, Sparkle checks for updates every hour and verifies the download signature before installing (the release job already verified the signature and signer before publication). Automatic download and installation are off.

    On Windows, Life checks at startup and every 6 hours, verifying the package size and SHA-256 checksum against the feed. This catches corruption or a swapped file, but is not a publisher signature.

    Update checks are on by default and can be turned off. See [App updates](updates.md).

## Other paths

- **Release keys** (GitHub): Three private Mac release secrets are stored in GitHub, restricted to the production branch or a version tag, while the maintainer keeps originals in a password manager and a separate keychain: the Developer ID certificate (loaded into a temporary keychain deleted at build end), the App Store Connect key (for notarization), and the EdDSA key (for updates; its public half is stored in the codebase and inside every Mac app). The iPhone signing certificate never goes to GitHub and stays on the maintainer's Mac.
- **Windows build and check** (GitHub): Runs on a GitHub runner only when Windows files changed. The job installs Life silently and verifies setup, the phone connection, and local speech. Because Windows packages are unsigned, Windows may display "Unknown publisher"; the GitHub attestation still proves build origin. If any selected platform fails, neither platform is published.
- **iPhone release** (Outside service): The maintainer's Mac verifies the approved tag, archives unsigned from a clean copy of that commit, signs at export with the App Store Connect key and the tag's declared entitlements, and uploads to TestFlight only if the iPhone app changed. The internal test group can receive the build before desktop releases go public. If delivery fails before an upload starts, the promoter launches one "TestFlight repair" agent that can fix the cause and retry up to 3 times; an uncertain upload is never retried and is settled against Apple. Once the GitHub release is public, the build enters Apple's beta review for the external test group, where TestFlight installs updates according to each user's setting.

## Next steps

- [Updates (Privacy and security)](../../maintenance/updates.md#privacy-and-security): what leaves the computer during update checks and how to turn them off
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
