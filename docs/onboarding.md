# Life onboarding master grid

Reference for changes to setup. Revision 2, 29 December 2026. Audited through `ebb4f8fc73`. Git keeps earlier grids.

| Fresh install | What the owner sees before leaving the computer |
| --- | --- |
| Mac host | Welcome → Mac access → Identity → AI → Pair |
| Windows host | Welcome with PC checks → Identity → AI → Pair |
| Pair now | A first phone continues setup. A Mac client connects without the phone questions. |
| Pair later | The computer offers AI, apps, backup and pairing. No phone means no second guided tour. |

Identity and AI share one progress step but ask two questions. The main reduction happened on 21 December.
The phone took over some work two days later. The order matters. A phone can ask how much history to read
before the owner has connected a single account or chosen the AI that can process it.

## What moved

The counts below describe entries in the Mac first-run list. Conditional pages can disappear, one page can
ask several questions, and system dialogs are extra. Use the commits to compare the same files at each change.

| Date in 2026 | Evidence | Computer | Phone |
| --- | --- | --- | --- |
| Dec 15–16 | `089da3752e` | 10 in order. Welcome, identity, AI, languages, sources, messaging, history, backup, pair, address. Windows filtered out messaging and address. | iPhone paired, then asked outstanding permissions in order. Notifications, pendant, location, microphone, Health where supported, then the finish. |
| Dec 20 | `7641f51a50`, `69a1d0de61` | Address preceded pairing. Agents was available separately. | Optional voice setup joined pendant setup. |
| Dec 21 | `2320971126`, `7ae7a80886`, `aad527ec3f`, `d86f571eec` | Full Disk Access moved early. Sleep joined identity. Automatic address setup moved pairing before the last five questions. Then languages, sources, messaging, history and backup all left first run. Five entries remained. | The later phone sequence did not yet exist. |
| Dec 23–24 | `ee690f88b9`, `789844ffc5`, `535d42f0c7`, `94a2102285`, `05a4d2845c` | Screen uses joined first run. Voice gained its own entry. Windows gained messaging. | iPhone switched to the day sequence. Backup, history, answers, Google and chats joined permissions. Phone backup, test notification and eligible sign-ins followed. Microphone lost its standalone stop. |
| Dec 25–26 | `a5df7efa4f`, `62818029d8`, `23314edce5`, `b14948fbd7`, `e1cf255f4f` | Restore gained a route. Seven entries by Dec 26. Welcome, permissions, screen, unlock, identity, AI, pair. | Android gained the day sequence. Both phones distinguish no pendant from undecided. |
| Dec 28 | `1d829b99d3`, `18f85b6549`, `b35c89d46c`, `78b7d50004`, `e33b29979a` | Computer call recording was removed. Screen and unlock became optional visits. Identity moved inside AI. Power left identity on both hosts. | The phone still derives night work from the saved sleep choice. |
| Dec 28–29 | `bf630ba12d`, `105f4beb09`, `6cb4180f6a`, `29b5efd20b`, `14b111493f`, `d4ff482bd9` | Separate Mac client pairing. Visible optional email, deferred AI, clearer pairing and return actions. | Recording privacy follows voice. A pendant reported on another device can count as paired. |

## Master grid

Use this table as the review record. H runs on the computer, P continues on a paired phone, L is available
later with no fixed order and R preserves retired stops. Numbers identify rows across revisions. Keep the
numbers when moving a row. A dash means no action in this step. The Mac column covers the host except
where marked client. A later entry describes a route, not a promise that every client has every control.

| Step | State | Mac | Windows | iPhone | Android | Origin or change | Skip, return or review |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H0 Install | Install | Drag Life to Applications | Run installer | Install for pairing | Install for pairing | Before setup | Mac 1.7.0 had no drag instruction. Windows has no drag step. |
| H1 Welcome (computer) | Guided | Mac readiness, reporting choice | Folder, startup registration, reporting choice | — | — | First on both | Registration does not prove a restart. |
| H1a Existing Life (move) | Conditional | Restore or start new. Recheck after access | Discover copies from Welcome | Recovery key if saved | Recovery key if saved | Added #5784 | Check for a copy before creating a second Life. Restore is separate from making a new backup. |
| H2 Access (permissions, full_disk_access) | Guided | Guided Settings visit, Login Items status, verify after reopen | No equivalent global grant | — | — | Early #4424, optional #6262 | Skip keeps Google, linked chats and backup available. Revisit for protected sources. |
| H3 Identity (inside ai) | Merged | Name, optional email, phone tucked away | Name, optional email, phone tucked away | — | — | Former you page #6262 | Edit before choosing AI. No sleep decision. |
| H4 Memory AI (ai) | Guided | Choose provider or defer | Choose provider or defer | Later in AI settings | Later in AI settings | Later added #6345 | Deferral creates local state and pauses AI processing. Choosing a provider can incur costs. |
| H5 Connection (address, reach) | Automatic | Automatic address, repair separately | Automatic address, repair separately | Needs reachable host | Needs reachable host | Former address page #4464 | Local setup and remote reach are separate. |
| H6 Pair (pair) | Guided | Display code or defer | Display code or defer | Scan or open pairing link | Scan or open pairing link | Moved earlier #4464 | Pair later leaves four actions on the host. Pairing alone proves neither AI nor backup. |
| H6a Mac client | Separate | Local connection or Mac pairing link | No equivalent client | — | — | Added #6206 | Catalyst uses a distinct grant. It does not start P1–P12. |
| H7 Pair later | Branch | Overview | Closing screen | — | — | #6345 / #6365 | AI, apps, backup and pairing. No automatic phone sequence. |
| P0 Intro | Guided | Host reports setup facts and integrations | Host reports setup facts and integrations | Begin or resume this computer | Begin or resume this computer | Day #5180 / #5528 | Skip completed, skipped and unreadable questions. Revisit newly open ones. |
| P1 Night work (awake, power) | Skipped by default | Sleep normally by default. Plugged-in and laptop lid choices later | Sleep normally by default | Usually skipped | Usually skipped | Left identity #6289 / #6292 | The finale can show it dim. Computer sleep remains available. |
| P2 Backup (backup) | Moved | iCloud Drive, OneDrive, Google Drive | OneDrive, Google Drive | Choose folder, retain key in Keychain | Choose folder, local Keystore | Left host #4470, phone #5203 | No folder or failed start leads to host. Keep a recoverable key. Verify first copy separately. |
| P3a Sources (sources, past) | Moved | Protected Mac stores need access | Eligible PC sources | Initial eligible choices if none active | Initial eligible choices if none active | Left host #4470 | Hidden or access-blocked sources drop out. Use Connect apps for the full selection. |
| P3b History (far, how_far_back) | Moved | Estimate before selecting range | Same, different preview below | Choose how far back | Choose how far back | Left host #4470 | Older history can cost AI usage. Choice is separate from processing. |
| P4 Answers (answers, agents) | Conditional | Agent accounts | Agent accounts | Eligible sign-in or host | Eligible sign-in or host | Agent accounts #3797 | Only appears when the service reports a need. Memory AI is separate. |
| P5 Sleep data (health) | Moved | — | — | Apple Health if available | Health Connect if available | Former access list | Permission request is distinct from receiving samples. |
| P6 Alerts (notifications) | Moved | — | — | Notifications, possible Focus request | Notification access | Former access list | Revisit system settings after denial. |
| P7 Mail and calendar (google) | Conditional | Google account through gog | Google account through gog | Sign in or finish on computer | Sign in or finish on computer | Phone OAuth #5239 | Skip or retry. Gmail, Calendar and Tasks do not need Mac disk access. |
| P8 Places (place, location) | Moved | — | — | Precise and background access | Fine and background access | Former access list | Partial access can require OS settings. |
| P9 Pendant (pendant) | Conditional | Receives recordings | Receives recordings | Choose device, Bluetooth, pair | Nearby devices, pair | Former access list | No pendant hides dependent questions. Later keeps the choice open. Check other devices first. |
| P10 Speech (langs, transcription, voice, owner_voice) | Conditional | Choose languages and local or cloud speech as available | Check build capability | With pendant, resolve speech then teach voice | With pendant, resolve speech then teach voice | Former langs #4470 | Cloud speech sends audio and may cost money. Without a pendant use speech settings or first voice use. |
| P10a Recording privacy (recording_privacy) | Conditional | Saves shared choice | Saves shared choice | Inside voice after teaching | Separate eligible page for local pendant | Added #6358 | Choose whose speech and whether to keep audio. Revisit recording privacy in Settings. |
| P11 Chats (chats, messaging) | Moved | Network setup and older imports | Same, import differs | Started connections first | Started connections first | Left host #4470, Windows #5154 | Finish eligible connections on phone, others on computer. One connected network can hide other offers. |
| P12 Finale | Guided | Supplies current status | Supplies current status | Review dim moments or open Life | Review dim moments or open Life | Replaced All set #5180 | Later skips a page this pass. If host data is missing, finish later resumes next launch. |
| P13 First conversation (plate, interview) | Moved | — | — | Thread asks what matters | Thread asks what matters | Thread instead of day page | Neither phone asks this as a separate day page. No assumption that AI can answer. |
| L1 Connect apps without a phone | Later | Apps, backup | Apps, backup | Computer setup | Computer setup | Sources → messaging → history when applicable. Backup is separate. | After Pair later, show one useful next action based on what is missing. |
| L2 Local data | Later | Local Apple stores | Satellite Photos only for Apple libraries | Data sources | Data sources | Mac Messages, Mail, Notes, calls, Screen Time and local Photos need disk access. Contacts and Reminders have their own conditions. Windows lacks the local Apple stores. | Explain unavailable sources at selection. Never repeat a blanket grant. |
| L3 Accounts and tasks | Later | Google or Apple services | Google | Connected apps, tasks | Connected apps, tasks | Google, calendar, task backend, Apple Reminders on Mac | At the first event or task, identify the account and destination. |
| L4 Messaging | Later | Link or Desktop history | Link or file import | Chats, filters, receipts | Chats, filters, receipts | WhatsApp, Telegram, Messenger, Instagram, LinkedIn, LINE. Older WhatsApp chats use Mac Desktop access or Windows export. | Separate historical import from live linking. Explain approval before the first send. |
| L5 Files and imports | Later | Imports and repositories | Imports and repositories | Share to Life | Share to Life | Existing chat exports, assistant history, repository sources | Offer import when adding an account. Show what was included and what failed. |
| L6 Screen (computer_screen) | Later | Screen access | Screen and OCR | Screen and clipboard | Screen and clipboard | Find screen words or allow phone control. Mac recording and control permissions, Windows OCR availability | Ask per use. Repair an enabled use after restore. |
| L7 Power and unlock (unlock) | Later | Sleep and unlock helper | Sleep only | Sleep, Mac unlock | Sleep, Mac unlock | Mac plugged-in wake without admin. Optional laptop lid approval. Windows sleep settings | At first remote use, explain local versus remote approval. Keep separate from identity. |
| L8 More devices | Later | Move or add Mac | Move or pair | Linked devices | Linked devices | Move host, attach satellite Mac or pair another client | Distinguish replacing the host from adding a device. |
| L9 AI and spend | Later | AI accounts | AI accounts | Models and limits | Models and limits | Memory provider, agent accounts, backup accounts | Before paid processing explain cost, what is paused and how to resume. |
| L10 Agents and automation | Later | Agent accounts | Agent accounts | Automation and activity | Automation and activity | Service, accounts, workspace and project access | At first delegated task, show what needs approval and where to stop work. |
| L11 Memory and search | Later | Client search | Host indexing | Search and corrections | Search and corrections | Indexing and imported history | First useful result, or explain an empty search. Teach correction and deletion there. |
| L12 Personal context | Later | Identity and client settings | Identity | Interview and About you | Interview and About you | Owner details, projects and sources | Ask for one useful goal in context. Keep personal details optional. |
| L13 Voice without hardware | Later | Speech settings | Speech settings | Dictation and voice | Dictation and voice | Speech settings, voice identification | First recording. Explain retention before saving and how to change it. |
| L14 Alerts and wearables | Later | Reminder timing | Reminder timing | Siri, Apple Watch | Wear OS | Reminders and timing | First reminder or watch connection. Explain lock screen visibility. |
| L15 Extensions and sharing | Later | Plugin and page hosting | Plugin and page hosting | Sharing and access | Sharing and access | Plugins, connected assistants, published pages | On installation or sharing, explain scope and revocation before granting access. |
| L16 Reporting and repair | Later | Overview and diagnostics | Tray and diagnostics | Privacy and setup | Privacy and setup | Overview, reporting, logs, updates and backup status | Show the last successful operation. Separate a saved choice from verified success. |
| R1 Separate About you | Merged | Inside AI | Inside AI | — | — | #6262 / #6292 | Still a visible identity decision. |
| R2 Always on at identity | Moved | Computer sleep | Computer sleep | Computer sleep | Computer sleep | #6289 / #6292 | Do not imply silence was refusal. |
| R3 Standalone disk access | Merged | Permissions | — | — | — | #6063 | Retain early guided access. |
| R4 Computer screen on first run | Moved | Optional visit | Optional visit | Control settings | Control settings | #6262 | Repair existing uses only. |
| R5 Unlock on first run | Moved | Optional visit | — | Mac unlock | Mac unlock | #6262 / #6289 | Keep approval separate. |
| R6 Remember computer calls | Removed | Removed | Removed | — | — | #6205 | Remove residual promises. Call history is separate. |
| R7 Computer microphone for calls | Removed | Removed | Removed | — | — | #6205 | Do not restore the request. |
| R8 Phone microphone checklist | Moved | — | — | First use | First use | iPhone #5180 | Reconcile Settings status. |
| R9 All set | Replaced | — | — | Day finale | Day finale | #5180 / #5528 | Review unfinished choices there. |
| R10 Standalone languages | Moved | Speech settings | Speech settings | Voice handoff | Voice handoff | #4470 | Keep a route without a pendant. |
| R11 Address question | Automatic | Reach settings | Reach settings | Connection | Connection | #4464 | Explain only when blocked. |

## Proposed sequence for review

Keep the initial host flow short. These are proposals. No runtime change is implied by a row.

1. Make deferred states accurate first (H4, P3b, P4, L9). Separate deferred, unavailable and broken.
   Return one optional Memory AI action. Test both hosts against each phone with AI deferred and enabled.
2. Connect one usable source before estimating history (P3, P7, P11, L1). If nothing is connected,
   offer Google, chats or local data and an exit. Show the same counts on both computers. Test a
   Google-only owner, a chat-only owner and a Mac with access declined. Never start a backfill on a skip.
3. Preserve consent (P5–P10a, R8). Give both phones the same pre-prompt exit and a way back to
   recording privacy. Test denial, partial access, no pendant and restart halfway through.
4. Close the desktop-only gap (H7, L1–L16). Use existing Overview and closing actions to lead to
   one first result. Explain sleep before the first overnight task. Introduce controls at first use.
   Test both deferrals together, a later pairing and a Mac client without a phone.

## Gaps to close in order

| Priority and path to reproduce | What the code does | Acceptance check |
| --- | --- | --- |
| 1. Defer AI, then pair either phone | The AI integration returns off with no requirements. The setup list converts that to unknown. Answers checks agents, which a fresh deferral leaves off. The provider label can read “Not set up” inside a sentence. | Offer one optional route to Memory AI on the phone and in Settings. Keep the deferral. No provider call or promise of overnight work until ready. |
| 2. Pair before connecting accounts, especially on Windows or after skipping Mac access | Past precedes Google and Chats. Its picker excludes sources missing disk access and appears only if none are active. A date can precede useful input. | Offer a first usable source before estimating history. With none, explain what will wait. Preserve access refusal. |
| 3. Decline phone permissions before an OS sheet | Android offers Not now. On iPhone the normal unasked Health, notification and location screens hide Later and lead into the OS request. | Offer a pre-prompt exit on both. Test partial, denied and unavailable states without asking again. |
| 4. Skip recording privacy, then return | Android tracks a separate moment. iPhone leaves the nested choice as next, with no independent finale item. | Expose the saved choice or unfinished decision on both phones after a restart. |
| 5. Finish without microphone use | iPhone Settings counts an unasked microphone as missing though the day has no dedicated microphone step. | Ask at first use and distinguish unused from broken. |
| 6. Start with default sleep | Both hosts write false. Power becomes skipped, otherwise done. Neither state opens Night work automatically. | Keep normal sleep. At first background task explain why work may pause and offer Computer sleep. |
| 7. Connect only messaging, then view history | Mac includes held chats in the preview. Windows filters to the sources group. | Show the same eligible counts on both without changing the chosen range. |
| 8. Try Google on an unconfigured build | A failed sign-in can leave Connect Google offered again. This says nothing about release credentials. | Distinguish absent configuration from cancellation. Offer skip for the former and retry for the latter. |
| 9. Choose screen access | The shared setup description still mentions catching calls after computer call capture was removed. | Describe only supported uses. Verify both screen paths. |
| 10. Defer pairing or use Catalyst alone | The phone sequence never runs. Host shortcuts cover accounts, backup and pairing but provide no guided first result. | Test with no phone and no AI. Show what already works, how to add a source and where to resume. |

## Evidence and maintenance

The [desktop catalog](../apps/server/src/wire/settings/mac-step-catalog.ts) defines pages.
[Mac navigation](../apps/mac/Sources/LifeAppCore/Setup.swift) and [Windows navigation](../apps/server/src/host/windows/setup/setup-state.js)
filter them. The [setup facts](../apps/server/src/wire/settings/setup-step-catalog.ts) are a different list.
Compare [initial choices](../apps/server/src/host/setup/init.ts), [integrations](../apps/server/src/host/integrations/integrations.ts)
and [reported status](../apps/server/src/host/status/setup-steps.ts) before counting a page as reachable.

Check [iPhone order](../apps/ios/LifeWire/Sources/LifeWire/SetupPage.swift), [eligibility](../apps/ios/Kit/Sources/LifeOnboarding/SetupWalk.swift),
[entry](../apps/ios/Life/Settings/PairingCard.swift), [permission controls](../apps/ios/Life/Onboarding/Day/DayPhonePages.swift),
[microphone status](../apps/ios/Kit/Sources/LifeOnboarding/PhonePermission.swift) and [privacy](../apps/ios/Life/Onboarding/Day/VoiceAndChatsPages.swift)
against [Android order](../apps/android/app/src/main/kotlin/com/ericedouard/life/onboarding/SetupPage.kt),
[eligibility](../apps/android/app/src/main/kotlin/com/ericedouard/life/onboarding/SetupWalk.kt)
and [entry](../apps/android/app/src/main/kotlin/com/ericedouard/life/onboarding/SetupScreen.kt).
Compare [Mac history](../apps/mac/Sources/LifeAppCore/SetupFar.swift) with [Windows history](../apps/server/src/host/windows/setup/setup-steps.js).

The signed Mac 1.7.0 walkthrough reached sign-in with one Settings trip and one password prompt.
The [installed Windows run](https://github.com/eric-edouard/life/actions/runs/52398733568) used synthetic inputs.
Neither proves a paired phone, a failed OS reopen, a real account connection or a recoverable backup.
The phone findings above come from source inspection.

For each change to setup or a new capability, update the affected row with its first entry, prerequisite,
decline path and return route. Append the date and commit to the history when a decision moves. Check
both hosts with AI now and later, paired and unpaired, then each phone with access refused, without a
pendant and with one elsewhere. Include interrupted setup and restore. The [existing gate](../scripts/gates/setup-pages.test.ts)
checks desktop pages, not this cross-device journey.
