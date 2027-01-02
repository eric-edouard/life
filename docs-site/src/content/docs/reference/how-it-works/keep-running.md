---
title: "Process supervision and recovery"
description: "Supervises Life's background processes, restarts crashed services with backoff, manages sleep and resumes from saved positions."
code:
  - apps/mac/Sources/LifeApp/LifeApp.swift
  - apps/mac/Sources/LifeApp/MenuBar.swift
  - apps/mac/Sources/LifeApp/Quitting.swift
  - apps/mac/Sources/LifeAppCore/Supervisor.swift
  - apps/mac/Sources/LifeAppCore/SupervisorHeartbeat.swift
  - apps/server/src/core/life-processes.ts
  - apps/server/src/core/lock.ts
  - apps/server/src/core/process-start.ts
  - apps/server/src/host/bridges/bridges.ts
  - apps/server/src/host/health/crash-card.ts
  - apps/server/src/host/health/job-status.ts
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/outputs/report.ts
  - apps/server/src/host/platform/host-platform-mac.ts
  - apps/server/src/host/platform/host-platform-windows.ts
  - apps/server/src/host/platform/job-object.ts
  - apps/server/src/host/platform/launchd-mac.ts
  - apps/server/src/host/platform/never-sleep.ts
  - apps/server/src/host/platform/power-mac.ts
  - apps/server/src/host/platform/power-windows.ts
  - apps/server/src/host/processes/running-code.ts
  - apps/server/src/host/processes/supervised.ts
  - apps/server/src/host/processes/voice.ts
  - apps/server/src/host/status/app-answer.ts
  - apps/server/src/host/status/job-cards.ts
  - apps/server/src/host/status/snapshot.ts
  - apps/server/src/host/watcher/spoken-ask/hearing-queue.ts
  - apps/server/src/host/watcher/watch-jobs.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/host/windows/launch-at-login.ts
  - apps/server/src/host/windows/supervise.ts
  - apps/server/src/host/windows/supervisor-loop.ts
  - apps/server/src/host/windows/tray.ps1
  - apps/server/src/memory/observer/matter-arrival.ts
  - apps/server/src/models/llm.ts
  - apps/server/src/sources/bridges/bridged-copy.ts
  - apps/server/src/wire/settings/setting-rows.json
---

Life runs several background processes on the owner's computer—message archiving, the phone and assistant gateway, the event watcher, and optional agents and bridges—and the desktop app starts and supervises them.

Life handles four failure modes separately: crashed processes restart with exponential backoff, hung jobs are reported without being killed so writes are not corrupted, system sleep is prevented when enabled by the owner, and offline model jobs wait without burning retries and resume from saved checkpoints.

> **Note:** The desktop app opens at login by default, but no external supervisor restarts the desktop app itself after a crash. When it stops answering, the Mac menu bar and Windows tray icon offer a manual restart.

## Steps

1. **Login startup** (Computer): Launches the desktop app automatically at login by default.

   On macOS, this uses a login item (which macOS may prompt the owner to approve); on Windows, it registers a user startup entry. Turning off **Open at login** removes it.

   The desktop app's primary job is starting and monitoring Life's background processes. It starts none of them for normal work until setup finishes.

2. **Supervised process list** (Computer): Computes which processes should run from the owner's settings and operating system.

   Three core processes always run: the archive (copies messages), the gateway (serves the phone and paired assistants), and the watcher (processes new arrivals). The agent service runs when agents are enabled.

   On macOS, Life adds `chat-sync` to notify the phone of changed chats. On Windows, Life adds `chat-sync` and the messaging bridges (`bridge run`) once bridges are configured, along with the voice server, its speech service, and the local embedder when runnable there. Both desktop apps query this list from the host so neither carries a stale copy.

3. **Process reconciliation** (Computer): Starts missing processes, stops disabled ones, and rechecks the running set every minute.

   A minimal gateway starts first so a paired phone can inspect startup progress while the remaining processes wait for stored data checks to finish.

   Configuration changes apply on the same cycle: enabling agents starts the agent service within about a minute, while changing outside-access settings restarts only the gateway. Adding or removing a source causes the archive, gateway, and watcher to exit so the desktop app restarts them with the updated source list.

   The nightly run is scheduled rather than persistent: it triggers every 30 minutes to check whether work is due, and a second copy never starts while one is running. See [App updates](updates.md).

4. **Single-instance lock** (Local storage): Acquires a per-computer lock file containing the process ID so only one instance of each core process runs at a time.

   Because the lock is machine-wide, it also prevents two separate Life installations from colliding. A waiting instance rechecks every minute.

   Life validates stale lock files left by a crash before honoring them: a lock is void if its process is no longer running, if the file predates the last boot, or if the current process holding that PID started after the lock file was written (guarding against PID reuse). Lock files are written atomically so a crash cannot leave a partial file.

5. **Crash backoff restart** (Computer): Restarts a stopped process after 5 seconds, doubling the delay on repeated crashes up to a 5-minute cap.

   The backoff sequence is `5`, `10`, `20`, `40`, `80`, and `160` seconds, then `5` minutes thereafter. Transient faults recover immediately while persistent ones (such as a damaged file) do not thrash the computer.

   Surviving 30 seconds counts as healthy and resets the next failure wait to 5 seconds. Each process tracks its own backoff independently. The 1-minute reconciliation check never shortens a backoff wait; only the owner clicking **Try again** does. During Mac sleep, active waits are cancelled and processes reconcile again on wake.

6. **Job health tracking** (Computer): Records each recurring job's last success, consecutive failures, and runtime against its timeout.

   A healthy process can still have a failing job, so each job (such as copying one network or polling the voice server) tracks its own status and limit—for example, under 5 minutes for copying a source, and up to 8 hours for the nightly run.

   Three consecutive failures or a run exceeding its limit turns status red, and a job never overlaps itself. Overtime jobs are reported rather than killed so concurrent writers cannot corrupt data. If any run holds the memory lock for more than 3 hours, Life sends a report.

7. **Offline detection** (Computer): Checks whether the AI provider is reachable before starting model runs so offline periods wait without counting as failures.

   The probe sends no credentials or text and times out after 5 seconds. Because the nightly run allows only 3 attempts per day, skipping runs when offline—and not counting mid-run disconnects as attempts—prevents an evening offline from exhausting the day's retries.

   Unread messages stay queued until the provider responds again, while local work (such as copying messages already on disk) continues normally.

8. **Checkpoint resume** (Local storage): Saves each reader's cursor alongside copied data so processes resume without skips or duplicates.

   For most networks, the archive commits messages and the updated cursor in one database transaction. WhatsApp keeps its cursor in a separate file; after a crash, Life verifies whether the last batch was saved before advancing.

   The watcher tracks its position in the voice server's change feed and retries every 30 seconds after a failure. A queued “Hey Life” in a recording is still answered if it is at most 7 days old. The nightly run preserves completed stages and resumes the rest.

   > **Note:** After an outage, a restarted bridge asks its network for up to 500 missed messages per chat. Any message sent and deleted before Life could copy it cannot be recovered.

## Other paths

- **OS-managed background jobs** (Computer): Runs messaging bridges and the voice server under launchd on macOS so they stay alive even when Life is closed.

  Because bridges and the voice server receive live data that cannot be requested later, macOS launchd starts them at login and restarts any stopped job after 10 seconds. Once a day after the nightly run, Life restarts the bridges and verifies that each responds, clearing hung bridges that still report connected.

  Windows takes the opposite model: all Life processes, including messaging bridges and the voice server, belong to a single Windows job object. Closing the desktop app terminates all of them together so no orphaned copies linger on restart.

- **Crash loop detection** (Computer): Flags a crash loop after 5 consecutive failures while continuing to retry.

  The host also tracks crashes across its log and flags 5 crashes within 30 minutes across any combination of processes as a crash loop, reporting it once for the day even if it clears before the next check. Life never permanently gives up restarting because the underlying cause (such as a full disk) may resolve on its own.

- **Freeze detection** (Computer): Shows “Life isn’t responding” and offers **Restart Life** after 3 awake minutes without a heartbeat.

  On Windows, the system tray icon runs as a separate process that receives a heartbeat from the desktop app every minute; after about 3 awake minutes without one, it shows “Life isn't responding” and lets the owner terminate and relaunch the app and its children.

  On macOS, there is no separate watcher process: the menu bar app reads host status every minute and shows “Life isn’t responding” with **Restart Life** after 3 awake minutes without a successful read. Time spent asleep is excluded on both platforms.

- **Sleep prevention** (Computer): Keeps the computer awake when enabled by the owner, pausing at 10% battery or on overheating.

  The watcher reconciles the sleep-prevention setting every minute. On macOS, staying awake with a closed lid requires the owner's password once to install a two-command rule (prevent sleep / allow sleep); without it, Life prevents sleep only while the Mac is open and on power. On Windows, Life updates the active power plan's lid and sleep settings and restores the original values when disabled.

  On battery, sleep prevention pauses at 10% and resumes only above 20% or on power to avoid rapid toggling. Overheating pauses sleep prevention on macOS (via thermal warnings and CPU speed limits) and on Windows (via non-admin ACPI thermal zone counters where exposed by the hardware: 90 °C or above, thermal throttling, or a passive limit under 50%; some PCs do not report heat). If the owner puts the computer to sleep from the phone, Life leaves it asleep until someone uses it locally. Quitting Life releases its hold without altering settings made by the owner or other apps.

- **Health alerts** (Owner): Checks every 5 minutes for active problems, displaying them in the menu bar or tray with **Try again** and sending lasting issues to the phone once.

  Alerts cover crash loops, jobs that failed 3 times or exceeded their runtime limit, and unreadable sources (a quiet source is not flagged red). Each lasting problem sends one phone notification; if no phone is paired or delivery fails, it appears once on the computer while Life retries the phone on the next check. Because a powered-off computer cannot report itself, the paired phone handles that alert. See [Encrypted phone connection](private-connection.md).

## Next steps

- [Install on Mac](../../get-started/install-on-mac.md#privacy-and-security): privacy and security details for the desktop host
- [How it works](../how-it-works.md): overview of every subsystem in Life
