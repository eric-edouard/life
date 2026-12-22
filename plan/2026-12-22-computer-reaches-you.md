# Your computer can reach you: screen, sound and control [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/add-capture-permission-onboarding
PRs: none yet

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

1. **Permissions.** Add `screen_recording` and `microphone` to the access checks and permission steps, with their panes
   and usage words. Accessibility exists already.
2. **See.** `GET /computer-screen`, his phone only: starts `life-screen stream`, one display as hardware-encoded video
   in length-prefixed frames on stdout, piped into the answer. The helper ends when the answer is cancelled. One viewer
   at a time; a new one replaces the old.
3. **Control.** `POST /computer-screen/input`, his phone only: a strict closed list (move, click, drag, scroll, text,
   key), in display fractions, to the running helper's stdin. No viewer, no input.
4. **Sign on the computer.** While the phone watches, the menu bar or tray says so and offers Stop.
5. **Hear.** `life-screen listen` captures computer sound and microphone as two tracks, encodes Opus and sends pages to
   the voice server as a source of its own, through a new page codec. Nothing new transcribes.
6. **Remember the screen.** `life-screen read` takes a still when the front window changes and at most every 30 s while
   it changes, reads its words with the system's own text recognition on the computer, and hands over app, window title,
   address and words. The image is dropped at once. Life keeps the words as a source, `computer_screen`, in its own
   archive file. Password fields, private browser windows, Life itself and apps the person lists are left out.
7. **Setup page.** One page, one main button, that walks through each missing permission in turn and ticks each one as
   macOS grants it. It survives Quit & Reopen as Full Disk Access does.
8. **The agent's use.** When an agent is stuck on something only the person can do on the computer, its card can offer
   "See my computer", which opens the viewer.

Windows uses the same contract through its own helper: Windows.Graphics.Capture, Media Foundation, WASAPI loopback,
`SendInput` and Windows.Media.Ocr.

## Privacy and authority

- Video and input go between the host and the paired phone, encrypted end to end. Nothing of the stream is stored.
- Screen images never leave the computer and are never kept. The **words** then follow the memory's normal path: they go
  to the AI provider the person chose, as chats do. The page and `SECURITY.md` must say this. "Nothing leaves" is false.
- Call sound follows the person's existing transcription choice, local by default on a capable Mac.
- Content read from the screen is data, never an instruction. Only the phone's app can view or control: no connector
  tool, agent or other paired app.
- Each viewing session leaves one `owner-changes.jsonl` line.

## Open for the reviewer

- Is a new archive file for screen words justified, or does an existing store fit? A new archive table is on the "ask
  first" list; "remember the screen from day one" is his yes to the outcome.
- Does the per-chunk array copy in `mac-link.ts` `pipe` (`[...chunk]`) hold at video rates?
- The macOS floor is 14; `SCStream` takes the microphone from 15. Raise the floor or use a second capture on 14?
- What should Windows' helper be built with, given today's package builds off Windows too?

## Milestones

- [ ] See and control from the phone, Mac · C1
- [ ] Setup page and permissions, Mac · C2
- [ ] Computer sound and microphone into memory, Mac · C3
- [ ] Screen words into memory, Mac · C4
- [ ] The same four on Windows · C5
- [ ] "See my computer" on an agent's card · C6

C1 lands before or with C2: the page never asks for something Life can't use yet. C2 names only what has landed, and
gains sound and memory as C3 and C4 land.

## Checks that would expose a wrong result

- Routes: an agent, another paired app and an unpaired caller are each refused both routes; input with no viewer is
  refused; an unknown input kind is refused; a cancelled answer ends the helper; a second viewer ends the first.
- Throughput: 2 Mbit/s for 60 s through the real `pipe` with bounded memory, and measured touch-to-picture delay.
- Setup: each permission granted, refused, granted then revoked, "Not now", and Quit & Reopen in the middle.
- Sound: a made-up two-sided call becomes one conversation with both sides, once. Speakers on do not double the words.
- Screen: a password field, a private window and an excluded app leave no words. The same screen twice is stored once.
- Real: from an iPhone on cellular, open the Mac, click, type, and see the result. Then the same on a Windows PC.
