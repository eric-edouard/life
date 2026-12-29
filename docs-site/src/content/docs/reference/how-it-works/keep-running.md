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

Supervises Life's background processes, restarts crashed services with backoff, manages sleep and resumes from saved positions.

Life runs several background processes on the owner's computer: message archiving, phone and assistant gateway, event watcher, and optionally agents and bridges. The desktop app starts and supervises them.

Life handles four failure modes separately. A crashed process restarts with exponential backoff. A hanging job is reported without being killed, to avoid corrupting writes. System sleep is prevented when enabled by the owner. Without internet, model jobs wait and resume from saved checkpoints.

The desktop app opens at login by default. No external supervisor restarts the desktop app after a crash; when it stops answering, the Mac menu and the Windows tray icon offer a manual restart.

## Steps

1. **Login startup** (Computer): Starts the desktop app automatically when the owner logs in, enabled by default.

   On a Mac this is a login item, which macOS may ask the owner to approve. On Windows it is an entry in the list of programs that start with the owner's account. The setting “Open at login” removes it again.

   The desktop app does little itself. Its main work is to start the other programs of Life and to watch them. Until setup is finished, it starts none of them for normal work.

2. **Supervised process list** (Computer): Determines which processes should run on this computer from the owner's settings and operating system.

   The archive copies messages, the gateway answers the phone and assistants, and the watcher processes what is new. These three always run. The agent service runs if agents are on.

   A Mac adds a program that tells the phone about changed chats (`chat-sync`). A Windows PC adds `chat-sync` and the messaging bridges (`bridge run`) once bridges are set up, plus the voice server, its speech program, and the local embedder when they can run there.

   The list exists once, in the host. The Mac app and the Windows app both ask for it, so neither has its own version that could become outdated.

3. **Process reconciliation** (Computer): Starts missing processes, stops disabled ones, and rechecks the running set every minute.

   The gateway starts first, in a small version, so that the paired phone can see what is happening. The others wait until the stored data has been checked.

   The same comparison applies changes. If the owner turns agents on, the agent service starts within about a minute. If the settings for outside access change, only the gateway is stopped and started. The archive, the gateway and the watcher also end by themselves when the owner adds or removes a source, and the desktop app starts them with the new list.

   The nightly run is different: it is not kept running, but started every 30 minutes to look whether something is due. A second one never starts while one is still running. See [App updates](updates.md).

4. **Single-instance lock** (Stored on your computer): Acquires a per-computer lock file with process ID so only one copy of each main process runs at a time.

   Two copies of the archive or of the agent service would do the same work twice and disturb each other. The lock is one per computer, so it also covers two installations of Life. A waiting copy looks again every minute.

   A crash leaves the lock file behind. Life does not trust the file alone. The lock is void if its process no longer runs, if the file is older than the last start of the computer, or if the process with that number started after the file was written. The last case matters because systems give old numbers to new processes.

   The file is written completely and then put in place in one operation. A crash can therefore not leave a half-written lock.

5. **Crash backoff restart** (Computer): Restarts a stopped process after 5 seconds, doubling the delay on repeated failures up to 5 minutes.

   The waits are 5, 10, 20, 40, 80 and 160 seconds, then 5 minutes each time. A short fault is over almost at once. A lasting one, such as a damaged file, does not keep the computer busy with useless starts.

   A run of 30 seconds counts as healthy: after it, the next failure waits only 5 seconds again. Every program has its own count, so one that keeps failing does not delay the others.

   The regular check every minute does not shorten a wait. Only the owner can, with “Try again”. While the Mac sleeps, waits are cancelled, and after waking everything is compared again.

6. **Job health tracking** (Computer): Tracks each recurring job's last success, consecutive failures and runtime against its time limit.

   A program can run while one of its jobs fails. So each job, such as copying one network or reading the voice server, has its own record and its own time limit. Copying a source should take less than 5 minutes; the nightly run may take 8 hours.

   Three failures in a row, or a run over its limit, turn the status red. A job never runs twice at once.

   A job over its limit is reported, but it is not stopped and its place is not given to another. It may only be slow, and two writers at the same time would do more harm than a delay. If a run holds the memory for more than 3 hours, Life sends a report about it.

7. **Offline detection** (Computer): Checks whether the AI provider is reachable before model runs so offline periods wait without counting as failures.

   The check asks the provider's address for any answer, for at most 5 seconds. It sends no key and no text.

   The nightly run has only 3 tries a day. Without this check, one evening without internet could use all of them. So a run that finds no connection does nothing, and one that fails because the connection was lost does not lose a try.

   New messages are not marked as read by the model, and are read when the provider answers again. What needs no internet continues, such as copying messages that are already on the computer.

8. **Checkpoint resume** (Stored on your computer): Stores each reader's cursor alongside copied data so processes resume without skipping or duplicating items.

   For most networks, the archive writes copied messages and its new position in one database transaction. For WhatsApp, the position is in a separate file, and after a crash Life first checks whether the last group was saved. No message is skipped, and none is stored twice.

   The watcher keeps a position in the voice server's list of changes and asks again every 30 seconds after a failure. A “Hey Life” that waited in a recording is still answered if it is at most 7 days old. The nightly run keeps the finished parts and continues with the rest.

   There is a limit. A bridge that was stopped asks its network for what it missed, up to 500 messages per chat. A message that was sent and deleted before Life could copy it is lost.

## Other paths

- **OS-managed background jobs** (Computer): Keeps messaging bridges and the voice server running via launchd on macOS, even when Life is closed.

   These programs receive things that cannot be asked for again later, or that the phone is sending. They are registered with launchd, the part of macOS that runs background programs. It starts them at login and starts a stopped one again after 10 seconds.

   Once a day, after the nightly run, Life restarts the bridges and checks that each one answers. This repairs a bridge that hangs while it still reports a working connection.

   Windows is the opposite. All programs, including the messaging bridges and voice server, belong to one Windows job object. When the desktop app ends for any reason, Windows ends all of them too, so the next start never finds old copies.

- **Crash loop detection** (Computer): Reports a crash loop after 5 consecutive failures while continuing restart attempts.

   One crash is usually repaired before anybody notices, so it needs no alarm. Five in a row mean that starting again does not help.

   The host counts separately, from its own log. Five crashes within 30 minutes are a crash loop, also when they are spread over several programs. A loop that is over by the time of the next check is still reported once for that day.

   Life does not give up after a number of tries. The cause may disappear by itself, for example when a disk has space again.

- **Freeze detection** (Computer): Offers “Restart Life” when Life has been silent for 3 minutes, in the Mac menu or the Windows tray.

   A program that watches others can stop answering. On Windows, the icon next to the clock is a separate program. The desktop app writes to it every minute. After about three minutes without a word, the icon shows “Life isn't responding”.

   The owner's click ends the app with everything it started and opens it again. The icon does not do this by itself. It counts only time in which the PC is awake, so waking from sleep does not look like a fault.

   The Mac has no separate watcher program. The app reads the host's status every minute, and when no read has succeeded for 3 minutes, its menu shows “Life isn’t responding”. **Restart Life** there starts the background programs again. Time asleep is not counted.

- **Sleep prevention** (Computer): Prevents sleep when enabled by the owner, pausing at 10% battery or when the computer reports that it is too hot. Some PCs do not report heat.

   The phone can reach Life only while the computer is awake. The watcher compares the setting with the state of the computer every minute. On a Mac, staying awake with a closed lid needs the owner's password once, for a rule that allows exactly two commands: sleep prevented, and sleep allowed. Without it, Life can only prevent sleep while the Mac is open and connected to power.

   On Windows, Life changes the lid and sleep settings of the current power plan, and keeps the old values to put them back.

   On battery, sleep is allowed at 10% and prevented again only above 20% or on power, so that it does not switch back and forth. Overheating pauses sleep prevention on Mac (via thermal warnings and CPU speed limits) and on Windows (via non-admin ACPI thermal zone counters where exposed by the hardware: 90 °C or above, thermal throttling, or a passive limit under 50%). If the owner puts the computer to sleep from the phone, Life leaves it asleep until somebody uses it. Quitting Life ends its hold. A setting made by the owner or another program is not touched.

- **Health alerts** (You): Displays active problems in the menu bar or tray with “Try again” and sends lasting issues to the phone once.

   Life looks for problems every 5 minutes. It looks for what Life cannot run or read: a crash loop, a job that failed 3 times or takes too long, a source that cannot be read. A source that is only quiet is not a red problem.

   Each lasting problem is told once, by a notification on the phone. If no phone is paired or the notification cannot be sent, it shows once on the computer, and Life tries the phone again at the next look.

   The computer cannot report that it is switched off itself. The phone does that. See [Encrypted phone connection](private-connection.md).

Privacy and security: [Install on Mac](../../get-started/install-on-mac.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
