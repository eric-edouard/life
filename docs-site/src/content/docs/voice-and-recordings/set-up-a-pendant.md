---
title: Set up a pendant
description: Pairing a Limitless Pendant or Omi over Bluetooth and checking recording and sync status.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/FreePendant.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/LightGuide.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/PairPendantRoute.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/HeyLifePage.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/PendantPages.kt
  - apps/ios/Kit/Sources/Incidents/PendantFreeing.swift
  - apps/ios/Kit/Sources/PendantProtocol/DeviceTraits.swift
  - apps/ios/Life/Pendant/FreePendant.swift
  - apps/ios/Life/Pendant/LatestTurnsView.swift
  - apps/ios/Life/Pendant/LightGuide.swift
  - apps/ios/Life/Pendant/PairPendant.swift
  - apps/ios/Life/Pendant/PendantScreen.swift
  - apps/ios/Life/Pendant/ReplaceSheet.swift
  - apps/ios/Life/Settings/Areas/Pendant/PendantSettingsRows.swift
---

Life connects over Bluetooth to a Limitless Pendant or an Omi from your iPhone or Android phone. Audio buffers on your phone and uploads to your computer when reachable.

## Pair a pendant

1. Allow Bluetooth (iPhone) or Nearby devices (Android) when Life asks.
2. Open **Settings**, **Pendant**, tap **Pair a pendant** and follow the steps.
3. For an Omi on older firmware, Life offers a firmware update before the first sync.

To switch hardware later, open **Settings**, **Pendant**, tap **Change phone or pendant** and choose **My pendant**.

## Move it to a new phone

A Limitless Pendant stays paired with one phone and ignores commands from any other. Turning off Bluetooth on the old phone does not free it. Resetting it does. On the new phone, open **Settings**, **Pendant** and tap **Move it here**. Life shows each step:

1. Save its recordings. On the old phone, open **Settings**, **Pendant**, keep the pendant close and wait until nothing is waiting. Then turn off Bluetooth there. Tap **I no longer have that phone** if it is gone.
2. For a Limitless Pendant, free it with its button. This erases recordings that are still on it, and Life can’t tell how much that is. Unplug it from its charger. If it already shows steady red, hold the button for 10 seconds or more until the light goes off. Press once, then immediately press and hold. Keep holding through red and purple, and let go only once the purple light goes out. It then turns solid blue. If it stays red, the two presses were too far apart: hold the button for 10 seconds or more until the red goes off, then try again. An Omi needs no reset.
3. Pair it on the new phone.

On a Limitless Pendant, don’t tap **Forget This Device** (iPhone) or **Forget** (Android) for it in the phone’s Bluetooth settings. That doesn’t free the pendant, it only cuts the phone off, so the button reset is the one way left and it erases unsent recordings.

If pairing fails or finds nothing and the pendant shows steady red off its charger, hold its button for 10 seconds or more until the light goes off. Life says this on the same screen.

If pairing fails because another phone holds the pendant, tap **It’s paired with another phone** to open the same steps. If an iPhone restored from a backup already shows a pendant there, tap **Change phone or pendant**, then **My pendant** first.

To move the rest of Life, see [Change phones](../devices-and-connections/pair-or-remove-a-device.md#change-phones).

## Check that it records

| Pendant | What Life shows | Notes |
| --- | --- | --- |
| Limitless Pendant | Recording, paused or last known state, battery and backlog in **Settings**, **Pendant** | Also in the iPhone **Pendant Recording** widget and Control Center |
| Omi | Connection, battery and backlog in **Settings**, **Pendant** | Omi firmware does not report whether it is actively recording |

**Upload reminder** alerts you when audio waits too long on your phone (default 15 minutes), and **Light** adjusts the pendant LED on both iPhone and Android.

**What its light means**, during pairing and on the **Pendant** page, explains each light. The words last heard appear under **Just heard** at the end of that page.

If syncing stalls, open **Settings**, **Pendant** and tap **Sync now**. Check that Bluetooth is on and your computer is awake.

## Privacy and security

- Reads: Ambient audio from the pendant, Bluetooth status and battery level.
- Stored: Buffered audio stays on your phone (encrypted until first unlock on iPhone; readable in app storage on Android) until uploaded, then stays on your computer. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Uploads go over the encrypted link to your computer. Removing a phone in **Settings**, **Security**, **Connected apps** ends its access, recordings included.
- Who approves: You grant Bluetooth permission and pair the pendant on your phone.
- Turn it off: Pause recording. On Android, **Forget this pendant** under **Change phone or pendant** on the **Pendant** page also disconnects it. If you have no pendant, tap **I don’t use one** during pairing on iPhone.
- Limits: Limitless Pendant does not encrypt its Bluetooth connection, so someone nearby could read or erase a pendant that is not paired with a phone. Some Omi firmware erases audio as it sends it, so closing Life before your phone saves it can lose audio.

Next: [Record and replay](record-and-replay.md).
