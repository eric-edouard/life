---
title: Unlock your Mac
description: Save your Mac password behind phone biometrics and unlock your Mac remotely.
code:
  - apps/mac/Sources/LifeUnlock/*.swift
  - apps/mac/Sources/UnlockRules/*.swift
  - apps/mac/Sources/LifeAppCore/SetupUnlock.swift
  - apps/server/src/host/platform/unlock-mac.ts
  - apps/server/src/host/remote-control/unlock-session.ts
  - apps/ios/Life/Settings/Areas/Unlock*.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/unlock/*.kt
---

Your paired iPhone or Android phone keeps your Mac password behind biometrics and sends it to a helper on your Mac to type into the lock screen. Unlocking works on Mac, not Windows.

## Set it up

1. On your phone, open **Settings**, **Security**, **Unlock from iPhone** (**Unlock from phone** on Android).
2. Enter your Mac login password and confirm with Face ID, Touch ID or Android biometrics.
3. On your Mac, set up Life's background helper and allow it in **Login Items** when asked, then grant **Accessibility** to Life. The helper runs with administrator rights. It only shows the password field and presses Return, and never receives your password.

Life does not test the password when you save it. The first unlock shows whether it works.

## Unlock your Mac

1. Open **Settings**, **Computer** while your Mac is awake and locked.
2. Tap **Unlock** and pass biometrics.
3. Your phone encrypts the password with a one-time key from your Mac. Life then types it into the lock screen.

You can also tap **Unlock** from the screen viewer when your Mac is locked, or on a card that asks for it. A phone that doesn't have the password yet asks for it there, then unlocks.

## What can go wrong

- Wrong password: your Mac stays locked. Open **Unlock from iPhone** (**Unlock from phone** on Android) and tap **Change the password** (**Change password** on Android).
- Biometrics changed: your phone clears the saved password. Enter it again.
- No biometrics on the phone: Unlock stays off until biometrics are enabled.
- Another user at the lock screen or missing password field: the helper refuses to type and reports why.
- Helper stopped by macOS while Unlock is on: if macOS reports the helper enabled but it has not run for 30 seconds, Life registers it again once until it runs.

## Privacy and security

- Reads: Your Mac lock screen state and the password saved on your phone.
- Stored: The password stays on your phone, behind Face ID or Touch ID in iPhone Keychain, or behind strong biometrics in Android Keystore. Life does not store it on your Mac. Each attempt and outcome are logged on your Mac.
- Leaves your computer: The password goes from your phone to your Mac, encrypted.
- Who approves: Code allows your paired phone over the private link, after biometrics. The Mac app and connected assistants cannot unlock your Mac.
- Turn it off: Open **Unlock from iPhone** (**Unlock from phone** on Android) and tap **Turn off** to delete the saved password and turn the switch off.
- Limits: Malware running as your Mac user could intercept the password during an unlock.

Next: [Run as administrator](run-as-administrator.md).
