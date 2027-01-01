---
title: Storage and encryption
description: Where Life stores data on your computer, phone and backups, and which items are encrypted.
code:
  - apps/server/src/core/paths.ts
  - apps/server/src/core/secret.ts
  - apps/server/src/core/restic.ts
  - apps/server/src/host/backups/*.ts
  - apps/server/src/host/platform/storage-encryption-windows.ts
  - apps/server/src/host/health/storage-encryption-gate.ts
  - apps/server/src/host/http/code-save-routes.ts
  - apps/server/src/memory/store/commit-memory.ts
  - apps/ios/Kit/Sources/MacLink/Keychain.swift
  - apps/ios/Kit/Sources/MacLink/SavedLogins.swift
---

Life stores your memory, recordings and keys on your computer. On Windows editions and NTFS volumes that support Encrypting File System (EFS), Life encrypts its folder at rest once backups are verified and your recovery key is saved; on a Mac, and on Windows without EFS or verified backups, those files are not encrypted by Life. Backups are encrypted, and phones encrypt keys and passwords.

## On your computer

The files are in `~/Library/Application Support/Life` on a Mac, and `%LOCALAPPDATA%\Life` on Windows.

| Data | Encrypted by Life |
| --- | --- |
| Memory, people and matters | On Windows with EFS and verified backups: yes (except `logs` and `tray`). On Mac and Windows Home: no |
| Copies of messages, voice recordings, transcripts and voiceprints | On Windows with EFS and verified backups: yes. On Mac and Windows Home: no |
| Words on screen, if you turn that on | On Windows with EFS and verified backups: yes. On Mac and Windows Home: no |
| Imported ChatGPT and Claude conversations | On Windows with EFS and verified backups: yes. On Mac and Windows Home: no |
| Keys, sign-ins and passwords for services | On Windows with EFS and verified backups: yes. On Mac: no, readable only by your user |
| Saved copies in **Codes and passwords** | Yes, with your separate Vault recovery key; the computer holds only ciphertext, record IDs, sizes and deleted IDs |
| Backups | Yes |

On Windows, EFS encryption runs at startup before helpers open stores once backups are on, verified on this computer (including voice backups when recordings exist), and your recovery key is saved. File and folder names remain readable, programs running as your Windows user can still read decrypted files, and resetting your Windows password as an administrator or reinstalling Windows loses the EFS key (restore from backup with your recovery key). EFS is not available on Windows Home or non-NTFS volumes.

The memory's version history is a local Git repository. Life refuses to save new versions if someone adds a remote.

## Backups

If you turn on backup, Life builds a temporary plaintext staging copy, encrypts it into the cloud folder you chose, and removes the staged files after each snapshot attempt. A computer move unpacks inside Life's folder, never in the system temporary folder. Only your recovery key opens the backup. Life keeps the key on your computer to make the backups. Keep another copy somewhere else. On iPhone, it can also sync through iCloud Keychain; Android keeps saved recovery keys in local Keystore and can reveal them offline after device authentication.

Regular backups leave out keys and sign-ins, and include any encrypted copies you saved in **Codes and passwords**. Moving to a new computer is different: that backup includes connection keys and your OpenRouter key, encrypted. Preparing a Mac to move does not copy a backup key to iCloud. It can stay in your backup folder after the move.

## On your phone

| Data | iPhone | Android |
| --- | --- | --- |
| Connection keys | Keychain, this device only | Encrypted with Android Keystore |
| Saved website passwords | Keychain. Opens with Face ID, Touch ID or your passcode | Encrypted. Opens with biometrics or your screen lock |
| Payment cards you add | Keychain. Opens with Face ID, Touch ID or your passcode | Encrypted. Opens with biometrics or your screen lock |
| Mac password, if you save it | Keychain. Opens with Face ID or Touch ID only | Encrypted. Opens with strong biometrics only |
| Site and account names of saved logins, and the brand, last four digits and expiry of cards | Keychain | Readable in the app's storage |
| Chat list | Encrypted | Readable in the app's storage, without message previews |
| Recordings, places and health data waiting to upload | Encrypted until you first unlock after a restart | Readable in the app's storage |

Android's cloud backup does not include Life's data. An unfinished dictation on iPhone is removed after 7 days, the next time Life checks. It is not in iCloud backups.

Next: [Agent limits and approvals](agent-limits-and-approvals.md).
