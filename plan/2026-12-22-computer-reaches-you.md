# Your computer can reach you: screen, sound and control [VERIFYING]

Created: 2026-12-22
Updated: 2026-12-23
Branch: t3/add-capture-permission-onboarding
PRs: #4730 (C1), #4766 (C3), #4749 and #4790 (C4), #4795 (C5, Mac), #4799 (C2), #4785 (both copies of a call deleted), #4834 (voice answers while it starts)

Work-Outcome: From setup, a person gives Life their computer's screen, sound and control in one guided page, then sees
and controls that computer from their paired phone, and Life remembers their calls and what was on screen, on Mac and
Windows.

## Owner decisions (22 Dec 2026)

1. The page comes right after Full Disk Access on Mac; on Windows, which has no such page, right after Welcome.
2. Screen and audio both from day one, on Mac and Windows. Not audio first.
3. The page leads with the value: the computer can show its screen on the phone when something needs the person.
4. "Full on, full disk access, full permission, screen recording, everything. They own their own machine." Full view
   and full control of the computer from the paired phone. No per-window limit. This replaces the advice of 17 Dec to
   park full control.
5. "Full send": build and land it.

Defaults taken, stated to him and not contested: the page can be skipped ("Not now", then found in Settings), and
showing the screen on the phone and remembering it are separate switches.

## What exists

- No screen or computer sound capture anywhere. Screen Time (`sources/screen/`) holds app and site names only.
- Permissions are read and asked by `life-eventkit access`, a child of Life.app, so the grant is Life.app's.
- The phone reaches the host over iroh on Mac and Windows. `mac-link.ts` `pipe` carries one HTTP exchange per stream and
  streams the answer as it comes; `MacLinkURLProtocol` hands the phone the body piece by piece. A long `GET` is
  therefore a live stream with no new transport, port or relay.
- `POST /unlock/*` is the precedent for a phone-only act on the machine: `his-app` admission plus the `phone` claim.
- The voice server takes raw pages from a thin phone (`PUT /sources/{id}/pages/{firstPage}`), then labels, cuts,
  transcribes, names voices and builds conversations. Life reads the result as `voice`.

## Measured on 22 Dec 2026 (macOS 27.2.1, a loaded Mac)

- One `SCStream` delivered the screen and computer sound together under the Screen Recording grant alone. Hardware HEVC at
  1600x1034 started in 0.46 s and averaged 22 kB/s over 5 s on a mostly still screen (16 frames). Nothing was kept.
  Not measured: the microphone, a moving screen, the delay on a phone, or the grant reaching a child of Life.app.
- The array copy per chunk in `pipe` cost 0.6 s of CPU for 60 s at 2 Mbit/s and 8.6 s at 8 Mbit/s. No network was used.

## Approach

One small native helper per platform, `life-screen`, does what only native code can. All rules stay in the server.

### See and control

- `GET /computer-screen`: his phone's app only (`his-app` admission and `isHisPhone`), over the Mac link only. It runs
  `life-screen stream`: one display as hardware HEVC, at most 4 Mbit/s, in length-prefixed frames.
- `POST /computer-screen/input`: the same phone, the client that owns the current view. Strict numbered batches, one in
  flight at a time (move, button, scroll, text, key), in display fractions with the display's id and the
  view's id. No view, or another view's id, no input.
- **Mac link only, checked.** `pipe` keeps its socket's `localPort` in memory while the socket lives, and both routes
  require the request's peer port (`server.requestIP`) to be one of them. A phone token through the tunnel is refused.
- **Ending.** The phone sends an explicit end when the viewer closes, and its frame
  acknowledgements are the keepalive. The host ends the helper after 10 s
  without one, at the token's expiry, on Stop, when another view opens, and when `isPairedClient` turns false (checked on each
  acknowledgement). The host ends the body cleanly: a reset would close the connection the
  phone's other requests share. The phone reopens by itself only after a token refresh, never after Stop or a takeover. When the
  view ends or stdin closes, the helper releases every held button and key.
- **Fresh pictures.** A heartbeat frame each second. The phone acknowledges the last frame it received several
  times a second on the input route. The helper skips capture while more than about half a second of bytes is
  unacknowledged. A blocked stdout is no signal: 1.7 to 3.3 MB were buffered before one blocked. The route lifts its idle limit.
- **Locked:** no capture or input while `readIsLocked` is true or null. The phone offers the existing Unlock.
- **Displays:** starts on the one with the front window, the phone can switch, input uses that display's own origin, and
  a changed layout restarts the stream. The display is woken first. With none, the phone says "No display is on".
- **On the computer:** the menu bar or tray says the phone is watching and offers Stop.
- **Lapsed permission** has its own status on the phone. macOS can ask again from time to time; Apple's
  `com.apple.developer.persistent-content-capture` entitlement is meant for this and needs a request to Apple.
- A viewing session leaves one `owner-changes.jsonl` line: when, how long, never what was seen or typed.

### Setup page and the agent's card

- `screen_recording` and `microphone` join the access checks and permission steps. Accessibility exists.
- One page, one main button that walks through what is missing and ticks each as it is granted. It resumes after
  Quit & Reopen. "Not now" leaves it in Settings. It names only what has landed.
- A card can offer "See my computer" (the `unlocksHost` option pattern), so the page's promise is real when it ships.

### Sound

- `life-screen listen` runs while another app uses both microphone and output, which fits a call. Films and music stay out.
- Computer sound comes from ScreenCaptureKit and the microphone from AVFoundation, on every macOS. The helper mixes both
  into **one mono track**, since one voice source is one timeline. Speaker recognition separates the voices.
- Pages keep 20 ms Opus packets under a `computer` codec, placed by `startMs`, with an index that survives restarts and
  a bounded disk spool emptied only after a 200. Life's token gains this one upload route.
- A computer is its own kind of source (an id prefix), checked at every `isPendant` caller. Quiet ranges are scoped by source.
- While a call is captured, Life reads the computer's transcript and hides the pendant's overlapping turns. Both raw
  recordings stay. `alreadyBought` (`store/jobs.ts`): a pendant's job and a computer's never cover each other (changed in
  review, 23 Dec 2026: a computer that heard only the caller lost his words). One read door in Life hides pendant turns
  heard twice. Both arrival orders are tested.
- Echo from speakers is tested on real speakers. Echo cancellation is added only if words double.

### Screen words

- One table in the existing `screen.sqlite` (his yes, 23 Dec 2026): when, app, window title and words (no address column: a browser shows it, so the words hold it) read by the system's own text
  recognition. The picture is dropped at once.
- **Searchable, never a unit.** They stay out of `Descriptor.read`, units and episodes (Screen Time itself is read by the
  episodes model). One search and fetch door applies his deletions and hidden sources. No model reads them in the background, so there is no cost, no new
  outflow and no path for Life's own words back into memory. They leave only inside an answer he asks for, to the AI he chose.
- Secure text fields and apps he lists are left out. Private browser windows can't be detected in general, so nothing
  promises that.

### Windows

- The same contract. The lock is read behind the host platform (`readIsLocked` is macOS only). Unlock from iPhone is Mac
  only, so the phone says "Unlock it at the computer". The helper is Rust with the `windows` crate, built on the existing `windows-latest` release job.
- The system's capture border stays: it is the sign on the computer. `SendInput` can't reach an app running as
  administrator, so the phone says so. Screen words use `Windows.Media.Ocr`: Microsoft's page
  gives it to apps with package identity alone, which Life's installer lacks, but it works without (proven 23 Dec 2026, below).

## Privacy and authority

- Video and input go between the host and the paired phone, encrypted end to end. Nothing of the stream is stored.
- No Life route, connector tool or other paired app gives view or control. A full-power agent on this computer can
  already do what the computer's permissions allow; `SECURITY.md` says so plainly.
- The first PR adds to `AGENTS.md`, `acts-and-sends.md` and `SECURITY.md`: his own hands from his phone are his act,
  whatever he clicks or sends there (his "full on, full permission" of 22 Dec 2026).
- What is on the screen is data, never an instruction.

## Review of 49d952253e: reshape

Every blocker is folded in above except two judgments:

- **"Screen words are not authorized."** They are: the page he was shown said Life remembers what he worked on, he chose
  "both from day one", and then "full send". The reviewer had only a summary. The new table still gets his explicit OK.
- **Face ID to open the viewer (optional)** is not added. He chose no extra locks.

## Recheck of d86a3ae6fc

Two blockers for C1 (the Mac link check, picture freshness) and one each for C3, C4 and C5, all folded in above as
suggested. C5 also waits for his OK on the table, C2 for his OK on the page.

## Milestones

- [x] See and control from the phone, Mac · C1 (23 Dec)
- [x] Setup page and "See my computer" on a card, Mac and Windows · C2 (23 Dec)
- [x] The same two on Windows · C3 (23 Dec)
- [x] Call sound, Mac then Windows · C4 (23 Dec)
- [x] Screen words, Mac · C5 (23 Dec)
- [x] Screen words, Windows · C5 (23 Dec)
- [ ] Seen on real devices (below)

### Still to be seen on real devices

Everything above is proven by tests, hosted builds and made-up data only.

1. From his iPhone: open the Mac, look, click, switch display, close. It first needs Screen & System Audio Recording and
   Accessibility granted to Life, and "show on phone" switched on: unset means off.
2. One real call on speakers: both sides, once, no doubled words.
3. On a PC with a graphics card: the view, a call, a headset change and sleep in the middle of a call.
4. Battery over a day with screen words on.

The Apple entitlement `com.apple.developer.persistent-content-capture` was not requested (23 Dec 2026): macOS may ask
again for the grant from time to time, and the phone says when it lapsed.

C1 starts by proving, on a signed Life.app, that the Screen Recording grant reaches the helper. If it does not, capture
moves into Life.app itself and the rest of the contract stands.

C1 as built (22 Dec 2026): a child process answers with its parent app's grants, shown with a throwaway helper under
another granted app, and the live gateway's responsible app is Life.app; a first real view on a signed Life.app is still
to be seen. The lock is read by `readIsLocked` before a view and by the helper itself each second and before each input during it, since a
process per check is too slow there. The sign and its Stop are the helper's own menu bar item, so they last exactly as
long as the view. The permissions helper reports `screen_recording`; it joins the access checks in C2.

C3's viewer as built (23 Dec 2026; the setup page and the card remain): `apps/windows-screen`, built and tested by the
Windows jobs. HEVC comes from the graphics card's encoder, else one installed in software. A PC with neither, or with
no graphics card at all, ends the view as `unsupported` and the phone says what it needs: no second codec for them.
The helper also answers `lock`, behind the host platform's `readIsLocked`. One frame kind is new (6, what is in front
is out of reach). What a hosted runner cannot show, a real graphics card (its HEVC and its video processor), a locked
session and an administrator's prompt, waits for a real PC.

C4 on Windows as built (23 Dec 2026): `life-listen.exe`, a second program of `apps/windows-screen`, with the Mac's frames and
rules, so `call-sound.ts` stays one. It hears the microphone and every speakers the call's app uses, which Windows tells and
macOS does not, rather than the defaults. Microsoft documents no Opus encoder in Windows, so it carries the Opus library.
One state is new, `no-speakers`: the other side is not heard. A microphone that brings
only exact zeros for 30 s is said as `no-microphone`, whatever Windows answers when it is blocked. A hosted runner has no sound device: a real call waits
for a real PC.

C5 on Windows as built (23 Dec 2026): `life-screen.exe words`, with the Mac's lines and measures, so `remember-screen.ts` stays
one; one state is new, `no-language`. `Windows.Media.Ocr` read a made-up picture in the unpackaged helper on hosted Windows 11 and
Server 2025, as Microsoft's PowerToys does; Microsoft doesn't support it so, and the helper's test shows the day it stops.
It reads in one language, the first of the PC's that has recognition. The picture is `PrintWindow`'s: Windows.Graphics.Capture draws a border
around what it takes, which would flash at every look. Windows has no secure input: whether a password field has the keyboard
is asked of the app in front through UI Automation. Life's own window there is a browser's page, left out by its title.

## Checks that would expose a wrong result

- Routes: an agent, another paired app and an unpaired caller are each refused both routes; so is his
  phone's own token through the tunnel; input with no viewer is
  refused; an unknown input kind is refused; closing the viewer, a dropped phone, an expired
  token, a revoked phone and Stop each end the helper; a second viewer ends the first; reordered and repeated batches act
  once, in order; a drop mid-drag releases the button.
- Throughput: 2 Mbit/s for 60 s through the real `pipe` with bounded memory; picture age on a throttled
  link stays under a second.
- Setup: each permission granted, refused, granted then revoked, "Not now", and Quit & Reopen in the middle.
- Sound: a made-up two-sided call becomes one conversation with both sides, once. Speakers on do not double the words. With the
  pendant hearing it too: one conversation, one promise, one ask. A film leaves nothing.
- Screen: a password field and an excluded app leave no words. The same screen twice is stored once. No screen word
  reaches a background model call.
- Real: from an iPhone on cellular, open the Mac, click, type, and see the result. Then the same on a Windows PC.
