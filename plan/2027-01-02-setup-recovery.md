# Help people finish setup from the task they started [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/setup-guidance-audit
PRs: #6989, #6990

## Outcome

When a specific missing prerequisite stops an action, name it, take the person to the step they can complete and bring them back to the same work. A refusal ends that attempt. Never equate a failed check, outage, unsupported feature or ambiguous result with a missing permission.

## Decisions

1. Use the existing setup steps, settings links, system permission requests and card navigation. Keep the action in place. Preserve input and the identity of the original request. No new queue, stored preference, global prompt or permission. Keep the same behavior on iPhone and Android and use the shared Mac client path where supported. Where allowed, extensions hand off to the containing app. Otherwise preserve the item and name the step there.
2. Select the typed remedy when health decides the cause. Carry the same `fixAt` or `openStep` to the integration read and the full turn's computer facts. Describe available actions to the model and leave relevance to it. Do not select by matching error text. Keep unavailable reads explicit. Expose no credential, raw error or new write capability.
3. Offer the step on the blocked action. On return check the prerequisite again and reconcile the same live request and account. Continue a safe pending operation once. A changed or expired request, cancellation, denial, navigation away or unverified result stops continuation. Keep the original confirmation for credentials, sends, spending, unlocking and other consequential acts. Never replay a possibly completed act or infer consent from returning. No prompt loop on foreground or timer.
4. Land independent fixes as ready. Prefer broadly shared blockers, then narrower ones. Use existing capability reporting for mixed app versions. Where the other end lacks a capability, direct the update to the right device only on evidence. Leave a readable fallback for older clients. Keep existing ownership of Unlock and moved phones, onboarding, browser handoff, dictation and updater work. No changes to release holds or live permissions.

## After independent review

The first proposal lost evidence by considering requirements alone. Keep the cause from the probe, including failed Google account reads, the particular grant missing from one account, a deferred AI choice, and a speech setup result. Preserve the existing priority of absent stores over permissions and of a rejected key over a missing balance.

| Evidence | Route |
| --- | --- |
| Failed or unknown account, sign-in or balance probe | Say the check was inconclusive. No sign-in, install or purchase advice. Carry the unknown into the agent context. |
| Sign-in missing or revoked, one Google grant missing | Google accounts. AI installation, key or sign-in needs use the AI setup step. Verified zero balance leads to the relevant account. Never pay. |
| Deferred AI or speech explicitly missing | Provide the relevant setup step when asked about that capability. No background reminder for an off choice. |
| Network offered and addable, unfinished or signed out and reconnectable | Use the phone's network page. Keep the common list link where older clients cannot open a named network. A link only navigates. |
| Network requires keys or setup only the computer offers | Use its available network setup step. No phone sign-in offer. |
| Missing Full Disk Access with applicable store | Open the specific permission on a supporting host. |
| Absent store, missing import, disabled or healthy source, optional key, unpaired optional device | No generic sign-in or permission request. Name a missing library or import only when relevant. |
| Offline, bridge or archive failing, unknown network, silent phone, payment sync error | No setup action. Keep the actual failure or unknown. |

A full turn checks connections alongside screen and permissions, within the same one-second limit. A late answer belongs only to that turn. Agent reads bypass the setup window’s cached checks of the engine, voice, bridges and local access. Google account checks follow the consent revision. An unavailable check carries no setup advice.

| What was pending | Return behavior |
| --- | --- |
| Repeatable local view, scan or read, same live screen and request | Recheck and continue once. |
| Microphone, camera recording or dictation | Keep input, ready for a tap. Do not start recording on foreground. |
| Send, purchase, credential, administrator or unlock | Return to the same valid card and require its explicit confirmation. Unlock retains its own biometric check. |
| Already attempted, outcome uncertain | Reconcile the outcome. Never resubmit. |
| Process died, request changed, screen left, declined or still blocked | No automatic action. Restore only input already saved by the app. |

## Consequential actions found in the audit

The original rule still applies. Repairing access never authorizes or proves an action. These callers need additional checks on that rule. Test each input below with controlled replies and no external effects.

| Caller | Evidence and result |
| --- | --- |
| Gmail lookup before submission | A confirmed missing token for this account, refused grant or missing scope can offer the existing Google sign-in step for the draft’s exact sending address. A cached healthy list or missing send scope must not hide that action. Test both with the draft preserved and a fresh Send required after return. Sign-in alone cannot verify the send scope. Timeouts, disk errors, unrelated permission failures and network errors are lookup failures. The message has not been submitted. |
| Gmail submission | An absent executable and an explicit provider rejection before acceptance are definite failures. Restrict sign-in to the provider's specific authorization results at the adapter. A killed process or any ambiguous nonzero result, even one containing an authentication URL, is uncertain. Check Sent and never offer resend. A successful exit with no readable ID remains sent. Preserve nightly report handling and existing protections for partial sends. |
| Phone sign-in | Bind the provider's first known flow to the requested instance, allowing it to arrive during startup. Stop on replacement before acting on another flow’s consent. A replacement while waiting for the URL or ending cannot complete this attempt or be cancelled by it. Unknown identity cannot prove success. Use existing computer fallback when a phone flow cannot be verified. Test success, closure, expiry, replacement, stale callback and late result. For Google distinguish revoked, short of a grant, unchecked and new address. Never silently substitute a different person. |
| Calendar event answer | Include the acting account and calendar in the existing action version for event cards only. Show the same destination in the event line, including the account for a primary calendar. A reread after a change must visibly name the new target before a new confirmation. For an add, refuse an absent target before recording an answer, even when the version already represents off. Declines and notes still work. An added event displays the recorded destination even if settings change. Test this through the answer handler. Pass the same checked destination to the single write, including across asynchronous work. A late change must never redirect a previously approved event. Test both target fields, off, return, a fresh answer, unchanged non-event cards, no retry and Undo against the original calendar. No stored data migration. |

## Proof

Trace from caller to the visible result, then through return and decline. Cover clean setup, changed device, revoked access, both version directions, and a distinct failure with no setup remedy. Use synthetic fixtures or test installs. Check interruption, cancellation, repeat taps, and changed work. Check a changed screen once, including whether the original controls stay in place. Keep private captures out of the repo.

Add a regression check at the shared boundary. Exercise every typed network setup state, known unmet requirements, missing data, disabled and working cases, real failures and unsupported destinations. Verify links through both clients and steps against the host's actual opening rules on Mac and Windows. Test the actual turn input and integration read, with a second cause and a non-owner control. Reuse per-platform tests for blocked, returned, declined and still missing, including process death on both phones. Keep the original controls in place.

## Milestones

- [x] Coordinate existing fixes · D01
- [x] Trace setup blockers across platforms and agents · D02
- [x] Publish the ranked inventory · D03
- [ ] Land fixes and regression checks in small batches · D04
- [ ] Verify delivery and reconcile outstanding cases · D05

## Inventory

The audit starts at `6ec8646254`. P1 blocks a core task, P2 blocks a narrower task or leaves a manual detour, P3 affects a fallback. Evidence is a source trace unless marked reproduced. An installed build and a successful runtime test are separate from a merge. “On main” means the source change merged. Builds, installation and device checks are separate.

| Priority and surface | What happens | Recovery | Evidence | Owner and state |
| --- | --- | --- | --- | --- |
| P1 · Unlock on a replacement phone | The card returns a settings status when the local password is absent. | Open the existing credential setup and return to the same card. Closing it ends the attempt. | Reported on device. Traced through `LifeStore.unlockHostOutcome` and Android `Store.unlockHost`. | Unlock and device transfer, #6993 |
| P1 · Ask Life and delegated work | The full turn knows only a general messaging page for a phone reconnect. Its connection summary drops other setup actions. The integration tool returns requirements without a direct route. | Supply the verified route for the specific failure on both reads. Keep unknowns and outages distinct. | `agent-service/computer-now.ts`, `host/integrations/integrations.ts`, `host/http/tools/life-status-tools.ts` | Agent service, #7002 |
| P1 · Claude and ChatGPT | An unread status becomes a sign-in or install request. | Show an inconclusive check to apps and agents. Keep a confirmed sign-out actionable. | Reproduced with synthetic provider failures in `integrations.test.ts` and turn input. | Host health, #6990 on main |
| P1 · OpenRouter | Failure to read credits suggests paying. | Distinguish unread, empty, missing key and rejected key. | Reproduced with synthetic balances, HTTP responses and timeouts in `integrations.test.ts`. | Host health, #6990 on main |
| P1 · Google and Gmail | A failed account read returns an empty list that can imply a sign-out. | Keep the outcome with its own read. Preserve verified revocations and missing grants. | Synthetic failure and empty results in `gog.test.ts` and Gmail states in `integrations.test.ts`. | Host health, #6990 on main |
| P1 · Gmail send | An unrelated token URL or disk error can turn an unknown send into a retryable sign-in failure. | Confirm rejection before offering account repair. For an ambiguous attempt check Sent and prevent a duplicate. | Reproduced on synthetic exits in `gmail-send.ts:60–94`, traced retry through `submitted-request-state.ts:936`. | Mail sends |
| P1 · Calendar card after account change | An existing approval can write to a new default calendar. | Bind approval to the destination and refuse a changed one before writing. Require a fresh review. | `owner-request-version.ts:168`, `answer-submitted-request.ts:594`, `owner-request-event-calendar.ts:34` | Calendar and cards |
| P1 · Phone sign-in | Success on a different provider flow can complete the waiting request. | Pin the flow and recheck the same instance and capability. Never resume on replacement. | Reproduced with simulated replacement, success and cancel in `phone-sign-in.ts:149,181`. | Host sign-in, #6994 on main |
| P1 · Ask with AI deferred | The service returns an off error before creating a turn. A missing selection can also leave no action. | Offer existing account setup for a verified omission. Keep a deliberate pause or unreachable service separate. | `initialize-owner.test.ts:288`, `agent-tools.ts:94`, `main-session.ts:654`, `provider-setup-call.ts:43` | Ask and provider setup |
| P1 · After reconnect | An agent can see the previous blocker again for five minutes. | Invalidate completed changes and recheck before advising again, including AI and speech. | Reproduced with injected sign-in results through the real engine cache. Concurrent turns and a late reply are covered in `computer-now.test.ts`. | Agent service, #7002 |
| P1 · Android Settings | Per-network and AI links fall through to home. A newly offered network has no Connect. | Resolve the named page even before a settings read. Offer Connect only when supported. | `SettingsMap.kt:411`, `MessagingNetworksPages.kt:118`, `settings-links.json` | Android Settings, #6989 on main |
| P1 · No chats yet | Instructions point to other devices or a long settings path. | Open Messaging networks and refresh the chats on return. | `ChatListScreen.kt:163`, `ChatListScreen.swift:148` | Messaging, Android #6989 on main, Apple #6996 |
| P1 · Android ask blocked | AI sign-out opens a window and toast. Unrecognized voice suggests another device. | Offer the phone account step or Record voice. Return to the original ask for an explicit retry. | `TurnView.kt:746,772`, `App.kt:644` | Thread across all three apps, #7000 on main |
| P1 · Ask with an unread provider | Unknown authentication becomes a sign-out and can appear as an account to reconnect. | Offer sign-in only for an installed, enabled account with confirmed sign-out and a working sign-in route. Recheck that exact instance before opening it. | `t3-catalog.ts:266`, `t3-provider-setup-view.ts:298`. Synthetic catalog, account projection and stale-offer cases. | Agent runtime and provider setup, in progress |
| P1 · Speech off during dictation | Try again cannot enable speech. | Open speech setup, keep the recording, and let the person retry. | Reproduced with synthetic iPhone simulator dictation. Android pictures inspected. Review found Recordings off can still trap a repaired field, covered in the next revision. | Dictation, #6991 |
| P1 · Computer screen memory | Losing Screen Recording or required Windows text recognition produces restart advice. | Show the cause and open computer screen setup. Clear after repair or switching off. | Reproduced in pure functions, `remember-screen.ts:46,311`, `job-cards.ts:71`, `broken-setup.ts:125`. | Host health, in progress |
| P1 · Desktop account menu | AI and Google can need sign-in with only a privacy line. Windows misses Google without Gmail. | Open the specific account setup page for confirmed missing setup. | Rendered Mac menu and 15 synthetic tests. Windows tray tests passed with simulated data. | Mac menu and Windows tray, #6995 on main |
| P1 · Mac access handoff | Quick actions bypass the guided repair and return path. | Open the matching Permissions row. Leave disk space on its own pane. | `MenuBar.swift:314,366`, `open-computer-handoff.ts:70`, `mac-access.ts:132` | Mac menu, #6995 on main |
| P2 · Older app reading a new card | Unsupported actions are filtered before presentation. The card directs the person to Updates or the required device. | Preserve card version and remaining answers. Check the reverse direction separately. | `host/open-requests/card-for-app.ts`, #6964 for notifications | Card compatibility, existing protection |
| P2 · Older computer or phone | Screen, Hey Life and sign-in can offer a retry or update text alone. | Open Updates for the proven side. Keep unreadable replies neutral. | `MCPError.swift:33`, `LifeAPI.swift:566`, `HeyLifeFlow.swift:235`, `ComputerScreenAPI.kt:370`, `LiveVoicePages.kt:107`, `NetworkSignIn.kt:304`, `PairingStore.kt:212`, `mcp-compat-gate.test.ts:406` | Updates and transport |
| P2 · Computer sign-in account | An unchecked or unrelated Google address can be suggested before a revoked or short-grant account. | Offer only the verified affected account or manual selection. | Reproduced with synthetic account lists in `phone-sign-in.ts:233`. See `google-accounts.ts:65,152`. | Host sign-in, #6994 on main |
| P2 · Worker returning from setup | A connecting status can count as done. Opening setup alone does not wake the request. | Verify the relevant capability. Reuse an existing completion and answer wake where it applies. | `mac-steps.ts:75,129,336`, `done-seen.ts:150`, `wake-rule.ts:442` | Host setup and agents, status on main in #6990, wake still open |
| P2 · Spoken ask | History can substitute for current voice setup, even when a read failed. | Use the actual owner voice status. Keep identity confirmation on the phone. | `spoken-and-told-ask-intake.ts:340,423`, `voice-server-speakers.ts:231`, `teach-owner-voice.ts:25` | Voice intake |
| P2 · Live voice | Startup drops the provider cause. Turned off or unpaired can look like a lost connection. | Carry the typed cause to all clients. Open keys for refusal, Live voice for off, Pair for revoked. Keep outages retryable and never start the mic on return. | `live-voice-conversation.ts:483,503,717`, `live-voice/session.ts:241`, `LiveVoiceEndedLine.swift:5`, `LiveVoiceSession.swift:271` | Live voice |
| P2 · Drafts and forwards | Send can be disabled or pairing instructions appear without an action. A failed newest read leaves a shimmer. | Keep the target, draft and version. Open Pair or network recovery. Retry only the failed read. | `DraftCard.swift:430`, `DraftAnswerBar.swift:349`, `ForwardPreview.swift:66`, `ForwardSheet.swift:84`, `ChatComposer.kt:493`, `ComposerStore.kt:307` | Messaging, in progress |
| P2 · Android recipient ambiguity | A guessed recipient can call for a computer with no visible question. | Verify the confirmation path and require a distinct Send. | `CardRules.kt:115`, `DraftReply.kt:260`, needs confirmation | Cards |
| P2 · Network notices | Access, computer-only setup and notification switches can lack a repair action. | Use the disk permission or computer step, then reread. Keep phone reconnect and PIN when eligible. | `ChatListScreen.swift` and `ChatListScreen.kt` looked up iMessage as a network instead of `source:imessage`. Source trace, synthetic tests added. | Messaging, #6996 for access and computer steps, notifications open |
| P2 · Calendar and to-do access | Disabled tools disappear. A denied list uses caption matching and gives directions alone. | Distinguish disabled, unsupported, no list and denied. Route a known denial to Google or Reminders. | `appointment-tools.ts:69`, `todo-list-tools.ts:50`, `TodoListPage.swift:142`, `settings-view.ts` | To-do and calendar |
| P2 · Apple scanners | Camera refusal can leave only text on pairing, invite and activity sheets. | Reuse the primary pairing Settings action. Recheck on return while the same scanner remains open. | Source trace for the Settings trip. Eleven isolated tests with stubs, including cancellation and a fresh launch. Real devices unverified. | Apple pairing, #7001 |
| P2 · Screen viewer | Revocation leaves Try again. Control can lack an Accessibility action. | Open Pair for revocation and the specific computer permission for control. | `ComputerScreenNotice.swift:116`, `ComputerScreenNotice.kt:63`, `ComputerScreenControls.kt:74`, `mac-steps.ts:250` | Screen control, excluding Unlock |
| P2 · Mac app privacy | Phone settings URLs may fail on Mac. Photos denial has no button. Permissions points to a phone. | Check supported Mac panes for microphone, notifications and Photos. | `OpenAppSettings.swift:4`, `FilePage.swift:223`, `SettingsColumnRow.swift:198`, unverified Mac URL behavior | Mac client |
| P2 · Mac Automation | Messages or Mail refusal can show a raw script error. | Guide to the specific Automation setting. Preserve the draft for a new Send. | `imessage-app.ts:198`, `mail-app-send.ts:96` | Mail and messaging |
| P2 · Revoked access | A revoked step can look new and get hidden as skipped. Source notices lose the cause. | Use existing prior success evidence and the actual permission or sign-in. | Reproduced AI and Screen Recording with synthetic facts, traced disk access in `setup-steps.ts:71,224,299,409`. See `broken-setup.ts:137`. | Setup status |
| P2 · Phone protection | Missing passcode or lock has text alone or loses the reason. | Explain where to configure device security. Keep the card and require another confirmation. | `LifeStore+Actions.swift:245`, `OwnerPrompt.kt:66`, `PhoneBiometry.kt:20` | Card confirmation and Unlock |
| P2 · Pendant | Bluetooth off or restricted and low storage open the wrong settings. | Reserve app settings for a refusal. Give system steps for the other states. | `CaptureCondition+Copy.swift:106`, `PendantActions.swift:17` | Apple pendant |
| P2 · Android Health and notifications | Allow can repeat after refusal. Global permission misses a blocked channel. | Offer Health Connect settings and the affected channel only. | `HealthStep.kt:68`, `PhonePages.kt:280`, `HealthConnectReader.kt:116`, `areNotificationsEnabled`, repeated refusal unverified | Android permission settings |
| P3 · Apple Watch and widgets | An unsynced watch looks empty. An unpaired recording control is disabled. | Explain the phone handoff and reuse the widget pairing link when undecided. Respect No pendant. | `LifeWatchApp.swift:112`, `RecordingControl.swift:18,37`, `RecordingWidget.swift:93` | Watch and widgets |
| P3 · Siri, Shortcuts and watch commands | Off, unpaired, Bluetooth denied and unreachable can be conflated. | Name the known cause and hand off to Life where allowed. | `CaptureStore.swift:349`, `PendantIntents.swift:107`, `SiriLife.swift:21,124`, `WatchCommandHandler.kt:71` | Assistant integrations |
| P3 · Notifications and Live Activities | Disabled activities disappear. Full-screen alarm refusal silently falls back. Replies or mute can disappear after pairing changes. | Explain the specific switch when needed. Report failure and never send through another pairing. | `LifeActivityHost.swift:92`, `ActivityConfirmationRow.swift:50`, `SystemThreadNotices.kt:58`, `LifeStore+ChatNotifications.swift:161,245` | Notifications |
| P3 · Apple login import | Cancel, no passcode and keychain error can all suggest a passcode. Invalid files only offer Close. | Keep the selection on cancel. Identify missing protection only when proven. Allow another file. | `LoginImportRun.swift:138`, `SavedLogins.swift:250`, `LoginImportSheet.swift:25` | Login import |
| P3 · Backup and 1Password | The sheet can hide the reason controls stopped responding. | Explain loss of reach in place without setup advice. | `BackupSheet.swift:144`, `OnePasswordSheet.swift:34` | Apple settings |
| P3 · Settings navigation | A settings key can stay at home after a failed first load. Some Android item links lack routes. | Re-resolve on successful load. Distinguish unsupported pages from read failures. | `SettingsScreen.swift:42`, `MacSettingsShell.swift:205`, `SettingsMap.kt:437` | Settings links |
| P3 · Android provider and speech | OpenRouter setup is text only. Download failure offers Close. Microphone denial may linger. | Use the account step, retry a failed read or download safely, refresh permission state. | `AiAccountPages.kt:85`, `SpeechModelsPage.kt:163`, `DictationField.kt:86` | Android AI and speech |
| P3 · Computer update and stale status | An unknown step can return a developer error. Disabled update checks lack the setting. | Keep unsupported versions distinct from unread status and name the update setting. | `mac-steps.ts:130,344`, `host-update-status.ts:226` | Setup and updates |

### Existing paths to preserve

- Primary pairing, phone permission refresh, paired sharing, held notification versions and Google report resumption already supply useful return behavior. See `PairPage.swift:86`, `PhonePermissionsPage.swift:112`, `Share`, `NotificationContent`, Android `PhoneSignInStep` and `OnComputer`.
- A busy microphone, unreachable computer, silent bridge, crash loop, unreadable archive, unsupported hardware or ambiguous send needs its own outcome. No setup button can establish a missing prerequisite from that evidence.
- The replacement-phone credential path and onboarding have separate owners. Browser use while locked and screen handoff keep their existing controls. The held helper repair is independent.
