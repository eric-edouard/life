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

Builds, signs, attests and publishes releases from verified commits, and lets users or the app verify each file.

The installed app should come from the tagged commit that built it. A public release is built from a tagged commit on GitHub's computers. Files published by that workflow have a public record, called a provenance attestation, that names the commit and the workflow. Anyone can check it.

The Mac app is also signed with a developer certificate and checked by Apple. The app verifies an update before installing it, and the owner of the computer accepts each installation.

The limits: Windows packages are not signed. A Mac file can be published by hand when GitHub has no free Mac, and such a file has no attestation. The iPhone build is signed on the maintainer's Mac and has no attestation either. Life does not promise that a second build from the same code gives identical bytes. The attestation proves where a file was built, not that the code is free of errors.

## Steps

1. **Merge on main** (GitHub): Adds a reviewed change to the development branch. This does not publish it.

   Main receives changes quickly and may contain failures. For that reason users never get a build from main.

   The maintainer's own devices follow main as a first real test.

2. **Verified production version** (GitHub): Runs all checks on one exact commit before the production branch moves to it.

   While main has unverified work, the maintainer's Mac starts a new round at most every 10 minutes. It fixes one commit, runs the complete checks on GitHub's computers and runs the remaining checks on the Mac. When GitHub's macOS Swift job ends without getting a runner, the maintainer's own build Mac can run the full Swift check on a clean detached checkout of that exact commit and write a verified receipt; only a pass counts, and any failure or timeout still falls back to GitHub reruns.

   A failure leaves production where it is and starts a repair. A change to the checks themselves needs an independent approval first. Each successful round gets an internal version number.

3. **Release decision and audit** (You): The maintainer decides to release. A fresh agent then audits this exact commit for privacy.

   Only a production commit can become a public release. The auditing agent did not work on the change. It is asked whether any of the user's data will leak, and only the answer "safe" allows the release to continue.

   The same decision approves the protected GitHub jobs of that one release.

4. **Verified release tag** (GitHub): Marks the commit with a version, its notes and the audit result. GitHub checks them before any signing.

   A public version ends in .0, such as v1.2.0. The first job checks that the tag points to a verified production commit and contains the exact notes and the line "Independent privacy audit: safe".

   The protected jobs of a tag wait for approval. This keeps a new tag from reaching the signing keys without a person's decision. A release can ship all platforms, the computer apps alone, or the mobile apps alone, and the job selects which of Mac and Windows changed.

5. **Mac build on GitHub** (GitHub): Builds the Mac app on a GitHub computer from the tagged commit, with pinned versions of build actions.

   The job checks out the commit and installs the exact dependency versions from the lock file. Downloads with a fixed checksum are checked again before use.

   To save time, it can reuse unsigned parts from an earlier production build. Parts whose inputs changed are built again. So the attestation names the commit and workflow, but Life makes no claim that an independent build would be identical byte for byte.

6. **Signing and notarization** (GitHub): Signs the app, sends it to Apple for a malware check, and signs the update file with a second key.

   The Developer ID signature shows who signed the app and whether it was changed. Apple's notarization is an automatic check, not a review of Life's behavior. Its ticket is attached to the app, so a Mac can check it offline.

   The ZIP file for updates gets the separate EdDSA signature, which goes into the update feed. Beside it, the release job builds a smaller EdDSA-signed delta download containing only what changed since the previous public release; Macs on that exact version take the delta and fall back to the full ZIP if it fails. The DMG file for first installation is signed and notarized too.

7. **Installation and update check** (GitHub): Checks the new app, its update from the previous release and the previous version before publication.

   The new app must pass macOS' own security check with its Apple ticket. Its version must be higher, its update signature must match the key in the previous release, and it must have the same signer.

   The new app must also contain the app window, built from the same commit and signed and notarized with it.

   The previous release must still install, because that is the way back after a bad update. The job also opens the DMG file and starts the app. A failure stops publication.

8. **Provenance attestation** (GitHub): Records publicly which commit and workflow produced each new Mac and Windows file.

   GitHub signs a statement with the file's checksum, the repository, the commit and the workflow. The statement uses the workflow's own GitHub identity, so Life stores no additional signing key for it.

   The installers and update packages are covered. The small feed files that list them are not.

9. **Public GitHub release** (GitHub): Publishes the downloads, update feeds and approved notes together after every selected build passed.

   If a computer platform did not change (including in a mobile-only release), its last files are copied from the previous release after their checksums are verified, and their original attestations still apply. When a release leaves the Android app unchanged, it marks it so phones look back to the last release with an APK.

   A Mac release can also be published by hand on the maintainer's decision, after the same Mac checks. Its app is signed and notarized, but it has no GitHub attestation.

10. **Public attestation check** (You): One GitHub command compares a downloaded file with its public build record.

   With GitHub's command-line program installed, run: gh attestation verify <file> --repo <life-repo>. Success means that this exact file was built by a workflow in Life's repository.

   If no attestation is found, the file was changed, came from elsewhere or was published by hand. The command cannot tell these cases apart. On a Mac, the developer signature and Apple's notarization can still be checked.

11. **Pre-install update check** (Computer): The installed app checks the downloaded update. It installs only after the user accepts.

   On a Mac, the update program Sparkle looks for a new version every hour. Sparkle checks the download before it installs it. Before publication, the release job has already checked the update signature and the signer. Automatic download and installation are off.

   On Windows, Life looks when it starts and every six hours. It compares the package's size and SHA-256 checksum with the feed. This detects a damaged or different file, but it is not a publisher's signature.

   Update checks are on by default and can be turned off. See [App updates](updates.md).

## Other paths

- **Release keys** (GitHub): Hold three private Mac release keys as GitHub secrets, with the originals held by the maintainer.

   The Developer ID certificate signs the app. An App Store Connect key lets the job ask Apple for notarization. An EdDSA key signs each update for the app's updater. The release jobs read them through GitHub settings that accept only the production branch or a version tag.

   The maintainer keeps them in a password manager and a separate keychain. During a build, the certificate is in a temporary keychain that is deleted at the end. The public half of the update key is in the code and inside each Mac app.

   The iPhone signing certificate is not on GitHub. It stays on the maintainer's Mac.

- **Windows build and check** (GitHub): Builds and installs the Windows package on a GitHub computer. The package is not signed.

   The job installs Life silently, then checks setup, the phone connection and local speech. It runs only when Windows files changed.

   Without a signing certificate, Windows can show "Unknown publisher". The GitHub attestation can still show where the file was built. If one selected platform fails, neither is published.

- **iPhone release** (Outside service): The maintainer's Mac signs the iPhone app and uploads it to TestFlight, Apple's test service.

   The Mac first checks the approved tag, archives unsigned from a clean copy of its commit, and signs at export with the App Store Connect key and the tag's declared entitlements. It uploads only if the iPhone app changed. The internal test group can receive the build before the computer versions are public.

   If delivery fails before an upload starts, the promoter starts one “TestFlight repair” agent that can fix the cause and retry up to three times. An uncertain upload is never retried and is settled against Apple.

   After the GitHub release is public, the build goes to Apple's beta review and the external test group. Apple decides when those users receive it. TestFlight installs it according to each user's update setting.

Privacy and security: [Updates](../../maintenance/updates.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
