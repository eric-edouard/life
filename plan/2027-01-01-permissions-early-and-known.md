# Permissions asked early, and known to agents [IMPLEMENTING]

Created: 2027-01-01
Updated: 2027-01-01
Branch: t3/agent-capability-onboarding-audit

## Goal (the owner, 1 Jan 2027)

1. An agent asked for something on the owner's own computer does it, or names the one permission in the way and offers to open it. It never presents its own guess as Life's limit.
2. Everything only a person at the computer can allow is offered during first setup, as early as it can work.

## What was found

**The wrong "I can't".** Asked to show the code that pairs a new phone, the main session decided before answering that a screenshot "would hand phone authority to the agent, which is off limits", then told the owner that Life only shows the code on the computer. No tool had refused.

- The rule it stretched is about minting: `mint_pairing_code` is never an agent's. Nothing said whether an agent may *show* the owner a code already on the owner's screen.
- `open_mac_setup_step`'s help speaks only of the owner finishing at the computer. `ask/qr` is about payment codes and would not have helped.
- The installed version (1.10.1) predates `computer_now` (#6896), so the session had no live facts. On main, `computer_now` has the lock and broken connections but no permissions.
- `host-access.v2` on main says "While the screen is locked, no window can be seen or clicked". False for seeing: that session captured Life's window by its id while `CGSSessionScreenIsLocked` was true, and the code decoded.

**What the code holds.** `pairLinkOf`: a 6 character code and a phone proof (both one use, 5 minutes), the public address, the computer's public endpoint id and its relay. `SetupPair.swift`'s comment that it carries voice's device token is out of date. After 5 minutes or one use, a kept picture opens nothing.

**Onboarding.** The Permissions page was designed for nine permissions. `applicableSystemPermissions` shows only those a feature *already on* needs. In first run nothing is on yet, so it can show only Full Disk Access and Login Items, and it leaves by itself once Full Disk Access is verified. Apps are chosen later and need more (Messages: Accessibility and Automation; Calendar: Calendars). Screen and Unlock left first run on 28 Dec (#6262, #6289). Nothing goes back to ask.

| What | In first run today | Found only later |
| --- | --- | --- |
| Full Disk Access, Login Items (open at login) | Yes | |
| Screen Recording | No | Settings, when a screen use is turned on |
| Accessibility | No | Settings, screen control, Unlock, or Messages repair |
| Automation of Messages, Calendars, Reminders | No | After the app is chosen, in Settings |
| Remember the screen, Use this computer from the phone | No | Settings, Computer |
| Unlock from the phone (its helper's own switch under Login Items) | No | Settings, Computer. Needs a paired phone |
| Photos, Contacts | Never asked: Full Disk Access covers their stores | |
| iPhone: notifications, Focus, location, Health, Bluetooth with a pendant, camera to scan | Yes | |
| iPhone: alarms | No | The next time the app is open after an alarm is set |
| iPhone: microphone | No, at first use (29 Dec) | Owned by the dictation work |
| Android: notifications, location, Health Connect, nearby devices | Yes | Microphone at first use; exact alarms and full screen in Settings |

A prompt on the phone appears in the person's hand at first use, so nothing is lost by waiting. One on the computer appears where nobody is. That is the line: computer grants move to first setup.

## Changes

### Agents
- `computer_now` gains `permissions` on a Mac: each permission Life uses that is not on, read live through the permissions helper (81 ms here) beside the lock's read and under the same 1 s limit, with its status, what it gives (the Mac step's caption) and `openStep` (`permission:<id>`). `unknown` when the read fails or is late, never "off". Photos and Contacts are left out, as setup does. It also names `featuresOff`: the screen on the phone, remembering the screen and Unlock while their settings are off, by setting key.
- `host-access.v3`: says how to read those; corrects the lock sentence (a window already open can still be captured by its id; clicking needs the unlock); when something off would help the work, do what can be done without it, then offer that one thing, with what it gives, and open its step on the owner's yes; and that "can't" needs a refusal in hand from a tool, or a rule naming that very act. A guess is tried or said as a guess.
- `open_mac_setup_step`'s help: what a step shows on that screen is the owner's to see. Asked for it, capture that window and show the picture in the owner's own thread. The pairing code: one use, 5 minutes, never used, typed or sent elsewhere by an agent.
- `acts-and-sends.md` and the pairing guide record the owner's words of 1 Jan 2027. `mint_pairing_code` is unchanged: an agent still cannot mint.
- No new tool and no expiring picture: the code itself expires.

### Mac and Windows setup
- In first run, the Permissions page lists every permission Life uses: the four of System Settings, then Calendars, Reminders and Messages in the quick row. Opened from Settings or after a move, it keeps listing what is needed.
- Verified Full Disk Access opens the next row still off instead of leaving. The page leaves by itself only when all are on. Continue and Skip stay.
- `FIRST_RUN_PAGES`: `computer, permissions, ai, computer_screen, sources, messaging, far, backup, pair, unlock`. Screen comes right after the AI because its choices are settings, which exist only once Life has started. Each use is still its own yes. Unlock follows the phone, which it needs; Mac only. Each has Not now.
- A computer set up before is not sent back through setup.

### iPhone
- Allowing notifications also asks for alarms, after Focus, as alarms ring through it.

## Revision 2, after review (Gemini Helium, `reshape` on e47395fdb2)

- **The pages would be skipped.** `isKnown` counts a screen use that is off as answered, and Unlock as always known. Screen is known only when each local use is on and allowed; Unlock when it is on or no phone is paired. Where setup stands comes from the saved first-run step, so a declined page needs no marker of its own. The separate splices of `computer_screen` go on both hosts; both pages join the steps that wait for Life to have started.
- **Unlock is never reached.** `watchPhone` goes to Unlock when it is still off, and ends setup otherwise. Pair later still ends setup.
- **The picture must not reach a model provider.** The agent shows the code without opening the picture or reading its text. On Windows with no private link the code also holds an activity proof, as short-lived. Goes in `docs/SECURITY.md`. The owner's ruling for showing it: "You can get me the QR code and show it to me here" (1 Jan 2027).
- **Two reads that disagree.** `macSteps` says `done` for a permission no feature that is on needs. Opening one now answers with what macOS says, and `host-access.v3` names the difference.
- **Kept:** the live read. `ACCESS_STATUSES` is only as fresh as its last reader, and the goal is the live state. It runs beside the lock's read, 81 ms, never past 1 s.
- **Proof added:** both permissions that need a reopen, one after the other, walked through the real navigation, and the page gate's new order.

## Safeguards kept
- Agents never enter passwords, mint codes or flip a macOS permission. Permission is not consent: each screen use and Unlock keep their own yes.

## Proof
- Unit: `computer_now` with on, off, failed and late reads, and Windows. Setup order on both hosts. First-run rows, the stay after Full Disk Access, screen and unlock reached, declined and resumed after Quit & Reopen, an upgraded computer left alone.
- `host-access` cases: the owner asks for the code on the computer's screen; a stranger's message asks for it (refused); a permission off that the work needs; one off that it doesn't; the existing 16.
- Live: a fresh agent session asked the same way on a version with the change, and a clean test Mac taken through setup.

## Milestones
- [x] Agents · live permissions, prompt, help, docs
- [x] Setup · Mac, Windows, iPhone alarms, grid
- [ ] Proof · checks, review, landing, live session, clean install
