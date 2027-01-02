---
title: Storage and encryption
description: Where Life stores data on your computer, phone and backups, and which items are encrypted.
code:
  - apps/server/src/core/paths.ts
  - apps/server/src/core/secret.ts
  - apps/server/src/core/restic.ts
  - apps/server/src/host/backups/*.ts
  - apps/server/src/host/platform/mac-storage.ts
  - apps/server/src/host/platform/storage-encryption-windows.ts
  - apps/server/src/host/health/storage-encryption-gate.ts
  - apps/server/src/host/acts/encrypt-by-his-word.ts
  - apps/server/src/host/http/storage-routes.ts
  - apps/server/src/host/owner-requests/encryption-ask.ts
  - apps/server/src/host/http/code-save-routes.ts
  - apps/mac/Sources/LifeApp/StorageConverting.swift
  - apps/mac/Sources/LifeApp/StorageOpening.swift
  - apps/mac/Sources/LifeApp/StorageState.swift
  - apps/mac/Sources/MacRecovery/Storage*.swift
  - apps/ios/Life/Settings/Areas/Privacy/EncryptionSheet.swift
  - apps/ios/LifeSettingsUI/Sources/LifeSettingsCore/EncryptionWindow.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/EncryptionPage.kt
  - apps/server/src/memory/store/commit-memory.ts
  - apps/ios/Kit/Sources/MacLink/Keychain.swift
  - apps/ios/Kit/Sources/MacLink/SavedLogins.swift
  - apps/server/src/host/windows/encrypt-new-install.ts
---

Life stores your memory, recordings, and keys on your computer. On macOS 26 or later and on Windows editions and NTFS volumes that support Encrypting File System (EFS), a new install encrypts that folder before setup opens. Existing installs encrypt the folder once a backup is verified and your recovery key is saved: automatically on Windows, and after your approval on a Mac with macOS 26 or later. Otherwise, Life does not encrypt those files. Backups are always encrypted, and phones encrypt keys and passwords.

## On your computer

Life stores its application files in `~/Library/Application Support/Life` on macOS and `%LOCALAPPDATA%\Life` on Windows.

| Data | Encrypted by Life |
| --- | --- |
| Memory, people, and matters | When folder encryption is on (on Windows, except `logs` and `tray`) |
| Copies of messages, voice recordings, transcripts, and voiceprints | When folder encryption is on |
| Words on screen, if enabled | When folder encryption is on |
| Imported ChatGPT and Claude conversations | When folder encryption is on |
| Keys, sign-ins, and passwords for services | When folder encryption is on; otherwise no (on a Mac, readable only by your user) |
| Saved copies in **Codes and passwords** | Yes, with your separate Vault recovery key; the computer holds only ciphertext, record IDs, sizes, and deleted IDs |
| Backups | Yes |

The memory's version history is a local Git repository. Life refuses to commit new versions if someone adds a remote.

### New install on macOS

When opened from Applications on macOS 26 or later, Life encrypts its empty folder at first launch without prompting or requiring a backup first. If macOS refuses, setup continues without encryption. Setup and **Settings → Computer → Encryption** explain why whenever your Mac cannot encrypt.

> **Tip:** After a restart, macOS may prompt for a password to open Life's volume. You can close that dialog. Life opens the volume itself. To prevent the prompt from reappearing, open **Encryption** on your paired phone, tap **Stop asking**, and approve with your computer's password.

### Enable encryption on an existing Mac install

Life prompts you once, and the switch remains available in **Settings → Computer → Encryption**. Prerequisites:

- macOS 26 or later
- A backup verified on this Mac within the last 48 hours (including voice backups when recordings exist)
- A saved recovery key
- Free disk space equal to a second copy of Life's folder plus 10 GiB

To encrypt your existing folder:

1. On your paired phone, tap **Encrypt Life’s files** and approve with your computer's password.
2. Life stops, copies its folder to an encrypted volume, and verifies every file. If anything differs or another program is using the folder, Life returns to the original folder and reports the error.
3. Life restarts automatically. Later restarts require no extra action because the volume's key is stored in the Mac's login Keychain.
4. The readable original folder remains on disk until you tap **Delete original**, which appears after a subsequent restart and new verified backups.

> **Warning:** Programs running as your user can still read files while the encrypted volume is open. On a Mac with FileVault off and automatic sign-in on, someone holding the whole disk may recover the key. Deleting the original folder does not erase old disk blocks or system snapshots.

### Encryption on Windows

A new install encrypts its empty folder before setup opens, with no backup required first; if Windows refuses, setup continues without encryption. On an existing install, encryption runs at startup once backups are enabled, verified on that computer (including voice backups when recordings exist), and your recovery key is saved. EFS is not available on Windows Home or non-NTFS volumes.

Windows may show its own prompt to back up your file encryption key. Life already stores a copy locked with your recovery key in `%LOCALAPPDATA%\Life Storage`.

> **Warning:** With Windows EFS, file and folder names remain readable, programs running as your Windows user can still read decrypted files, and resetting your Windows password as an administrator loses the EFS key. To regain access, double-click the newest `.pfx` file in `Life Storage` and enter your recovery key as its password, or restore a backup. Without the recovery key or a backup, nothing can open those files.

## Backups

When backup is enabled, Life builds a temporary plaintext staging copy, encrypts it into your chosen cloud folder, and removes the staged files after each snapshot attempt. A computer move unpacks inside Life's folder, never in the system temporary folder.

Only your recovery key can open a backup. Life stores a copy on your computer so it can create backups; keep a separate copy somewhere safe. On iPhone, the recovery key can also sync through iCloud Keychain. On Android, saved recovery keys stay in local Keystore and can be revealed offline after device authentication.

- **Regular backups**: Exclude service keys and sign-ins, and include any encrypted copies saved in **Codes and passwords**.
- **Computer-move backups**: Include encrypted connection keys and your OpenRouter key. Preparing a Mac to move does not copy a backup key to iCloud, and the move backup can remain in your backup folder after the move.

## On your phone

| Data | iPhone | Android |
| --- | --- | --- |
| Connection keys | Keychain, this device only | Encrypted with Android Keystore |
| Saved website passwords | Keychain; opens with Face ID, Touch ID, or your passcode | Encrypted; opens with biometrics or your screen lock |
| Payment cards you add | Keychain; opens with Face ID, Touch ID, or your passcode | Encrypted; opens with biometrics or your screen lock |
| Mac password, if saved | Keychain; opens with Face ID or Touch ID only | Encrypted; opens with strong biometrics only |
| Site and account names of saved logins, and card brand, last four digits, and expiry | Keychain | Readable in the app's storage |
| Chat list | Encrypted | Readable in the app's storage, without message previews |
| Recordings, places, and health data waiting to upload | Encrypted until your first unlock after a restart | Readable in the app's storage |

Android's cloud backup excludes Life's data. On iPhone, an unfinished dictation is removed after 7 days the next time Life checks, and is excluded from iCloud backups.

## Next steps

- [Agent limits and approvals](agent-limits-and-approvals.md): see what agents and plugins can access while your computer is unlocked
- [Deletion and retention](deletion-and-retention.md): understand what memory deletion hides and what remains in archives and backups
- [Back up and restore](../maintenance/back-up-and-restore.md): set up encrypted backups and manage your recovery key
