# Messaging networks on Windows, at parity with the Mac [READY]

Created: 2026-12-22
Updated: 2026-12-22
Branch: onboarding/windows-messaging-plan
Issue: #4692
PRs: none yet

## Goal

Someone with a Windows PC connects Instagram, Messenger, LinkedIn, LINE and Telegram as on a Mac: same steps, words and states, then reads and answers those chats in Life. The owner said yes on 22 Dec 2026, for after the next Windows release.

Done when, on an installed Windows build, a real account of each network signs in, a message arrives in the Messaging tab, an approved draft goes out, a deleted message stays in the archive, and all of it survives an update and a reboot.

**Build after** #4682 (Synapse's wheel ships in the app) and the next Windows release. #4706 has landed; paths here are today's. Independent review of 22 Dec 2026: right direction, six blockers, all taken below. The two decisions that shape W3, W6 and W7 are settled (end of the plan).

## What is known

Run 51165169334 on GitHub's Windows x64, made-up data. W2 turned its driver, patch and workflow into the real ones.

- Patched Synapse 1.164.1 builds in 112 s into an 8.3 MB wheel, installs with uv alone in 5 s, starts in 6 s, listens on 127.0.0.1 only, and keeps a message and a file through a hard stop.
- The Messenger bridge builds, answers and restarts. Both end with the supervisor's job.
- Renaming over a running `bridge.exe` fails. Replacing it after a stop works.
- The browser sign-in failed on the Chrome publisher check. #4695 fixed that check; the sign-in has not run since.

Never tried: the other four bridges, any real login, antivirus, SmartScreen, a normal PC, ARM.

## Design

### 1. One runner, the Mac's code for the rest

The Mac's job is a `/bin/sh` loop under launchd. Windows gets its twin and nothing else new:

- **`life bridge run`**: starts Synapse and each added bridge, each again 10 s after it ends, with the Mac job's environment and logs.
- **Never two sets.** The supervisor's job ends children only when the supervisor ends, so a crashed runner would leave its bridges running beside new ones. The runner first waits for `hold("bridges")`, then puts itself in its own kill-on-close job (`windowsJob()`); without that job it starts nothing.
- **The supervisor** starts it and `chat-sync` (the Messaging tab's reader, Mac only today) once `homeserver.yaml` exists, after an update's store conversion is admitted, never before.
- **`keepRunning("bridges")`** on Windows writes a restart stamp, which is the runner's entry in the supervisor's existing `fingerprints`. The existing 2 s poll reconciles when it changes. No stamp yet counts as a value, or the first restart would be missed. The call returns once the new runner has written the stamp back. After 60 s it fails with "Life isn't running its messaging server. Open Life and try again."; the runner still picks the stamp up at its next start.
- **Every stop is a forced kill** (`taskkill /T /F`), at each daily restart, added network, Quit and update. The Mac asks first. The one kill tested so far was idle, so W3 kills during writes. If a database is damaged or a message is lost, the runner gets a gentle stop first.
- Everything else in `bridges.ts` (install, config, keys, daily restart, join gate) is reused. Only paths differ: `.venv\Scripts`, `.exe`. Then `bridges: true`, and `bridgeProblem` and its refusals are deleted.

The archive copiers already work on Windows. Backups treat `bridges/` as on the Mac.

### 2. The patch

Synapse does not support Windows. The patch is 9 files, about 90 lines.

- **Lives** in `scripts/packaging/synapse-windows.patch`, applied to the source #4682 pins by SHA-256, with no fuzz. The Mac's wheel stays unpatched. Rust and maturin for Windows are pinned beside the Mac's in `core/pinned.ts`. The patch joins the rollback shape's inputs.
- **Built** on the release's Windows runner, cached by source, patch and tools, labelled `1.164.1+life.1`.
- **Published**: the installer carries the full patched source and the AGPL text beside the wheel, as it does for the WhatsApp helper's source, and the notice names both. The patched files say they were changed, by Life, and the date.
- **At each Synapse update**: the patch applies cleanly, Synapse's own `tests/media/test_filepath.py` passes on Linux against the patched source (it expects `/` in paths), our path and refusal cases pass on Windows, `packaged-homeserver` passes on Windows, and a person reads the upstream diff of `media/filepath.py`.
- **Installed servers are not upgraded**, as on the Mac. A corrected patch would need a small offline reinstall of the same version: write it with the first `+life.2`. A new Synapse version changes its database one way and gets its own plan.

**The file-name check** guards a real boundary: any web page can ask 127.0.0.1:8008 for a file. It keeps every upstream refusal (empty, `.`, `..`, anything but ASCII letters, digits and `_-.[]:`) and also refuses:

- any `:` (drive letters, hidden streams)
- a trailing `.` (Windows drops it, so two names become one file)
- device names, any case, with or without an extension: `CON`, `PRN`, `AUX`, `NUL`, `CONIN$`, `CONOUT$`, `COM0` to `COM9`, `LPT0` to `LPT9`

So files from other servers stay refused. Life has none: federation is empty.

**Cheaper than a patch?** No.

| Option | Why not |
|---|---|
| WSL | Admin rights, virtualization and a second system for each user |
| Another homeserver | Life's archive reads Synapse's own database; the reader would be rewritten |
| An older Synapse | Still compiled, still needs the Python edits |
| Python shims at start | Cannot change the compiled Rust part |

Offer upstream the harmless parts (missing Unix modules). Each one taken shrinks the patch.

### 3. Quitting Life

| Option | Cost | Effect |
|---|---|---|
| **A. Bridges stop with Life** (recommended) | None: the job already does it | On return each network sends what was missed, within the limits the bridges have today. A message sent *and* deleted while Life was quit is never seen. |
| B. A keeper outside Life | 200 to 400 lines (estimate), plus uninstall, updates and leftovers after a crash | Closes that gap while the PC is awake. A program keeps running after Quit. |

A sleeping computer has the same gap on both systems, and voice already stops on Quit on Windows. Say it plainly in `docs/use/bridges.md`. Move to B if real use shows lost messages.

### 4. Updates

- Bridges and the server live in `%LOCALAPPDATA%\Life\bridges`, outside the folder an update replaces. The archive and the server's database are never touched.
- The supervisor already installs only after every child is confirmed stopped, and refuses otherwise.
- The runner copies in the packaged bridges **before it starts any**, so a running file is never replaced. If a copy fails (a scanner holds it), it keeps the old bridge, logs it and tries at the next start. So on Windows `healBridges` and `ensureBridgeAdded` copy a bridge only when it is missing: today they rename over the running file, and one refusal would stop the daily restart of every network.
- A failed update never puts an older bridge over a newer database: the network pins, `bridges.ts` and `pinned.ts` are already in the rollback shape.

### 5. Sign-in

- **From the phone**: no new code. `reconnect_messaging_network` only needs `bridgeProblem` gone, and "on your Mac" made neutral. As on the Mac, it reconnects an added network and never adds one.
- **From the computer**: setup's page calls the gateway's existing `POST /network/sign-in` through its own guarded server. QR, codes and passwords are drawn in the page.
- **Instagram, Messenger, LinkedIn** need a browser window for their cookies. The Mac app shows its own; Windows uses `signInWithChrome`, the CLI's throwaway Chrome profile. If Chrome is missing, use Edge under the same check, with Microsoft as publisher; with neither, say to install one. Chrome stays first: Edge alone would save one path and one publisher name, but Windows lets people in Europe remove it, and only Chrome has been used for these logins, LinkedIn's included.
- **The module path gap, first.** `verifyChrome` lets Windows PowerShell search the user's Documents for modules before Windows' own, so a planted `Microsoft.PowerShell.Security` could approve a fake Chrome. Passing a clean variable is not enough: Microsoft documents that PowerShell puts the user's folder back in front. The script sets `$env:PSModulePath = "$PSHOME\Modules"` itself, before its first command.
- **Site sign-in stays off and out of this plan.** The issue ties messaging to it, but the code does not: `canSignInNow` gates only agents' sign-in cards.

### 6. The Messaging page

Settled by the owner's "maximum parity with mac" (22 Dec 2026). Windows' setup gets the Mac page: title, lead, one row per network with its method, and the states Connect, Connecting, Ready, Sign back in, Retry. Sign-in keeps the Mac's stages, elapsed time, QR, code, "Try another way", Finish later and Cancel, and Telegram's form for its two app keys. The wording moves to the shared setup catalog, so neither side can drift. `messaging` leaves `MAC_ONLY` and joins `WINDOWS_PAGES`. The one new state is on the cookie networks: "Sign in in the window that opened".

### 7. WhatsApp

Replace the text-only link with the bridge, last. It brings sending, files, edits, reactions and calls, and deletes `apps/whatsapp-link` with its four server files.

People already linked:

- Saved chats stay. Both write the same `whatsapp.sqlite`, and the bridge's copier already takes over an archive it did not start, once a sent message proves it is the same account.
- They scan one new QR. A session cannot move between the two programs.
- The old link keeps reading until that proof. From the moment the bridge's checkpoint exists, `appendLinkedWhatsapp` stores nothing, even if the logout fails: the two can name one chat differently (phone number or WhatsApp's hidden id), so a message could be stored twice. Then Life logs the old link out and deletes its session.
- **No matching message** (an old link signed out long ago, say) would block copying forever, and today's text points to the Mac's menu. The Windows page asks instead: "Are your saved WhatsApp chats from this account?", with the number. Yes is the owner's word and stands as the proof. No keeps the archive untouched and asks for the right account.
- The helper goes one release later. Whoever has not moved by then finds the old session deleted and WhatsApp asking for a scan, with a line on removing the old device in WhatsApp.
- Importing a WhatsApp export file stays.

## What to measure, and what would change the plan

Installer and disk figures are estimates from the Mac.

| Measure | Expect | If worse |
|---|---|---|
| Installer growth (454 MB today) | 85 to 100 MB | Over 150 MB: download each bridge, by pinned hash, when its network is added |
| Disk once installed | about 150 MB, plus 20 to 55 MB a bridge | Report only |
| Memory with five networks on an 8 GB PC | under 600 MB | Over 1 GB: run `chat-sync` inside an existing helper before release |
| Idle processor over an hour | under 1% | Find the loop before release |
| Defender on the installed files (runner at W2, then a real PC) | nothing flagged | One bridge held: ship without it and report it to Microsoft. Synapse held: stop, and sign the code first |
| SmartScreen on `Setup.exe` | same warning as today | Signing decides, not this plan |
| Port 8008 already taken | sign-in says so plainly | Choose the port at install |
| Firewall prompt | none, all listen on 127.0.0.1 | Fix the bridge's address |

## Milestones

Each lands alone. "Runner" is GitHub's Windows with made-up data.

- [x] Module path · W1: the PowerShell fix. *Runner:* a planted module that approves everything is ignored; a fake Chrome is refused, a real one accepted.
- [x] Package · W2: patch, wheel, source, notice and the five bridges in the installer. *Runner:* from the installed app with no developer tools, the server installs, starts, keeps a message and a file through a hard stop; every refused name is refused; every bridge starts and listens on 127.0.0.1 only; Defender scans the installed files clean. Installer size recorded. *Real PC, not done, now before the release that carries it*: that installer installs and starts with Defender on.
- [x] Runner · W3: `life bridge run`, the restart stamp, `chat-sync`, `bridges: true`, the phone's reconnect, `SECURITY.md`. Networks can be added by command. *Runner:* killing only the runner leaves one Synapse and one of each bridge; a killed bridge returns; kills during writes leave both databases sound and unfinished messages arrive; adding a network restarts once; Quit leaves no process; N to N+1 replaces a bridge and keeps the message and archive; a held file keeps the old bridge and the daily restart still runs; with Life closed, adding a network fails in 60 s.
- [x] Browser window · W4: cookie sign-in on Chrome, then Edge. *Runner:* a made-up site's cookies come back from each, the profile is deleted, a wrongly signed browser is refused.
- [x] Page · W5: the Messaging page and docs. *Runner:* each state drawn from a made-up bridge, compared with the Mac's. **First useful release for users.**
- [x] WhatsApp · W6: the bridge for new and linked people. *Runner:* a made-up linked archive is adopted with no row lost or doubled, with the old link still writing, its logout failing, or already signed out; Yes adopts, No changes nothing.
- [ ] Old link gone · W7: a release later, delete the helper, with the small cleanup above. *Runner:* an install that never moved asks for a scan and keeps its chats.

**Needs a real Windows PC**, before the release that carries it: Defender and SmartScreen, memory, sleep and reboot. Windows pilots are paused since 19 Dec 2026, so this is one PC the owner chooses.
**Needs real accounts** (before W5 and W6 are released): one login per network, a message each way, one deletion, catch-up after a Quit, and one linked WhatsApp moving over.

**Recovery**: an added network that misbehaves is removed as on the Mac; its archive stays. A bad release is fixed forward.

## Not settled

- Whether the four untried bridges build and run on Windows (W2 answers).
- Whether networks treat a sign-in from this browser window differently on Windows (real accounts only).
- Whether antivirus objects to unsigned bridges (a real PC only).
- ARM PCs: not planned. The installer is x64 today.

**Next step:** W1 to W6 landed on 23 Dec 2026 (#5031, #5154), proven on GitHub's Windows with made-up accounts. Then a real PC and real accounts, before the release that carries it; W7 one release later.

## Decided

Decided for the owner on 23 Dec 2026, under the mandate given to the coordinator that night ("Feel free to make recommended decisions on my behalf"). They are not the owner's own pick: any of them can still be changed, at no cost before W3.

1. **Bridges stop when Life quits.** The main loss is a message both sent and deleted while Life is quit. The quit words on Windows must say that messages stop arriving until Life is open again.
2. **WhatsApp moves to the bridge, with one new QR for people already linked,** after the other networks work. They keep their chats and gain sending, files and edits.
