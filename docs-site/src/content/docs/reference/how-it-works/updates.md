---
title: "App updates"
description: "Installs a new version, copies each store before converting it, and never puts an old app back on converted data."
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/update/HostUpdates.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/update/NewVersion.kt
  - apps/ios/Kit/Sources/LifeReadState/HostUpdates.swift
  - apps/ios/Kit/Sources/LifeTransport/HostUpdate.swift
  - apps/ios/Kit/Sources/LifeTransport/PhoneVersionFit.swift
  - apps/ios/Life/Settings/UpdatesPage.swift
  - apps/mac/Sources/LifeApp/AheadDownload.swift
  - apps/mac/Sources/LifeApp/HelperUpdates.swift
  - apps/mac/Sources/LifeApp/MacUpdates.swift
  - apps/mac/Sources/LifeApp/UpdateDriver.swift
  - apps/mac/Sources/LifeRecovery/main.swift
  - apps/mac/Sources/MacRecovery/Observation.swift
  - apps/mac/Sources/MacRecovery/Transaction.swift
  - apps/server/src/agent-service-reads/agent-service-shape.ts
  - apps/server/src/agent-service/main-session/host-updated-turn.ts
  - apps/server/src/agent-service/store/store-step.ts
  - apps/server/src/core/settings.ts
  - apps/server/src/core/sqlite.ts
  - apps/server/src/host/gateway.ts
  - apps/server/src/host/health/update-checks-policy.ts
  - apps/server/src/host/http/host-update-routes.ts
  - apps/server/src/host/http/minimal-gateway.ts
  - apps/server/src/host/http/server.ts
  - apps/server/src/host/updates/bundled-release-notes.ts
  - apps/server/src/host/updates/convert-chat-marks.ts
  - apps/server/src/host/updates/host-update-push.ts
  - apps/server/src/host/updates/host-update-status.ts
  - apps/server/src/host/updates/parked-update.ts
  - apps/server/src/host/updates/recovery-handshake.ts
  - apps/server/src/host/updates/startup-admission.ts
  - apps/server/src/host/windows/feed-asset.ts
  - apps/server/src/host/windows/recover-update.ps1
  - apps/server/src/host/windows/supervisor-loop.ts
  - apps/server/src/host/windows/update.ts
  - apps/server/src/host/windows/windows-recovery.ts
  - apps/server/src/memory/matters/convert-daily-todo-limit.ts
  - apps/server/src/memory/matters/convert-instructions-v2.ts
  - packages/voice-db/src/index.ts
---

App updates install a new version of Life, back up each local store before converting it to a new format, and enforce a strict one-way boundary so an older app never runs against converted data.

The risk in an update is not the download—it is data conversion. Life records an exact boundary on disk: if the new version fails before crossing it, the recovery program restores the previous version; once crossed, only the new version (or a newer release) may continue. During startup, a minimal gateway stays open so the paired phone can display live progress or report a problem.

The owner can accept an update from the paired phone or directly at the computer.

| Update path | Feed check interval | Automatic rollback before boundary |
| --- | --- | --- |
| Windows (accepted on phone or PC) | At startup and every 6 hours | Yes |
| macOS (accepted on phone) | Every hour (Sparkle) | Yes |
| macOS (accepted at the Mac) | Every hour (Sparkle) | No (installed directly by Sparkle) |

## Steps

1. **Release feed check** (Computer): Polls the public release feed—every hour on macOS via Sparkle, and at startup plus every 6 hours on Windows.

   Neither platform downloads updates automatically unless the owner enabled **Download updates ahead**. Update checks are on by default and can be turned off, which also stops offers on the phone. See [Signed, verifiable releases](releases.md).

2. **Update offer** (Phone): Displays the new version on the computer and in the phone app, sending one notification per version.

   The computer reports the release to the paired phone with a single-use offer identifier. The phone shows an **Update** button in the Life conversation and a dedicated Settings page with the release notes. If free disk space is too low or the release omits store-format metadata, the phone directs the owner to update at the computer instead.

3. **Owner update choice** (Owner): Chooses **Update**, **Later**, or **Skip**. Nothing downloads or installs before **Update** (unless **Download updates ahead** is on, in which case the verified download is already ready and the phone says so).

   The phone sends only the choice and the offer identifier—never a version number or download URL—leaving the computer to resolve the offer. The choice is valid for 60 seconds and accepted only from a paired phone. If the connection drops after tapping **Update**, the phone waits and re-reads status without resending the choice.

4. **Download verification** (Computer): Verifies the downloaded file, then waits for active background work to finish before installing.

   Windows checks file size and SHA-256 digest against the release feed; macOS uses Sparkle's signature verification. Pre-downloaded updates are verified on arrival and again before installation, and any mismatch aborts the install.

   Installation waits while a nightly run or import is active (blocking new nightly runs meanwhile). The phone shows what the update is waiting for, and the owner can cancel until installation begins. On macOS, a phone-started update that waits nearly an hour times out with a prompt to retry. See [Signed, verifiable releases](releases.md).

5. **Previous app backup** (Stored locally): Copies the currently installed app and logs every update phase so recovery survives crashes and power cuts.

   A separate recovery program—running outside the app folder and registered to start at login—copies the installed app, verifies a fingerprint of all its files, and writes each phase to disk. It requires free space equal to several times the update size. If preconditions fail (such as low disk space), phone-initiated updates are refused; the owner can still install at the computer without automatic rollback. Updates accepted directly at a Mac skip this copy.

6. **Startup minimal gateway** (Computer): Starts first to serve only update status and sign-in renewal to the paired phone while stores remain unconverted.

   Because data stores may not yet match the new version, the minimal gateway exposes no memory reads or writes. Once startup checks pass, the full gateway takes over on the same port without dropping the connection; on failure, the minimal gateway stays open to report the error. See [Encrypted phone connection](private-connection.md).

7. **Store format check** (Computer): Inspects settings, standing instructions, chat marks, and the agent service's database on every startup before any other helper launches.

   Running on every startup handles upgrades that skipped multiple versions, under a lock that prevents concurrent conversions. If no store needs conversion, startup continues normally. Development checkouts are refused access to the installed app's data.

8. **Write boundary record** (Stored locally): Writes to disk that converted data may now exist, permanently disabling rollback to the previous version.

   Before its first write, the new version requests permission from the recovery program, which persists the new phase first and then confirms. The new version waits up to 90 seconds and changes nothing without confirmation. The boundary is also crossed if the release changes a store converted later, such as the voice server's database. A heartbeat is written every 15 seconds; 120 seconds without one marks the update as needing repair. When no recovery program supervises the update (such as an update accepted at a Mac), conversion begins right after the store copies.

9. **Pre-conversion store copies** (Stored locally): Copies each store locally immediately before converting it.

   Settings and chat marks are copied alongside their originals, standing instructions into a separate folder, and the agent service's database as a single consistent file. These copies cover only the store being converted and are excluded from daily backups. See [Encrypted backups and restore](backups.md).

10. **Ordered store conversion** (Computer): Converts settings, standing instructions, chat marks, and the agent service's database in sequence, each by its owning component under its own lock.

    Any legacy daily to-do limit is saved as a standing instruction first because newer settings no longer store it. The agent service's database is verified for integrity after conversion. If one conversion fails, later conversions do not run; the next startup recognizes completed conversions and resumes from the remaining ones. The voice server converts its own database when it starts afterward, and search indexes rebuild from source data rather than converting in place.

11. **Post-start health check** (Computer): Requires the gateway and helpers to stay continuously healthy for 90 seconds within a 10-minute window before marking the update complete.

    The phone shows the update as done as soon as the new version's helpers are running, responding, and finished converting; if the new version crashes later during the 90-second watch, the phone reports that the previous version was restored. A build that launches and immediately crashes never counts as healthy.

12. **Update summary message** (Computer): Posts one conversation message and sends one notification summarizing what changed.

    A read-only AI turn on the owner's account reads the bundled release notes (unable to send, edit files, or run commands) and follows standing instructions—staying silent if instructed not to report updates. If no AI account is available, Life posts a plain summary; if agents are off, no message is sent. Each update is reported once. See [Question answering](answer.md).

## Other paths

- **Rollback to previous version** (Computer): If the new version fails before the write boundary, the recovery program re-verifies the saved app copy, restores the previous version, and verifies its health check. Because no data was converted, no store restore is needed. The app reports the rollback and stops offering the failed version. Unavailable for updates accepted directly at a Mac (which make no saved copy).
- **Forward repair mode** (Computer): If the new version fails after the write boundary (or if a release changes store formats and fails its health check), Life keeps the new version rather than rolling back onto converted data and retries conversion on the next startup. The minimal gateway stays open, the phone reports that repair is needed, pre-conversion store copies stay on disk, and a newer release can be accepted at the computer to fix the issue.
- **Second Mac update** (Computer): Automatically tracks the host's version from GitHub while the host's update checks are enabled. The host reports its version and update-check setting on every heartbeat; the second Mac checks every minute and uses Sparkle to download and install the matching signed release without a click (retrying failed updates every 15 minutes or after wake). Sparkle refuses downgrades, and manual checks from the second Mac's menu never exceed the host's version. After 3 failures on the same version—or if the app is not writable by the user account—it stops retrying and prompts on the second Mac. No recovery watcher runs because a second Mac converts no stored data.
- **Phone app update** (Phone): Phone and computer exchange supported connection protocol ranges. If they do not overlap, the phone shows which side to update first (displaying "Step 1 of 2" when both need updates). On iPhone, the button opens TestFlight (where automatic updates install new builds without interaction); on Android, the button downloads the new APK for the owner to install. See [Signed, verifiable releases](releases.md).

## Next steps

- [Updates (Privacy and security)](../../maintenance/updates.md#privacy-and-security): what leaves the computer during update checks and how to control them
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
