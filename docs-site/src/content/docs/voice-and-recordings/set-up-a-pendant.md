---
title: Set up a pendant
description: Pairing a Limitless Pendant or Omi over Bluetooth and checking recording and sync status.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/LightGuide.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/PairPendantRoute.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/HeyLifePage.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/PendantPages.kt
  - apps/ios/Kit/Sources/PendantProtocol/DeviceTraits.swift
  - apps/ios/Life/Pendant/LatestTurnsView.swift
  - apps/ios/Life/Pendant/LightGuide.swift
  - apps/ios/Life/Pendant/PendantScreen.swift
---

Life connects over Bluetooth to a Limitless Pendant or an Omi from your iPhone or Android phone. Audio buffers on your phone and uploads to your computer when reachable.

## Connect a pendant

1. Allow Bluetooth (iPhone) or Nearby devices (Android) when Life asks.
2. Open **Settings**, **Pendant** and follow pairing.
3. For an Omi on older firmware, Life offers a firmware update before the first sync.

To switch hardware later, on iPhone open **Settings**, **Pendant**, **Voice and alerts** and choose **Replace this pendant**. On Android, open the pendant screen and choose **Replace pendant**.

## Check that it records

| Pendant | What Life shows | Notes |
| --- | --- | --- |
| Limitless Pendant | Recording, paused or last known state, battery and backlog in **Settings**, **Pendant** | Also in the iPhone **Pendant Recording** widget and Control Center |
| Omi | Connection, battery and backlog in **Settings**, **Pendant** | Omi firmware does not report whether it is actively recording |

On iPhone, **Upload reminder** alerts you when audio waits too long on your phone (default 15 minutes), and **Light brightness** adjusts the pendant LED. Android lists both settings, but does not use them yet.

**Light guide**, available during pairing and from the pendant screen, shows what each pendant light means. The words last heard appear under **Just heard**, on the pendant screen on iPhone and on the **Hey Life** page on Android.

If syncing stalls, open the pendant's status screen and tap **Sync now**. Check that Bluetooth is on and your computer is awake.

## Privacy and security

- Reads: Ambient audio from the pendant, Bluetooth status and battery level.
- Stored: Buffered audio stays on your phone (encrypted until first unlock on iPhone; readable in app storage on Android) until uploaded, then stays on your computer unencrypted by Life.
- Leaves your computer: Uploads go over the encrypted link to your computer. Removing a phone in **Settings**, **Security**, **Connected apps** ends its access, recordings included.
- Who approves: You grant Bluetooth permission and pair the pendant on your phone.
- Turn it off: Pause recording. On iPhone, turn on **Use without a pendant** in **Settings**, **Pendant**. On Android, choose **Forget pendant** on the pendant screen.
- Limits: Limitless Pendant does not encrypt its Bluetooth connection, so someone nearby could read or erase a pendant that is not paired with a phone. Some Omi firmware erases audio as it sends it, so closing Life before your phone saves it can lose audio.

Next: [Record and replay](record-and-replay.md).
