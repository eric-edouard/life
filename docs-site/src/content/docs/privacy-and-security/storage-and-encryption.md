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

Life stores your memory, recordings and keys on your computer. A new install encrypts that folder before setup opens, on macOS 26 or later and on Windows editions and NTFS volumes that support Encrypting File System (EFS). An existing install encrypts it once a backup is verified and your recovery key is saved: automatically on Windows, and after your approval on a Mac with macOS 26 or later. Otherwise Life does not encrypt those files. Backups are encrypted, and phones encrypt keys and passwords.

## On your computer

The files are in `~/Library/Application Support/Life` on a Mac, and `%LOCALAPPDATA%\Life` on Windows.

| Data | Encrypted by Life |
| --- | --- |
| Memory, people and matters | When folder encryption is on (on Windows, except `logs` and `tray`) |
| Copies of messages, voice recordings, transcripts and voiceprints | When folder encryption is on |
| Words on screen, if you turn that on | When folder encryption is on |
| Imported ChatGPT and Claude conversations | When folder encryption is on |
| Keys, sign-ins and passwords for services | When folder encryption is on. Otherwise no (on a Mac, readable only by your user) |
| Saved copies in **Codes and passwords** | Yes, with your separate Codes recovery key; the computer holds only ciphertext, record IDs, sizes and deleted IDs |
| Backups | Yes |

### A new install on a Mac

Opened from Applications on macOS 26 or later, Life encrypts its empty folder at the first launch. It asks for nothing and needs no backup first. If macOS refuses, setup goes on without encryption. Setup and **Settings → Computer → Encryption** say why when your Mac can't encrypt.

After a restart, macOS may show a window asking for a password to open Life's volume. You can close it: Life opens the volume by itself. To stop the window, open **Encryption** on your paired phone, tap **Stop asking** and approve with your computer's password.

### Turn on encryption on a Mac that already has Life

Life asks once, and the switch stays in **Settings → Computer → Encryption**. It needs macOS 26 or later, a backup verified on this Mac in the last 48 hours (voice backups too when recordings exist), a saved recovery key, and free space for a second copy of Life's folder plus 10 GiB.

1. Tap **Encrypt Life’s files** on your paired phone and approve with your computer's password.
2. Life stops, copies its folder to an encrypted volume and compares every file. If anything differs or another program is using the folder, Life returns to the original and says so.
3. Life comes back by itself. Later restarts ask for nothing new: the volume's key is in the Mac's login Keychain.
4. The readable original stays until you tap **Delete original**. The button appears after a later restart and new verified backups.

Programs running as your user can read the files while the volume is open. With FileVault off and automatic sign-in on, someone who has the whole disk may recover the key. Deleting the original does not erase old disk blocks or system snapshots.

### Encryption on Windows

A new install encrypts its empty folder before setup opens, with no backup needed first. If Windows refuses, setup goes on without encryption. On an existing install, encryption runs at startup once backups are on, verified on this computer (including voice backups when recordings exist), and your recovery key is saved.

Windows may show its own notice to back up your file encryption key. Life already keeps a copy, locked with your recovery key, in `%LOCALAPPDATA%\Life Storage`.

File and folder names remain readable, programs running as your Windows user can still read decrypted files, and resetting your Windows password as an administrator loses the EFS key. To open the files again, double-click the newest `.pfx` file in `Life Storage` and enter your recovery key as its password, or restore a backup. Without the recovery key or a backup, nothing can open them. EFS is not available on Windows Home or non-NTFS volumes.

The memory's version history is a local Git repository. Life refuses to save new versions if someone adds a remote.

## Backups

If you turn on backup, Life builds a temporary plaintext staging copy, encrypts it into the cloud folder you chose, and removes the staged files after each snapshot attempt. A computer move unpacks inside Life's folder, never in the system temporary folder. Only your recovery key opens the backup. Life keeps the key on your computer to make the backups. Keep another copy somewhere else. On iPhone, it can also sync through iCloud Keychain; Android keeps saved recovery keys in local Keystore and can reveal them offline after device authentication.

Regular backups leave out keys and sign-ins, and include any encrypted copies you saved in **Codes and passwords**. Moving to a new computer is different: that backup includes connection keys and your OpenRouter key, encrypted. Preparing a Mac to move does not copy a backup key to iCloud. It can stay in your backup folder after the move.

## On your phone

| Data | iPhone | Android |
| --- | --- | --- |
| Connection keys | Keychain, this device only | Encrypted with Android Keystore |
| Saved website passwords | Keychain. Opens with Face ID, Touch ID or your passcode | Encrypted. Opens with biometrics or your screen lock |
| Vault sync recovery key | Local Keychain if remembered; optional iCloud Keychain sync (off by default, opens after Face ID, Touch ID or your passcode) | Local Keystore if remembered |
| Payment cards you add | Keychain. Opens with Face ID, Touch ID or your passcode | Encrypted. Opens with biometrics or your screen lock |
| Mac password, if you save it | Keychain. Opens with Face ID or Touch ID only | Encrypted. Opens with strong biometrics only |
| Site and account names of saved logins, and the brand, last four digits and expiry of cards | Keychain | Readable in the app's storage |
| Chat list | Encrypted | Readable in the app's storage, without message previews |
| Recordings, places and health data waiting to upload | Encrypted until you first unlock after a restart | Readable in the app's storage |

Android's cloud backup does not include Life's data. An unfinished dictation on iPhone is removed after 7 days, the next time Life checks. It is not in iCloud backups.

Next: [Agent limits and approvals](agent-limits-and-approvals.md).
