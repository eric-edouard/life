---
title: Run as administrator
description: Approve a single administrator command on your Mac from your paired phone.
code:
  - apps/server/src/host/acts/admin-*.ts
  - apps/server/src/host/acts/run-admin-command.ts
  - apps/ios/Kit/Sources/LifeTransport/AdminRun.swift
  - apps/ios/Life/Connector/LifeStore+Admin.swift
  - apps/ios/Life/Items/AdminForm.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/signin/Admin*.kt
---

When an agent needs administrator rights on your Mac, it sends an approval card showing the command. You approve it once from your paired iPhone or Android phone using your Mac password.

> **Note:** Running commands as administrator is Mac-only.

## Approve a command

1. Open the card on your phone and read the command.
2. Tap **Run once**.
3. If your Mac password is saved for Unlock, confirm with biometrics. Otherwise enter your Mac password, tap **Run once**, and confirm with your phone's biometrics or screen lock.
4. Your Mac verifies the password first without running the command. If macOS accepts it, Life runs that command once and puts the result on the card.

If macOS accepts a typed password and your phone can protect it with biometrics, your phone saves it for the next unlock or administrator command. Otherwise it is used once.

## Checks before the command runs

Code checks all four conditions and refuses with nothing run if any fail:

- **Unchanged card**: The card has not changed since your phone loaded it, and its deadline has not passed.
- **Open full-access task**: The agent task is still open and has full access.
- **Unchanged target files**: The files named in the command have not changed since the card was created. Life cannot check every file the program opens.
- **No concurrent admin command**: No other administrator command is running on your Mac.

If macOS rejects the password, the card stays open so you can try again.

## Privacy and security

- Reads: Your Mac password on approval, and the last 4 KB of command output (with your password scrubbed).
- Stored: Your password is not logged or saved on your Mac. On your phone, it stays in biometric Keychain or Keystore if saved. The card, your approval and trimmed output are stored on your Mac.
- Leaves your computer: Your password is sent from your phone over the end-to-end encrypted private link. The command and trimmed output go to the AI provider running the agent.
- Who approves: Code allows your paired phone over the private link. The Mac app, connected assistants and agents cannot approve it.
- Turn it off: Decline the card to refuse. To remove a saved password from your phone, turn off **Unlock from iPhone** (**Unlock from phone** on Android) in **Settings → Security**.
- Limits: A running command has no timeout. Malware running as your Mac user could intercept the password during approval, and the command runs with full administrator rights.

## Next steps

- [Pair or remove a device](../devices-and-connections/pair-or-remove-a-device.md): manage which phones can approve commands and access your computer
- [Unlock your Mac](unlock-your-mac.md): save your Mac password behind phone biometrics for remote unlock
- [Screen and clipboard](screen-and-clipboard.md): view your computer screen and send input from your phone
