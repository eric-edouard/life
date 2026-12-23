# Phone setup as a day with Life, and the whole Hey Life setup [DRAFTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/phone-onboarding
Design: `docs/design/2026-12-23-phone-onboarding/` (125 states; picked by the owner on 23 December)
Needs: #4915 (landed, the one list), #4902 (open, `FinishAtComputer`)

## Goal

After the computer's setup, a person opens Life on their iPhone and is led, one page at a time, until Life works. Life
does what it can by itself, never asks for what the computer already knows, and shows the exact place for what only the
person can do. Hey Life is one flow, entered from setup, the Pendant screen and Settings, each at the step still missing.

Seen as working, on made-up data in a simulator:

1. A first pairing walks the day in order and ends on the day played back, with what is off offered again.
2. Each thing done at the computer before pairing is absent from the walk and lit in the finale.
3. Leaving the app at any step comes back to that step; a "Later" is not asked again in the walk.
4. A phone that finished setup before the update never sees the new flow.
5. The pendant's 18 rules (design README) still hold.

## What the computer already knows

The owner, 23 December: "whatever information you can get from the Mac onboarding already, so that you don't mess up the
iPhone onboarding", with Telegram as the example.

The computer's first pass has six pages: this computer, Full Disk Access (Mac), its screen, you, AI, pair. Sources,
messaging, how far back, backup, address, agents, unlock and voice are **not** in it; they open afterwards, so they may or
may not have been done when the phone pairs. Nothing records a "Skip" there. So the phone never guesses from which
computer's setup ran: it reads what is true now.

| Known on the computer | Read from | What the phone does |
| --- | --- | --- |
| Full Disk Access | `setupSteps.full_disk_access` | No page. Needed only if it was taken away: shown under the finale |
| Name, email, phone number | `truth/` | Never asked. The number is filled in for WhatsApp and Telegram, still editable |
| Awake at night (asked on "you"; chosen in `host.neverSleep`) | `power` | Done or chosen off: that half of the page is gone. Both halves done: no page |
| Memory AI | `ai` | Never asked again |
| AI for answers | `agents` | Page only when no agent account exists (a DeepSeek pick alone) |
| The computer's screen | `computer_screen` | Not in the walk |
| Google signed in | `google` | Page gone. Signed out since: "Sign in again". Offline or unread: no page |
| Sources ticked, how far back | `how_far_back` | Picked, or a memory exists: page gone |
| Backup set up, or turned off | `backup` | Gone in both cases |
| A messaging app connected | `read_integrations`, `network:*` | Shown lit, never offered |
| A messaging app started and not finished | the same: added, `needsSignIn` | Already ticked, first in the row: "Finish Telegram" |
| A messaging app turned off | the same: `off` with something held | Shown unticked, never pushed |
| No messaging app touched | the same: `off`, nothing held | Offered, unticked. Telegram: see below |
| No pendant (another phone said so) | `pendant` skipped | No pendant page |
| Pendant paired to another phone | `pendant` done | This phone asks "Use it on this iPhone?" only from the Pendant screen |
| Voice known | `owner_voice` | Hey Life starts at "try it" |

`unknown` never makes a page for something the computer owns: a failed read must not ask a person to redo a thing. The
list is read again at each page change and when the app comes forward, so a thing finished at the computer meanwhile
disappears ahead. The page in front never changes under a person's finger; it turns to done.

**Telegram.** It needs keys the person makes on Telegram's own site, unless Life ships its own registration.

- Started or keys saved at the computer: the phone finishes it, with those keys. They are never replaced.
- Not touched, Life's registration not shipped yet: Telegram is not in the walk. Settings keeps it.
- Not touched, Life's registration shipped: offered like the others, unticked.

## Shape

**One rule decides the pages.** `SetupWalk` in Kit (pure, tested without a phone) takes the computer's steps, the messaging
apps, what iPhone says of its own permissions, and what was left in this walk. It returns the ordered pages, each with its
entry state. Order: pair, awake and unlock, backup, past, answers, health, notifications, Google, place, pendant, voice,
chats, plate, day. It keeps no copy of the computer's state.

**What the phone keeps** is today's `Onboarding` record: begun, completed, left. New optional fields only: `later` (step
ids) and `at` (the last step). `hasCompletedFlow` keeps its meaning, so finished phones stay finished; `begin()` stays on a
first pairing alone.

**An older computer** sends no `setupSteps`. The walk then holds the phone's own pages only (permissions, pendant, voice):
today's flow in the new look. No second path in code: an absent list is an empty list.

**Pages are drawn once.** Each day page is a view with its own picture and states. `SetupStage` owns the arc, the frame, the
entrance and the exit; a page gives its picture, words, buttons. The same views serve the finale's "Set this up", the
Pendant screen and Settings. `OnboardingFlowMachine` stays the one owner of transitions, with its tests.

**Deleted when replaced:** `PermissionPreviewCard`, `OnboardingHeroMark`, `AllSetCelebrationMark`, `AllSetInlineCard`,
`OnboardingProgressIndicator`, `PendantPairingBox`'s look, `HeyLifeReadinessCard`, `OwnerVoiceInvitation`'s onboarding form.
Checked for other callers first.

**Hey Life, one flow.** `HeyLifeSetup` in Kit answers the next missing thing from `read_hey_life_readiness`,
`owner_voice`, `transcription` and the pendant: speech into words, then the voice sample, then try it, then ready. Without a
pendant it teaches the voice through the iPhone's microphone and ends there. Recording, checking and saving keep their code
(`PendantExercise`, `DictationCapture`, `VoiceChecks`); the hands-free check that the voice is the owner's is not touched.

**Pendant.** `Kit/Sources/Capture`, `PendantPairing`, `OmiFirmwareUpdater` and `PendantLight` do not change. A diff in them
fails the review unless it fixes a named bug with its own test.

**Motion** is part of each page's definition of done, not a last pass: the table in the design README, on
`Motion.onboardingEnter`, `onboardingExit` and `onboardingTimings`. Parts arrive one after the other, leave one after the
other, reverse when going back; a new state on the same page morphs its picture. Every transition can be interrupted. Reduce
Motion only fades.

## New powers, each with its rule

All from the owner's "Yes, to all" on 23 December. Each lands with its `SECURITY.md` and rule-file lines in the same PR.

1. **Chat apps from the phone.** Today `reconnect_messaging_network` only signs back in and never installs a bridge. It may
   now also add one, on the phone's own tap in the walk (`isHisPhone`), through the existing `ensureBridgeAdded` under its
   lock. Renamed `connect_messaging_network`: "reconnect" would be false. The app and server update together; an older app
   gets the tool's refusal and says to update. Never app keys from the phone, never a working login replaced. Bridges are
   prepared from the moment chats are ticked, not at pairing: nobody gets six bridges they did not ask for.
2. **Telegram's registration.** Life's own `api_id` and `api_hash`, shipped with the build as a build value, not in the repo.
   Telegram shows them to be public in every client; the risk is Telegram limiting them. Existing own keys win. Only the
   owner can register; until then the rule above hides Telegram.
3. **Backup from the phone.** The phone lists the cloud folders the computer found, the person picks one, and the computer
   starts the backup. The key goes once to the paired phone over the Mac link, into iCloud Keychain (synchronizable), is read
   back, and only then `saidKeySaved()` runs. Refused: any other app, an agent, the web address. If saving fails, the key
   stays unsaved on the computer and its page still shows it. New in "What leaves the Mac": the key, end-to-end encrypted by
   Apple, off with "Keep it on my computer".
4. **One password.** Staying awake and unlocking are one macOS password prompt: one helper verb that installs both under one
   `administrator privileges` call, each reported apart, so one failing never hides the other. The code comparison of #4902
   stays.
5. **AI and Google sign-in on the phone.** The sign-in page opens on the phone; its last redirect goes to `localhost`, which a
   small listener in the app catches while the page is up, and hands to the computer over the Mac link. T3 already takes such
   a page (`finish-sign-in`, `callback`). Google: gog's own two-step sign-in. **Proof first**, with a made-up sign-in server
   and then once with a real account; if it fails for one, that one uses `FinishAtComputer` and nothing else changes. The page
   and its code are never logged or kept.
6. **A test notification**, through the push path real ones take, fixed words, on the phone's tap, to that phone alone.
7. **A fresh pairing code** on the computer when one runs out, while its page is open.

## Milestones

Each is one PR that lands alone and is useful alone.

- [ ] The walk · D01: `SetupWalk`, `SetupStage`, the arc, motion, and the pages that need no new power: pair, awake and unlock
  through `FinishAtComputer`, past, health, notifications, Google and answers through `FinishAtComputer`, place, pendant,
  plate, day. Backup through `FinishAtComputer`. Chats: what is started and can finish on the phone. Design folder and
  product doc land here.
- [ ] Hey Life · D02: the one flow, in the walk, the Pendant screen and Settings.
- [ ] Chats · D03: powers 1 and 2, and the number filled in.
- [ ] Fewer trips to the computer · D04: powers 3, 4, 6, 7.
- [ ] Sign in on the phone · D05: power 5, after its proof.
- [ ] Leftovers · D06: the `google` Mac step and the Mac window no longer ask to reconnect while offline; `readGoogle`'s
  offline mapping gets its test; the privacy link in the app; App Review's demo path (#1955) still reaches the thread.

D02 to D05 are independent after D01. The Mac builds one Swift thing at a time, so they run in order; D03 and D04's server
halves can be written beside.

## Checks

| Plausible failure | Check |
| --- | --- |
| Asks for what the computer knows | `SetupWalk` tests: one case per row of the table above, and `unknown` for each |
| An updated phone is sent through again | A stored record from today's build, begun and completed, decodes and shows no flow |
| Someone in the middle of today's flow updates | Stored record begun, not completed: resumes at the first missing page |
| Telegram offered when it can't work | Four cases: started, own keys, untouched without and with Life's registration |
| A read lands late and swaps the page in front | Flow machine test: a new list during a page changes only what is ahead |
| "Later" becomes "I don't need this" | Test: Later leaves the computer's step `needed`; skipping writes `setupSkipped`, Undo removes it |
| A pendant rule lost | Existing Capture tests untouched and passing; `OmiSetupTests` flow; the README's 18 states against `-fakePendant` |
| Two taps, a tap during motion, app killed mid-page | `OnboardingFlowMachineTests`, and the walk by hand in the simulator |
| The backup key lost between two places | Failure at each point: not sent, sent not saved, saved not confirmed, asked twice. The computer keeps it until confirmed |
| Another app or an agent uses a new power | One refused case per caller: agent, main session, paired app, phone over the web address where the Mac link is needed |
| Sign-in catches someone else's page | Listener: wrong state, wrong path, second request, page closed, port taken |
| Looks or moves unlike the design | Every page light and dark, large text and Reduce Motion, with recordings beside the prototype, seen by an independent visual reviewer |

Runs: Kit suites and touched server test files one at a time here; full suites on hosted CI at the PR. The app build and the
walk need a turn on the Mac. Before the pendant pages reach people: one real Omi, found, paired and synced by the owner, and
the update if a unit still needs it. Windows and a real account sign-in are named as unproven until someone runs them.

## Not in this plan

An Android twin (its thread reads this plan), an iPad or iPhone Duo layout of its own (the same column, wider), and any
change to what the pendant captures.
