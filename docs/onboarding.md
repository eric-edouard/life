# Onboarding across Life

Reference for changes to setup. Revision 1, 29 December 2026. Audited through `ebb4f8fc73`. Git keeps earlier grids.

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

## Current grid

Read down each branch. H is the host, P the paired phone and L a later visit with no fixed order.
The two phone columns describe the same first pairing with either host. A dash means no action on that device.
Codes in parentheses identify the corresponding pages or setup facts.

| Order and purpose | Mac host | Windows host | iPhone | Android | If left or unavailable |
| --- | --- | --- | --- | --- | --- |
| H0 Install | Drag Life to Applications | Run installer | Install for pairing | Install for pairing | Mac 1.7.0 had no drag instruction. Windows has no drag step. |
| H1 Welcome (computer) | Mac readiness, reporting choice | Folder, startup registration, reporting choice | — | — | Registration does not prove a restart. |
| H1a Existing Life (move) | Restore or start new. Recheck after access | Discover copies from Welcome | Recovery key if saved | Recovery key if saved | Check for a copy before creating a second Life. Restore is separate from making a new backup. |
| H2 Access (permissions, full_disk_access) | Guided Settings visit, Login Items status, verify after reopen | No equivalent global grant | — | — | Skip keeps Google, linked chats and backup available. Revisit for protected sources. |
| H3 Identity (inside ai) | Name, optional email, phone tucked away | Same | — | — | Edit before choosing AI. No sleep decision. |
| H4 Memory AI (ai) | Choose provider or defer | Same | Later in AI settings | Same | Deferral creates local state and pauses AI processing. Choosing a provider can incur costs. |
| H5 Connection (address, reach) | Automatic address, repair separately | Same | Needs reachable host | Same | Local setup and remote reach are separate. |
| H6 Pair (pair) | Display code or defer | Same | Scan or open pairing link | Same | Pair later leaves four actions on the host. Pairing alone proves neither AI nor backup. |
| H6a Mac client | Local connection or Mac pairing link | No equivalent client | — | — | Catalyst uses a distinct grant. It does not start P1–P12. |
| P0 Intro | Host reports setup facts and integrations | Same | Begin or resume this computer | Same | Skip completed, skipped and unreadable questions. Revisit newly open ones. |
| P1 Night work (awake, power) | Sleep normally by default. Plugged-in and laptop lid choices later | Sleep normally by default | Usually skipped | Same | The finale can show it dim. Computer sleep remains available. |
| P2 Backup (backup) | iCloud Drive, OneDrive, Google Drive | OneDrive, Google Drive | Choose folder, retain key in Keychain | Choose folder, local Keystore | No folder or failed start leads to host. Keep a recoverable key. Verify first copy separately. |
| P3a Sources (sources, past) | Protected Mac stores need access | Eligible PC sources | Initial eligible choices if none active | Same | Hidden or access-blocked sources drop out. Use Connect apps for the full selection. |
| P3b History (far, how_far_back) | Estimate before selecting range | Same, different preview below | Choose how far back | Same | Older history can cost AI usage. Choice is separate from processing. |
| P4 Answers (answers, agents) | Agent accounts | Same | Eligible sign-in or host | Same | Only appears when the service reports a need. Memory AI is separate. |
| P5 Sleep data (health) | — | — | Apple Health if available | Health Connect if available | Permission request is distinct from receiving samples. |
| P6 Alerts (notifications) | — | — | Notifications, possible Focus request | Notification access | Revisit system settings after denial. |
| P7 Mail and calendar (google) | Google account through gog | Same | Sign in or finish on computer | Same | Skip or retry. Gmail, Calendar and Tasks do not need Mac disk access. |
| P8 Places (place, location) | — | — | Precise and background access | Fine and background access | Partial access can require OS settings. |
| P9 Pendant (pendant) | Receives recordings | Same | Choose device, Bluetooth, pair | Nearby devices, pair | No pendant hides dependent questions. Later keeps the choice open. Check other devices first. |
| P10 Speech (langs, transcription, voice, owner_voice) | Choose languages and local or cloud speech as available | Check build capability | With pendant, resolve speech then teach voice | Same | Cloud speech sends audio and may cost money. Without a pendant use speech settings or first voice use. |
| P10a Recording privacy (recording_privacy) | Saves shared choice | Same | Inside voice after teaching | Separate eligible page for local pendant | Choose whose speech and whether to keep audio. Revisit recording privacy in Settings. |
| P11 Chats (chats, messaging) | Network setup and older imports | Same, import differs | Started connections first | Same | Finish eligible connections on phone, others on computer. One connected network can hide other offers. |
| P12 Finale | Supplies current status | Same | Review dim moments or open Life | Same | Later skips a page this pass. If host data is missing, finish later resumes next launch. |
| P13 First conversation (plate, interview) | — | — | Thread asks what matters | Same | Neither phone asks this as a separate day page. No assumption that AI can answer. |

## After skipping or finishing

These are entry points, not another required sequence. The last column proposes the first useful moment to
explain each capability. Verify individual device support before offering an action. The Mac app shares Apple
settings, while the Mac host owns local permissions. Windows has a tray and browser setup.

| Area | Host route or dependency | Phone or client route | Useful introduction |
| --- | --- | --- | --- |
| L1 Connect apps without a phone | Sources → messaging → history when applicable. Backup is separate. | Computer setup and connected apps | After Pair later, show one useful next action based on what is missing. |
| L2 Local data | Mac Messages, Mail, Notes, calls, Screen Time and local Photos need disk access. Contacts and Reminders have their own conditions. Windows lacks the local Apple stores. | Data sources | Explain unavailable sources at selection. Never repeat a blanket grant. |
| L3 Accounts and tasks | Google, calendar, task backend, Apple Reminders on Mac | Connected apps, to-do list | At the first event or task, identify the account and destination. |
| L4 Messaging | WhatsApp, Telegram, Messenger, Instagram, LinkedIn, LINE. Older WhatsApp chats use Mac Desktop access or Windows export. | Chats, messaging networks, filters, receipts, drafts | Separate historical import from live linking. Explain approval before the first send. |
| L5 Files and imports | Existing chat exports, assistant history, repository sources | Data sources, sharing into Life | Offer import when adding an account. Show what was included and what failed. |
| L6 Screen (computer_screen) | Find screen words or allow phone control. Mac recording and control permissions, Windows OCR availability | Computer screen and clipboard | Ask per use. Repair an enabled use after restore. |
| L7 Power and unlock (unlock) | Mac plugged-in wake without admin. Optional laptop lid approval. Windows sleep settings | Computer sleep. Mac unlock and administrator approval need the paired phone | At first remote use, explain local versus remote approval. Keep separate from identity. |
| L8 More devices | Move host, attach satellite Mac or pair another client | Connection, linked devices and revocation | Distinguish replacing the host from adding a device. |
| L9 AI and spend | Memory provider, agent accounts, backup accounts | AI usage, models and limits | Before paid processing explain cost, what is paused and how to resume. |
| L10 Agents and automation | Service, accounts, workspace and project access | Agents, automation, activity and approvals | At first delegated task, show what needs approval and where to stop work. |
| L11 Memory and search | Indexing and imported history | Search, people, matters, corrections, hidden items | First useful result, or explain an empty search. Teach correction and deletion there. |
| L12 Personal context | Owner details, projects and sources | Interview, About you, writing preferences | Ask for one useful goal in context. Keep personal details optional. |
| L13 Voice without hardware | Speech settings, voice identification | Dictation, microphone, voice recognition, speakers | First recording. Explain retention before saving and how to change it. |
| L14 Alerts and wearables | Reminders and timing | Notification wording, alarms, Apple Watch or Wear OS, Siri on iPhone | First reminder or watch connection. Explain lock screen visibility. |
| L15 Extensions and sharing | Plugins, connected assistants, published pages | Plugin settings, shared access, saved logins where supported | On installation or sharing, explain scope and revocation before granting access. |
| L16 Reporting and repair | Overview, reporting, logs, updates and backup status | Diagnostics, privacy, setup leftovers | Show the last successful operation. Separate a saved choice from verified success. |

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
