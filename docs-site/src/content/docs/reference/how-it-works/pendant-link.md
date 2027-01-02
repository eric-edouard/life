---
title: "Pendant connection"
description: "Connects the iPhone to a Limitless or Omi pendant over Bluetooth, drains stored audio safely, and recovers stalled links."
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/LimitlessLink.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/OmiLiveSession.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/SyncService.kt
  - apps/ios/Kit/Sources/BackgroundWork/BackgroundBudget.swift
  - apps/ios/Kit/Sources/Capture/ConnectionMachine.swift
  - apps/ios/Kit/Sources/Capture/CoreBluetoothTransport.swift
  - apps/ios/Kit/Sources/Capture/DeviceCodec.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator+OmiLive.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator.swift
  - apps/ios/Kit/Sources/Capture/FreezeWatch.swift
  - apps/ios/Kit/Sources/Capture/OmiFirmwareUpdater.swift
  - apps/ios/Kit/Sources/Capture/RecordingControl.swift
  - apps/ios/Kit/Sources/Capture/SoundActivity.swift
  - apps/ios/Kit/Sources/CaptureTypes/CaptureConfiguration.swift
  - apps/ios/Kit/Sources/Incidents/CaptureCondition.swift
  - apps/ios/Kit/Sources/Incidents/IncidentReducer.swift
  - apps/ios/Kit/Sources/Incidents/PendantChanges.swift
  - apps/ios/Kit/Sources/Incidents/PendantPairing.swift
  - apps/ios/Kit/Sources/PendantProtocol/DeviceTraits.swift
  - apps/ios/Kit/Sources/PendantProtocol/Message.swift
  - apps/ios/Kit/Sources/PendantProtocol/Omi.swift
  - apps/ios/Kit/Sources/PendantProtocol/OmiFirmwareUpdate.swift
  - apps/ios/Kit/Sources/SourceStore/PageSink.swift
  - apps/ios/Kit/Sources/SourceStore/SourceStore.swift
  - apps/ios/Kit/Sources/SourceStore/StorageIncident.swift
  - apps/ios/Life/Pendant/CaptureCondition+Copy.swift
  - apps/ios/Life/Pendant/CaptureStore.swift
  - apps/ios/Life/Pendant/IncidentNotifier.swift
  - apps/ios/Life/Pendant/Phone/OmiFirmwareUpdater.swift
---

The iPhone app connects to a Limitless Pendant or Omi over Bluetooth to drain and stream recorded audio continuously in the background while the pendant records independently.

Three constraints shape the protocol: iOS suspends background apps, so Life delegates reconnection waiting to CoreBluetooth; Bluetooth links can stall silently, so Life monitors inactivity; and draining ends by erasing pages on the pendant, so Life tracks device identity and page series before confirming any erasure.

> **Note:** Recording does not depend on an active Bluetooth connection—disconnections delay transfer rather than losing audio, except when pendant storage fills up or on Omi firmware `3.0.21` to `3.0.23`, which erases audio immediately upon Bluetooth delivery. This page describes the iPhone app; the Android app uses separate connection code for the same two pendants.

## Steps

1. **Initial pendant scan** (Phone): Scans nearby pendants for up to 30 seconds only when the owner initiates pairing, prompting if multiple pendants respond.

   Launching the app never starts a scan, preventing a fresh install from grabbing a pendant used by another app. Once the first pendant answers, the iPhone listens for 1.5 more seconds: if only one responded, it connects; if several responded, it lists them strongest signal first and waits for the owner to pick. Because draining erases pages on the pendant, auto-connecting to a neighbor's Omi would copy and erase their audio.

2. **Background reconnect request** (Phone): Registers a non-expiring CoreBluetooth connection request for the saved pendant ID so iOS reconnects automatically.

   For a known pendant, Life never rescans. The app initializes its Bluetooth stack at the start of every launch so iOS can wake the app in the background when the pendant returns and hand back the connection. Every unexpected disconnect immediately re-registers the same request.

3. **Handshake and firmware check** (Phone): Requires a Limitless response within 4 seconds or a supported Omi firmware version within 10 seconds before draining.

   For an Omi, Life sends no drain or clock command until it reads the firmware version; versions before `3.0.20` lack the commands Life uses, so an older version or a 10-second timeout closes the link. After the version check, Omi gets 10 seconds for its first response because `3.0.21` can take 5 seconds to open storage. Limitless has no version check.

   Each accepted connection receives a generation number so work started on an older connection can never confirm an erasure on a newer one.

4. **Clock sync and page series** (Phone): Sets the pendant clock and tracks page number series so reused numbers never erase newer audio.

   After a memory reset, a pendant reuses page numbers from the beginning. To ensure an old “page 12 saved” confirmation can never erase a new page 12, Life starts a new page series whenever the serial number, reset mark, or Omi storage ID changes, when Omi page numbers drop below already-stored ones, or when a known page number returns with a different recording timestamp.

   Life sets the clock on every connection and before every drain, since a reset pendant may not record until its clock is set.

5. **Stored audio drain** (Phone): Copies stored audio pages oldest first and confirms erasure only for unbroken, locally saved runs.

   The iPhone confirms erasure roughly every 25 pages and stops before any missing page. If 64 pages are queued for disk write, downloading pauses until the queue drops to 16. Five seconds without a new page ends the drain. While open in the foreground, the app also polls every 5 minutes in case a pendant notification was missed. See [Recording transcription](transcription.md).

6. **Live page streaming** (Phone): Keeps the connection open after draining to receive new audio pages as the pendant records.

   A Limitless Pendant sends each finished page every ~1.5 seconds while capturing sound, waking the iPhone app without timers. An Omi chooses its mode by firmware: newer firmware continues writing to flash while streaming a fast live copy, whereas `3.0.20` to `3.0.22` does not guarantee flash writes during streaming, so the iPhone persists the live audio first. If live streaming fails on an Omi, the iPhone disconnects (older firmware writes to flash only while disconnected) and reconnects later to drain. See [Hey Life](hey-life.md).

7. **Disconnected recording** (Pendant): Continues recording to pendant memory while disconnected until the phone returns or storage fills.

   In-flight pages that arrived before a disconnect are still written to disk, and unconfirmed pages stay on the pendant to be resent and deduplicated on reconnect. By default, Life warns when less than 10% storage remains; when full, a Limitless Pendant stops recording.

8. **Connection alerts** (Owner): Notifies the owner once after 10 minutes disconnected or 1 day without contact, suppressing brief drops.

   Because iOS may suspend the app before a threshold passes, Life schedules alerts with iOS in advance and withdraws them if the pendant reconnects in time. After a longer outage, a reconnect alert reports that the pendant is back and how much audio remains to drain. The 10-minute alert is skipped while the pendant is paused.

   Each condition notifies once, persists across app restarts, and clears only on proof that it resolved. Battery (20% default) and storage warnings require 10 percentage points of recovery before firing again.

## Other paths

- **Unresponsive pendant hold** (Phone): Drops a silent connection without auto-retrying so two phones do not fight over one pendant.

  A pendant paired to another phone can accept a connection and ignore every command. Life reports that the pendant did not answer in time, cancels the 1-day alert, and waits until the owner taps **Try again**, toggles Bluetooth, or relaunches the app.

- **Omi firmware update** (Phone): Flashes bundled Omi firmware `3.0.26` offline on owner request when battery is at least 30% (read within 10 minutes) or charging.

  Offered for Omi CV 1 on versions `3.0.6`–`3.0.19` and `3.0.22`–`3.0.25`. The update cannot be rolled back, and upgrading from `3.0.19` or older makes audio still on the Omi unreadable.

  > **Warning:** Versions `3.0.20` and `3.0.21` are never offered updates because some units ship a bootloader that erases the new firmware instead of installing it, and the phone cannot identify affected units.

  Life closes its own connection during the upload (up to 5 minutes for upload and 3 minutes for restart) and marks the update installed only after reading the new version on a fresh connection.

- **Unreadable page quarantine** (Phone): Preserves raw bytes of unreadable or conflicting pages locally so one bad page never stalls draining.

  If the pendant flags a page as damaged, Life logs a gap; if a received page fails to parse, its raw bytes are quarantined and draining continues. If a page arrives twice with different bytes, Life keeps the first copy active and saves the second as evidence—pausing erasure confirmation if the first copy is damaged until a matching copy arrives. Encrypted audio (enabled by another app) triggers an owner notice and clears for new recordings after a pendant restart.

- **Recording state detection** (Phone): Separates owner pauses, quiet rooms, and unexpected stops using secondary state signals.

  Because a Limitless Pendant reports “not recording” both when paused and during silence, Life requires a second signal—an app request, a long button press, or the mode recorded in the newest pages—before treating it as paused; otherwise it stays “recording” or unknown, and an unexpected stop raises an alert. An app pause request fails after 10 seconds without pendant confirmation. Omi reports no pause state and cannot be paused from the app.

- **Stalled link reset** (Phone): Closes a connection that delivers nothing for 6 minutes and requests a fresh link from iOS.

  A connected Limitless Pendant sends traffic at least every ~2 minutes even when paused; on an Omi, live audio counts as activity only when no storage command is unanswered. Closing the link releases stuck commands and resumes from the oldest unconfirmed page, preventing multi-hour silent stalls.

- **Watchdog crash recovery** (Phone): Exits the app if recording code freezes for 2 minutes of active runtime so iOS relaunches it and restores Bluetooth.

  Because the stall timer runs inside the same code, the recording pipeline writes a heartbeat every 30 seconds while a separate lightweight timer checks it every 15 seconds. Four missed heartbeats terminate the app (time suspended by iOS is excluded, so an idle phone in a pocket never triggers it). iOS relaunches the app and restores the Bluetooth connection; unconfirmed pages remain on the pendant (except on Omi firmware `3.0.21`–`3.0.23`), and the crash report shows where execution froze.

## Next steps

- [Set up a pendant](../../voice-and-recordings/set-up-a-pendant.md#privacy-and-security): privacy and security details for pendant capture
- [How it works](../how-it-works.md): overview of every subsystem in Life
