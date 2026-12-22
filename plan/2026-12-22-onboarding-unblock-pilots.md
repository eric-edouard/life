# Onboarding: unblock pilots, prove installers, fix the last eight setup blockers [DRAFTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: onboarding/unblock-pilots
Thread: End-to-End Onboarding Reliability
PRs: #4574 (existing), the rest below

## Objective

A person on a clean Mac (macOS 14 or later) or Windows PC installs the public file, finishes setup and gets an answer from Life, and every failure on the way names a next step that works.

Observable success:

1. An ask runs on a Claude subscription whatever T3 calls its plan. API keys, cloud providers and custom endpoints stay refused.
2. Every program in the packaged Mac app runs on macOS 14 by its own header (`minos`), Google's included.
3. The release doc leaves no route to publish an installer that did not pass the install checks on that exact file.
4. The eight setup blockers below are gone, each with a check that fails on today's code.
5. A public Windows release carries this work, and setup finishes from the file downloaded from the release page.
6. The owner has a design for the Windows voice step to pick from.

## Evidence

- `setupRefusalOf` (`apps/server/src/agent-service/runtimes/t3/t3-catalog.ts`) matches Claude's plan against a list of nine spellings. T3 passes on whatever the Claude CLI says, and a pilot's says "Claude Ultra", so every ask is refused (#4632).
- T3's `ClaudeProvider.ts` sets `auth.type` itself for the others: `bedrock`, then `customEndpoint`, then `apiKey`. Only after those does it pass on the subscription's name; with none, `auth.type` is absent.
- The gog 0.48.0 release binary has `minos 15.0`; `MACOS_MINIMUM` is 14.0. Nobody has watched it fail on 14. A build of the same tag with `MACOS_TARGET`'s settings gives `minos 14.0` and prints its version (2 min 20 s uncached, cgo on). git and the bridges already build this way (#4625).
- `.github/workflows/release.yml` already runs `check-mac-update.ts` and `check-mac-dmg.ts` on the signed DMG, and `check-windows-install.ps1` on the built `Setup.exe`, before `publish`. The gap is a release published by hand. 0.17.0 was, and its exact DMG did pass the check on the owner's Mac first.
- v0.17.0 carries Mac 0.17.0 and Windows 0.15.0 files, so its Windows download lacks the earlier onboarding work.
- All eight blockers were found again in main at `ce7416960e`.

## Decisions

### A. One PR: Claude plan, Google tool, release doc (Strict: `scripts/packaging`)

- **Claude plan (D01).** Stop listing accepted spellings. Accept a string `auth.type` unless it is one of T3's non-subscriptions (`apiKey`, `bedrock`, `customEndpoint`) or names a plan Life refuses today (free, team, enterprise). A new spelling of Pro or Max then works on the day it appears. The other conditions stay: one ready, authenticated account, the chosen one, no `auth.endpoint`. Codex is unchanged.
  - Input classes, each with a test: every spelling accepted today, `Claude Ultra`, an unknown plan name (accepted); `apiKey`, `bedrock`, `customEndpoint`, endpoint set, type absent, free, team, enterprise in raw and `claude_x_subscription` form, signed out, two accounts, another instance (refused).
- **Google tool (D03).** `bundleGog` builds gog from its tag with `cloneAtRef` and `MACOS_TARGET`, checks the result with `checkMacOSMinimum`, and caches by ref, flags, target, chip, Go and C compiler, as the bridges do. The ref is the tag's full commit, so a moved tag cannot change it. Delete `gogRelease` (Mac) and its hashes if nothing else uses them. Windows keeps its release zip. Raising the minimum to macOS 15 would be less code but drops macOS 14 users.
  - Also check `minos` over every Mach-O file in the packaged app in `app.ts`, before signing ends: that is what would have caught both gog and the removed voice helper.
- **Release doc (D04).** `docs/releasing.md` gains one rule: a hand release runs both Mac checks, or the Windows install check, on the exact files to upload, compares their SHA-256 with the uploaded assets, and publishes nothing that did not pass. No new gate, workflow or script.

### B. #4574 (D02)

Silero's glue code loads from a file URL on Windows. The PR comes from a contributor's fork and the merge door only lands branches of this repository, so the commit is cherry-picked into PR A with its author kept, reviewed there, and #4574 is closed with a pointer once it lands.

### C. One PR: the eight setup blockers (D05 Mac, D06 Windows)

No new screens or settings. Existing components and words, in the existing layout.

| # | Today | After | Check |
|---|---|---|---|
| 1 Mac, ComputerStep | The privacy line says steps are sent while the switch is off; "Try again" hides which way it goes | The line follows the switch's state; the button says "Turn on" or "Turn off" from `lastRequestedOn` | Core tests on the words |
| 2 Mac, AI cards | Cards look like radio options but start setup when clicked | Cards say what a click does ("Set up", "Setting up", "In use") and lose the radio mark | Core test on the label for each state |
| 3 Mac, AI recovery | Recovery buttons sit under the full picker, below the fold | A flow or readiness problem comes before the picker | Snapshot at the smallest window |
| 4 Mac, Google refusal | A refusal unticks Google and hides the typed address; the same error shows twice | Google stays ticked with its address until it connects or he unticks it; the error shows once, on its row | Setup test: refuse, then retry succeeds |
| 5 Mac, backup | "Skip for now" turns into "Back up here" in the same place when a folder is found on the 5 s poll | Skip keeps its own place; the main button starts a backup only after he picks a folder | Setup test on a folder arriving late |
| 6 Windows, lost contact | Start stays pressable after Life stops answering | The main button and flow starters are off while contact is lost, with the existing banner's "Try again" on; they come back on the next good read, with no reload | Chromium: drop, press, recover |
| 7 Windows, Google | The same untick on refusal; the connected address is not shown | As row 4, plus the connected address on the row | Setup test on a non-zero exit |
| 8 Windows, address | The working address is labelled "Setting up" while a new name is pending | "Current address" with Copy for the working one, "Setting up" on the requested one | Test with a pending name |

Built by one builder in its own worktree after this plan passes. Independent review: setup is the first thing every user meets.

### D. Windows release (D07)

- Follows A to C on main. The promotion and its repair stay with the thread that owns them; this work adds no second promoter.
- **Permission still needed:** a public release needs the owner's word "release" to the agent that runs it. Ask once, when a candidate has passed, never tag on "full send".
- Then download `Setup.exe` from the public release page on a clean GitHub Windows runner, compare its SHA-256 with the attested one, install, and finish the packaged setup check with made-up data. A failure after publishing is fixed forward; Windows files are withdrawn only on his word.
- Not covered by this: a real person's Claude, Google and phone sign-ins on Windows.

### E. Windows voice step (D08)

Design only, for his pick, using the voice server's existing owner-voice routes (#4633). Building it is a separate change after he picks.

## Not in this plan

AI settings (#4659), phone updates, the 0.17.1 repair and update rehearsals belong to threads already on them.

## Order and next action

Plan review, then A and C at the same time in separate worktrees. #4574 lands on its own. Next: the independent plan review.

## Milestones

- [ ] Claude plan accepted by kind, not spelling · D01
- [ ] Windows voice detection fix landed (#4574) · D02
- [ ] Google tool runs on macOS 14 · D03
- [ ] Hand release rule in the release doc · D04
- [ ] Five Mac setup blockers · D05
- [ ] Three Windows setup blockers · D06
- [ ] Windows release checked from the public download · D07
- [ ] Windows voice step design shown · D08
