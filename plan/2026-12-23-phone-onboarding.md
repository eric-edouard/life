# Phone setup as a day with Life, and the whole Hey Life setup [IMPLEMENTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/phone-onboarding
Design: `docs/design/2026-12-23-phone-onboarding/` (125 states; picked by the owner on 23 December)
Needs: nothing open (#4902 and #4907 landed)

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
messaging, how far back, backup, address and agents are **not** in it; they open afterwards, so they may or may
not have been done when the phone pairs. Nothing records a "Skip" there. So the phone never guesses from which
computer's setup ran: it reads what is true now.

| Known on the computer | Read from | What the phone does |
| --- | --- | --- |
| Full Disk Access | `setupSteps.full_disk_access` | No page. Needed only if it was taken away: shown under the finale |
| Name, email, phone number | `truth/` | Never asked. The computer puts the number in the sign-in's own field, still editable |
| Awake at night (asked on "you"; chosen in `host.neverSleep`) | `power` | Done or chosen off: that half of the page is gone. Both halves done: no page |
| Memory AI | `ai` | Never asked again |
| AI for answers | `agents` | Page only when no agent account exists (a DeepSeek pick alone) |
| The computer's screen | `computer_screen` | Not in the walk |
| Google signed in | `google` | Page gone. Signed out since: "Sign in again". Offline or unread: no page |
| iMessage, Notes, Mail and the rest | `read_integrations`, `source:*` | See "What Life reads" below |
| How far back | `how_far_back` | Picked: page gone |
| Backup set up, or turned off | `backup` | Gone in both cases |
| Messaging apps | one state each, below | See the next table |
| No pendant (another phone said so) | `pendant` skipped | No pendant page |
| Pendant paired to another phone | `pendant` done, none on this phone | The page is offered, with Later: on a new iPhone the pendant would otherwise stop being heard, with nothing saying so |
| Voice known, speech into words | `owner_voice`, `transcription`, now listed without a pendant too | Hey Life starts at the first thing missing |
| Away from home | `reach` | Not in the walk: Settings' card offers it. A phone far from the computer is told why there |

`unknown` never makes a page for something the computer owns: a failed read must not ask a person to redo a thing. The
list is read again at each page change and when the app comes forward, so a thing finished at the computer meanwhile
disappears ahead. The page in front never changes under a person's finger; it turns to done.

**Messaging: one state per app, worked out on the computer.** Today's flags overlap (a WhatsApp added but never linked reads
`off`; an app without keys reads `needsSignIn`), so the phone must not combine them. `read_integrations` gains `setup` on
each `network:*` row:

| `setup` | When | On the phone |
| --- | --- | --- |
| `connected` | Linked, on | Lit, never offered |
| `finish` | Added at the computer, not linked, its keys in place | Already ticked, first: "Finish Telegram" |
| `sign_in_again` | It was linked and the app signed it out | Already ticked, first: "Sign in again" |
| `unknown` | Its check failed | Shown quiet, not asked |
| `needs_keys` | Added, its own keys missing | "Finish at your computer". Once Life's registration ships this state is gone |
| `off` | It was linked, and the person turned it off | Unticked, never pushed |
| `offered` | Never touched, and Life can add it here | Offered, unticked |
| absent | Never touched and it can't work: Telegram without keys or Life's registration, bridges on Windows | Not shown |

On Windows only WhatsApp exists, as a linked device: its page opens Sources at the computer by a step of its own (`whatsapp`, not `google`, which would mark Google as waiting), and turns
to done when `connected` arrives.

**What Life reads.** The first pass grants Full Disk Access but turns no source on: `init` seeds only told-life, Life's own
and voice, and the Sources page comes later or never. A person could finish both setups while Life reads nothing. The Past
page therefore first shows what the computer can read, each `source:*` that is available and still off, ticked, in one
picture, then how far back. One tap turns the ticked ones on (`change_setting` `sources`, his tap) and only then prices the
range. Nothing is on before that tap. Sources already chosen at the computer show lit. iMessage in Chats is lit from its
real state, never by assumption. If the range is already picked but no source is on, the page stays, with the first half.

The button is the "Are you sure?": its page names the AI that will read them, and the call carries `confirmed` and rereads
the setting first, so a source just added at the computer is kept. "Available" is the row's own permission granted and not
`isHiddenInSetup`; "none on" means no `source:*` row on, since told-life and the agent's own always are.

"How far back" is done only when picked. People from before the question get one offer they can skip, in Settings; any rule
on the age of the memory would take the offer away from someone who said Later. Prices wait: a source just turned on, with its
permission and its store but no first copy yet, counts as still counting, or a range would be approved at $0.

**The computer lets go.** On pairing, the Mac and Windows windows jump to their own voice page today (`watchPhone`), while the
phone starts its walk. Both stop doing that and end on "Go on with your iPhone"; the voice page still opens when asked for.

## Shape

**One rule decides the pages.** `SetupWalk` in Kit (pure, tested without a phone) takes the computer's steps, the messaging
apps, what iPhone says of its own permissions, and what was left in this walk. It returns the ordered pages, each with its
entry state. Order: pair, awake, backup, past, answers, health, notifications, Google, place, pendant, voice,
chats, plate, day. It keeps no copy of the computer's state.

**What the phone keeps** is today's `Onboarding` record. New optional fields: `later` (step ids), `at` (the last step) and
`computer`: the computer's public key from its pairing link (`LifeEndpoint.macLink.mac`), its origin only when there is none.
An origin alone changes when the web address is set up, and two new computers share the loopback one. A finished phone
fills it in at launch while still paired. `skippedAccesses` of someone in the middle reads as Later, `hasNoPendant` as no pendant.

| Phone | What happens |
| --- | --- |
| First pairing | The walk |
| In the middle, app updated or killed | Goes on at the first missing page |
| Finished before the update | Never again |
| Pairing lost or revoked, same computer | Never again. `begin()` no longer clears `hasCompletedFlow` by itself |
| Finished, now a different computer | The walk, `later` and `at` cleared. An old record without `computer` counts as the same one |
| Second or new phone | The walk, which holds only what is still missing: mostly this phone's own permissions |

A permission left on this phone is kept on this phone. `setupSkipped`, which every phone shares, is only for the computer's
own steps.

**Three answers, not one.** The list not read yet, or unreadable: the walk opens on the phone's own pages, reads again, and
**cannot end**; its last page says the computer is out of reach and goes on by itself. Read, but without the field: an older
computer, so the phone's own pages are the walk. Read: the full walk.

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
   now also add one, on the phone's own tap (`isHisPhone`), through the existing `ensureBridgeAdded` under its lock, with
   its stages reported. The tool keeps its name: phone and computer update at different times. Never app keys from the
   phone, never a working login replaced. A bridge is prepared once its app is ticked: nobody gets six they did not ask for.
2. **Telegram's registration.** Life's own `api_id` and `api_hash`, shipped with the build as a build value, not in the repo.
   Telegram shows them to be public in every client; the risk is Telegram limiting them. Existing own keys win. Only the
   owner can register; until then the rule above hides Telegram.
3. **Backup from the phone.** The phone lists the cloud folders the computer found, the person picks one, and the computer
   starts the backup. The key goes once to the paired phone over the Mac link, into iCloud Keychain (synchronizable), is read
   back, and only then `saidKeySaved()` runs. The page says where it is without overclaiming: "on this iPhone, and in
   iCloud Keychain if you use it". **Show backup key**, behind Face ID, sits in the Backup page and on the first pairing
   page, so it works when the computer is dead. A lost reply is asked again and returns the same unsaved key; `startBackup`
   itself never runs twice. Refused: any other app, an agent, the web address. If saving fails, the key
   stays unsaved on the computer and its page still shows it. New in "What leaves the Mac": the key, end-to-end encrypted by
   Apple, off with "Keep it on my computer".
4. **One password.** Cut: unlocking no longer needs the computer (#4949 paused it; the owner then chose that the iPhone keeps
   the password behind Face ID), so staying awake is the only prompt left. Whether setup offers the new Unlock is decided
   once it ships.
5. **AI and Google sign-in on the phone.** The sign-in page opens on the phone; its last redirect goes to `localhost`, which a
   small listener in the app catches while the page is up, and hands to the computer over the Mac link. T3 already takes such
   a page (`finish-sign-in`, `callback`). Google: gog's own two-step sign-in. **Proof first**, with a made-up sign-in server
   and then once with a real account; if it fails for one, that one uses `FinishAtComputer` and nothing else changes. The page
   and its code are never logged or kept. `acts-and-sends.md` says browser sign-ins are Mac steps: this is its named exception.
6. **A test notification**, through the push path real ones take, fixed words, on the phone's tap, to that phone alone.
Cut: renewing the pairing code by itself. Its code expires on purpose, so it never sits on an unattended screen; the
one-tap renewal stays.

## Milestones

Each is one PR that lands alone.

- [x] The facts · D00 (#4930, `20328610fc`): on the computer, `setup` per messaging app, the two voice steps always listed, the how-far-back rule and
  its prices; in Kit, `setupSteps` decoded, `SetupWalk` and the record, all tested. Changes no screen.
- [x] The walk · D01 (#5180, `535d42f0c7`): the arc, motion, and the pages that need no new
  power. What is done at the computer (awake, backup, answers, Google, speech into words) opens there through #4902's
  stages. Voice opens today's voice page, a messaging app its own sign-in or its step at the computer. The computers let
  go. Product doc lands here. Decided while building: no microphone page (iPhone asks when it is first used); no plate
  page, since the thread asks the interview right after; a scanned code pairs at once on a phone without Life, a link from
  elsewhere is confirmed; an unanswering computer sets the walk aside until the next launch, never ends it.
- [x] Hey Life · D02 (branch `t3/hey-life-one-flow`; a real pendant and microphone still to try): the one flow, in the walk, the Pendant screen
  and Settings. Decided while building: the page never waits for "was it you", since the computer says so a minute or
  more later; "Ready" turns into "It's you" or "Life wasn't sure" when its count moves.
- [x] Chats · D03 (branch `t3/telegram-for-everybody`): power 1's computer half landed (#4971, `d000fbf56d`); power 2 and the
  number filled in are here. Left: the owner registers Life with Telegram, then the secret `LIFE_TELEGRAM_APP_JSON`.
- [x] Fewer trips to the computer · D04 (branch `t3/backup-from-phone`): powers 3 and 6. Decided while building: the test
  notification goes to every phone this person paired, by itself once notifications are allowed.
- [x] Sign in on the phone · D05 (branch `t3/sign-in-on-the-phone`; no real account or real iPhone yet): power 5.
  Decided while building: the computer replays the caught redirect to whatever waits for it, for every AI provider, so
  the code never passes through T3's calls; a device code, a pasted code or a key stays on the computer; memory's own AI
  stays there too, since it signs in apart from the agent accounts; the Google address is a field, filled in; the sheet is
  `ASWebAuthenticationSession`. Seen in the simulator against a made-up page and computer: its `http://127.0.0.1`
  redirect reaches the phone's listener.
- [x] Leftovers · D06: the `google` Mac step and the Mac window no longer ask to reconnect while offline; `readGoogle`'s
  offline mapping gets its test; the privacy link in the app; App Review's demo path (#1955) still reaches the thread.
  Decided while building: an account Google couldn't be asked about reads "not checked", not waiting on anyone; the
  privacy link sits in Settings → Privacy; a phone with no Life yet still has no Paste button, so App Review opens its
  pairing link (from Safari, say) rather than pasting it in the app.

D02 to D05 are independent after D01. The Mac builds one Swift thing at a time, so they run in order; D03 and D04's server
halves can be written beside.

## Checks

| Plausible failure | Check |
| --- | --- |
| Asks for what the computer knows | `SetupWalk` tests: one case per row of the table above, and `unknown` for each |
| An updated phone is sent through again | A stored record from today's build, begun and completed, decodes and shows no flow |
| Someone in the middle of today's flow updates | Stored record begun, not completed: resumes at the first missing page |
| A messaging app in the wrong state | One server test per `setup` row, for WhatsApp (own archive) and for Telegram, each without and with Life's registration; Windows |
| Both setups done and Life reads nothing | On a made-up fresh install: after the Past page the ticked sources are on, and none before the tap |
| Units hide How far back | A memory with units of any age and no pick is `needed` |
| The walk ends on an unread list | Walk tests: unread, unreadable, absent and empty lists; only the last two may end |
| Re-pairing replays setup | One test per row of the phone table; same key with a new origin: no walk; same origin with a new key: the walk |
| A range priced at nothing | iMessage just on, no first copy yet: no prices, "counting". One without its permission doesn't hold it up |
| Voice asked twice, or never | No pendant with a known voice, no pendant without speech, and both windows after pairing |
| A read lands late and swaps the page in front | Flow machine test: a new list during a page changes only what is ahead |
| "Later" becomes "I don't need this" | Test: Later leaves the computer's step `needed`; skipping writes `setupSkipped`, Undo removes it |
| A pendant rule lost | Existing Capture tests untouched and passing; `OmiSetupTests` flow; the README's 18 states against `-fakePendant` |
| Two taps, a tap during motion, app killed mid-page | `OnboardingFlowMachineTests`, and the walk by hand in the simulator |
| The backup key lost between two places | Failure at each point: not sent, sent not saved, saved not confirmed, asked twice. Shown again with no computer paired. The computer keeps it until confirmed |
| Another app or an agent uses a new power | One refused case per caller: agent, main session, paired app, phone over the web address where the Mac link is needed |
| Sign-in catches someone else's page | Listener: wrong state, wrong path, second request, page closed, port taken |
| Looks or moves unlike the design | Every page light and dark, large text and Reduce Motion, with recordings beside the prototype, seen by an independent visual reviewer |

Runs: Kit suites and touched server test files one at a time here; full suites on hosted CI at the PR. The app build and the
walk need a turn on the Mac. Before the pendant pages reach people: one real Omi, found, paired and synced by the owner, and
the update if a unit still needs it. Windows and a real account sign-in are named as unproven until someone runs them.

## Not in this plan

An Android twin (its thread reads this plan), an iPad or iPhone Duo layout of its own (the same column, wider), and any
change to what the pendant captures.

## Reviews

Independent plan review on `552406cb26`: 11 blockers, folded in. Recheck on `9334db7716`: 8 resolved, 3 small ones left (the
computer's identity, the week rule, prices at zero), folded in with the reviewer's own fixes.
