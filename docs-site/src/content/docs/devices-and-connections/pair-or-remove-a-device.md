---
title: Pair or remove a device
description: Pair an iPhone, Android phone or Mac app, and revoke lost or old devices.
code:
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/connector/oauth-store.ts
  - apps/server/src/host/connector/link-admission.ts
  - apps/server/src/host/http/tools/pairing-tools.ts
  - apps/server/src/host/http/new-phone-routes.ts
  - apps/ios/Life/Settings/Areas/Messaging/ConnectedAppsPage.swift
  - apps/ios/Life/Settings/PairingCard.swift
  - apps/ios/Life/Settings/Areas/ThisPhone/NewPhoneSheet.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/NewPhone.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/maclink/Pairing.kt
---

Pair an iPhone or Android phone by scanning a 5-minute QR code on your computer. Open Life on the same Mac to pair the Mac app. Remove any device in **Settings**, **Security**, **Connected apps**.

## Pair a phone

1. On your computer, open Life's menu and choose **Pair an app**. Setup also shows this QR code.
2. Open Life on your phone and scan the code within 5 minutes.
3. Wait for pairing to finish over the encrypted private link.

Each QR code works once for 5 minutes. Keep the screen private while it is shown.

Away from your computer? Show the code on a phone that is already paired, as in [Change phones](#change-phones). You can also ask Life on a phone that is already paired to show you the QR code. It opens the code on your computer and shows you a picture of it.

## Pair a Mac

Opening the Mac app on the same Mac running Life pairs it locally without a QR code. For a second Mac that sends photos and screen words, and for the app there, see [Add a second Mac](add-a-second-mac.md).

## Change phones

1. Install Life on the new phone. On the old one, open **Settings**, **Phone**, **Move to a new phone** and tap **Show the code**. Confirm it's you, then scan the code with the new phone. A phone restored from a backup needs this too. Without the old phone, use the QR code from your computer, as above.
2. Allow Bluetooth, notifications and the other permissions again when Life asks, or in the phone's own settings.
3. If you use a pendant, [move it to the new phone](../voice-and-recordings/set-up-a-pendant.md#move-it-to-a-new-phone).
4. If you synced logins or cards, open **Your Vault**, then **Sync**, and use your Vault recovery key to copy them from your computer. Add any items kept only on the old phone again. If you use Unlock, type your computer's password once when setup asks. If you choose **Not now**, Life asks again when you tap **Unlock**.
5. On the new phone, remove the old one as below. Until then it keeps full access and its notifications.

## Remove a device or lost phone

1. On another paired phone or your Mac app, open **Settings**, **Security**, **Connected apps**.
2. Tap the device, then tap **Revoke** and confirm.
3. If you lost a phone, lock or erase it with Find My or Find My Device, and change your Mac password if you saved it for Unlock.

Removing a phone ends its access to Life, including screen control and recordings. Life deletes its notification tokens and stops sending it notifications. If the voice server is not running, Life deletes them before it sends its next notification. Reconnecting requires a new QR code.

## What can go wrong

- Code expired or too many tries: close the dialog and choose **Pair an app** again.
- iPhone camera refused: tap **Open iPhone Settings**, allow **Camera**, then scan again, or paste the link from your computer.
- Phone stays offline: check that your computer is awake and **Other apps can connect** (**App connections** on Android) is on in **Settings**, **Computer**, **Connection and setup**, **Connection**.

## Privacy and security

- Reads: The pairing code and device identity during setup.
- Stored: Your computer keeps the list of paired devices and what it needs to recognize them, not their sign-in tokens. Connection keys stay in Keychain on iPhone or Android Keystore on Android.
- Leaves your computer: Traffic with your phone is end-to-end encrypted on your local network or through the phone relay.
- Who approves: You, by scanning the QR code on your computer, or the picture of it you asked Life for, or by opening the local Mac app.
- Turn it off: Tap **Revoke** in **Settings**, **Security**, **Connected apps**, or turn off **Other apps can connect** (**App connections** on Android) in **Settings**, **Computer**, **Connection and setup**, **Connection**.
- Limits: Anyone holding your unlocked paired phone can read chats, approve drafts and control your screen until you revoke it.

How it works: [Encrypted phone connection](../how-its-built/devices/private-connection.md).

Next: [Add a second Mac](add-a-second-mac.md).
