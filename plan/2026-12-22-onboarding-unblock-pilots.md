# Onboarding: unblock pilots, prove installers, fix the last eight setup blockers [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: onboarding/unblock-pilots
Thread: End-to-End Onboarding Reliability
PRs: #4665 (A, B), #4671 (C), #4675 (C follow-ups), E and F to come

## Objective

A person on a clean Mac (macOS 14 or later) or Windows PC installs the public file, finishes setup and gets an answer from Life, and every failure on the way names a next step that works.

Observable success:

1. An ask runs on a Claude subscription whatever T3 calls its plan. API keys, cloud providers and custom endpoints stay refused.
2. Every program in the packaged Mac app runs on macOS 14 by its own header (`minos`), Google's included.
3. The release doc leaves no route to publish an installer that did not pass the install checks on that exact file.
4. The eight setup blockers below are gone, each with a check that fails on today's code.
5. A public Windows release carries this work, and setup finishes from the file downloaded from the release page.
6. An owner without an iPhone can teach Life their voice from the computer, whatever transcribes.
7. Setup on Mac and Windows handles the same failures the same way, and a check notices when one side is missed.

## Evidence

- `setupRefusalOf` (`apps/server/src/agent-service/runtimes/t3/t3-catalog.ts`) matches Claude's plan against a list of nine spellings. T3 passes on whatever the Claude CLI says, and a pilot's says "Claude Ultra", so every ask is refused (#4632).
- T3's `ClaudeProvider.ts` sets `auth.type` itself for the others: `bedrock`, then `customEndpoint`, then `apiKey`. Only after those does it pass on the subscription's name; with none, `auth.type` is absent.
- The gog 0.48.0 release binary has `minos 15.0`; `MACOS_MINIMUM` is 14.0. Nobody has watched it fail on 14. A build of the same tag with `MACOS_TARGET`'s settings gives `minos 14.0` and prints its version (2 min 20 s uncached, cgo on). git and the bridges already build this way (#4625).
- `.github/workflows/release.yml` already runs `check-mac-update.ts` and `check-mac-dmg.ts` on the signed DMG, and `check-windows-install.ps1` on the built `Setup.exe`, before `publish`. The gap is a release published by hand. 0.17.0 was, and its exact DMG did pass the check on the owner's Mac first.
- v0.17.0 carries Mac 0.17.0 and Windows 0.15.0 files, so its Windows download lacks the earlier onboarding work.
- All eight blockers were found again in main at `ce7416960e`.

## Decisions

### A. One PR: Claude plan, Google tool, release doc (Strict: `scripts/packaging`)

- **Claude plan (D01).** Stop listing accepted spellings. After today's normalizing (lower case, no spaces, `_` or `-`), refuse a type that is absent, contains `free`, `team`, `enterprise` or `api`, or is `bedrock` or `customendpoint`; accept any other name. A new spelling of Pro or Max then works on the day it appears. The cost, taken on purpose: a work plan under a name nobody has seen would be accepted too. The other conditions stay: one ready, authenticated account, the chosen one, no `auth.endpoint`. Codex is unchanged.
  - Accepted, each with a test: every spelling accepted today, `Claude Ultra`, `Claude Pro`, `Claude Max`, an unknown name.
  - Refused, each with a test: `apiKey`, `Claude API`, `bedrock`, `customEndpoint`, an endpoint set, type absent (Vertex, Foundry and gateways arrive this way), `free`, `team`, `enterprise`, `Claude Free`, `Claude Team`, `Claude Enterprise`, `claude_team_subscription`, `team_premium`, signed out, two accounts, another instance.
- **Google tool (D03).** `bundleGog` builds gog from its tag with `cloneAtRef` and `MACOS_TARGET`, checks the result with `checkMacOSMinimum`, and caches by ref, flags, target, chip, Go and C compiler, as the bridges do. The version goes in through `-ldflags -X`, since a clone by commit has no tag. The ref is the tag's full commit, so a moved tag cannot change it. Delete `gogRelease` (Mac) and its hashes if nothing else uses them. Windows keeps its release zip. Raising the minimum to macOS 15 would be less code but drops macOS 14 users.
  - Also check `minos` over every Mach-O file in the packaged app in `app.ts`, before signing ends, reading every `minos` of a universal file: that is what would have caught both gog and the removed voice helper.
- **Release doc (D04).** `docs/releasing.md` says, replacing "Only the approved GitHub tag job publishes": Windows is published by `release.yml` only, since its install check runs only on GitHub's Windows runner. A Mac release may be published by hand: run `check-mac-update.ts` and `check-mac-dmg.ts` on the exact files, upload them to a draft, compare SHA-256 with the checked files, run `release-assets.ts carry` so the last Windows files stay in the release, confirm all nine files are in the draft, then publish. Without the carry, Windows loses its download and its updates. The doc also says a Mac file built by hand has no attestation. No new gate: an administrator publishing by hand is the only route left, and a script would not stop that either.

### B. #4574 (D02)

Silero's glue code loads from a file URL on Windows. The PR comes from a contributor's fork and the merge door only lands branches of this repository, so the commit is cherry-picked into PR A with its author kept, reviewed there, and #4574 is closed with a pointer once it lands.

### C. One PR: the eight setup blockers (D05 Mac, D06 Windows)

No new screens or settings. Existing components and words, in the existing layout.

| # | Today | After | Check |
|---|---|---|---|
| 1 Mac, ComputerStep | The privacy line says steps are sent while the switch is off; "Try again" hides which way it goes | The line follows the saved state; the button says "Turn on" or "Turn off" from `lastRequestedOn`. After a failed "Turn off" it keeps "Sharing is paused" and never implies off | Rendered through `RenderedSetupHarness` |
| 2 Mac, AI cards | Cards look like radio options but start setup when clicked | AI cards only (`OptionCard` stays a real choice in Backup, Power and Far): they say what a click does ("Set up", "Setting up", "In use") and lose the radio mark | Rendered for each state; a failed setup never says "In use" |
| 3 Mac, AI recovery | A readiness problem and its buttons sit under the full picker, below the fold (a running setup already collapses the picker) | The readiness problem comes before the picker | Rendered at the window's one size, 780×620 |
| 4 Mac, Google refusal | A refusal unticks Google and hides the typed address; the same error shows twice | Google stays ticked with its address until it connects or he unticks it; the error shows once, on its row. This reverses the tested "unticks on failure to avoid loops" (`SetupSourcesTests`): safe because Skip shows while a ticked source is pending | That test rewritten: refuse, other sources saved, Skip leaves the step, retry succeeds |
| 5 Mac, backup | "Skip for now" turns into "Back up here" in the same place when a folder is found on the 5 s poll | Skip keeps its own place; no folder is picked for him (`SetupBackup.swift`), and the main button starts a backup only after he picks one | Setup test on a folder arriving late; `SetupSourcesTests`' `cloud()`, which expects the first folder picked, is rewritten |
| 6 Windows, lost contact | Start stays pressable after Life stops answering | One disabled rule used by both `syncFooter` and `syncGo`; the footer and banner update even while an input has focus; the accounts step reads `/app` before its account reads (those have no timeout), so it notices a loss and a recovery. "Try again" stays on, and everything comes back on the next good read with no reload | Chromium: drop, press, recover on Start, on You while typing, and on accounts |
| 7 Windows, Google | A refusal, a blank email or Cancel unticks Google; an early return leaves the other ticked sources unsaved | Google stays ticked and the run continues to the other sources, as the Mac does. The connected address is left out: the server has no such field | Refused Google with a second source ticked: that one is saved, Google stays, Skip works; `windows-setup.ts` leaves Sources through Skip instead of waiting for "Continue" |
| 8 Windows, address | The working address is labelled "Setting up" while a new name is pending | "Current address" with Copy for the working one, "Setting up" on the requested one | Test with a pending name |

Built by one builder in its own worktree after this plan passes. Independent review: setup is the first thing every user meets.

### D. Windows release (D07)

- Follows A to C on main. The promotion and its repair stay with the thread that owns them; this work adds no second promoter.
- **Permission still needed:** a public release needs the owner's word "release" to the agent that runs it. Ask once, when a candidate has passed, never tag on "full send".
- The Mac job must succeed for `publish` when Mac code changed, and GitHub may have no Mac runner for it. Fallback: cancel a job stuck in the queue, then rerun; build files last one day, so after that rerun every job. Publishing Windows without the Mac is the owner's decision, asked only if reruns do not clear it.
- Check the public file with a release-tag input on `windows-codex.yml`, reusing `release.yml`'s install step and `scripts/e2e/windows-setup.ts`: download the published `Setup.exe`, verify its attestation (this repository, `release.yml`, that tag), install it on a clean Windows runner, finish setup in Chromium with made-up data. The public file carries the real Google client, so this run leaves Google's sign-in alone; the test builds, which have no client, keep checking the refusal. This workflow change goes in PR A. A failure after publishing is fixed forward; Windows files are withdrawn only on his word.
- Not covered by this: a real person's Claude, Google and phone sign-ins on Windows.

### E. Windows voice step (D08)

The owner picked option A on 22 December: setup teaches the voice through the pendant. Strict: it stores a voice reference and widens what Life's own token may call.

**Evidence**

- Only the iPhone app can teach Life a voice. The Mac's setup has no such step, and neither do Windows' setup and the Android app. An Android owner is stuck on either computer (#4633).
- On Windows, voice recognition runs only with local transcription (`supervised` in `host-platform-windows.ts` needs `useLocalSpeech` and `readSpeechModel()`). With cloud transcription nothing can recognize the owner, so a voice step alone would not make "Hey Life" work.
- `/owner-voice`, `/owner-voice/candidates` and `/owner-voice/confirm` exist and are open to the phone's token only. By hand on a pilot PC they were enough.

**Decisions**

- **Recognition (E1).** Windows installs and runs voice recognition whenever it runs the voice server, whatever transcribes. With cloud transcription it downloads the recognition models only, not Parakeet, through the existing speech installation, progress and repair. Cloud consent does not change: recognition stays on the PC.
- **Calls (E2).** Life's own token gains exactly those three routes, through the existing `call` and `writeVoiceServer` lists. The setup server exposes four fixed actions behind its local key and own-origin check: state, candidates, clip, confirm. The page never sees a voice token, a free path or an address.
- **Finding the sentence.** The page notes the candidates present when it opens and shows the newest one that was not there. No word matching: the owner listens and confirms. "Not me" goes on to the next new one or listens again. Nothing is saved before "That's me".
- **States.** Each reason `confirm` can give, recognition still downloading, no pendant paired, the voice server down and no new clip after two minutes says what to do next. "Skip for now" always works. Polling stops when the page is hidden or left.
- **Where.** After pairing on Windows, and later from the tray. Screens and words are the picked board's.
- **Mac (E3).** Same step in the Mac's setup, same words and actions, so an Android owner on a Mac is not stuck either. An owner whose voice Life already knows never sees it on either computer.
- **Refusal words (E4).** `VOICE_NOT_SET_UP` names a place that exists for the reader: the computer's setup when the asking phone is not an iPhone.

**Checks:** a cloud-transcription Windows setup starts recognition; the token opens those routes and still refuses the phone's others; a foreign origin and a missing key are refused; each state above rendered in Chromium and through `RenderedSetupHarness`; an old candidate is never offered as the new one; "Not me" saves nothing.

### F. Mac and Windows parity (D09)

Evidence: `setup-pages.test.ts` compares page names only, then takes Windows' missing pages from a hand-written `MAC_ONLY` list with no reasons. Behaviour, failure states and words are compared by nothing, and this plan's own section C was written per platform, which is how Windows' twins of rows 2 and 5 were missed.

- One side-by-side pass over every setup page and every failure state, from code. Each difference is fixed, or is a real operating system difference and says so.
- The smallest lasting check: each page Windows does not draw carries its reason beside `MAC_ONLY`; the failure states both must handle are one shared list in the setup catalog, and each platform's existing rendered tests must cover every entry. No third UI layer and no shared renderer.
- Messaging networks do not run on Windows at all (`bridges: false`). The pass reports what it would take; building it is its own plan.

## Not in this plan

AI settings (#4659), phone updates, the 0.17.1 repair and update rehearsals belong to threads already on them.

## Plan review

Opus 5.6 at `98bd46a9db`: reshape, six blockers, all taken above. It cleared #4574 and the Google build to start.

Recheck at `0a6f133f90`: A's code and all of C may start; reshape on two release lines (the public check against the real Google client, the Windows files a hand release must carry). Both taken; PR A's reviewer checks them.

## Order and next action

A, B and C landed. Next: review E and F, then build E and the parity fixes; D once a candidate carries them.

## Milestones

- [x] Claude plan accepted by kind, not spelling · D01
- [x] Windows voice detection fix landed (#4574) · D02
- [x] Google tool runs on macOS 14 · D03
- [x] Hand release rule in the release doc · D04
- [x] Five Mac setup blockers · D05
- [x] Three Windows setup blockers · D06
- [ ] Windows release checked from the public download · D07
- [ ] Voice step on Windows and Mac · D08
- [ ] Mac and Windows setup compared and kept aligned · D09
