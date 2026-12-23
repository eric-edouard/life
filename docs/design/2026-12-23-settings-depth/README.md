# Settings, the first screen and every page under it

Everything here was approved by the owner on 23 December 2026, to build as drawn: round (a), the first screen, all 26 lower pages, and Unlock with one key, its red card included. Nothing waits for a yes. All data is made up.

- `index.html`: the interactive design, and the reference for motion and touch. Open it in a browser; the panel beside the phone plays every state, in light, dark and Duo.
- `reference/`: one picture per state, `<name>-light.webp` and `<name>-dark.webp`, 92 states, iPhone width, one pixel per point. Read sizes and small details in `index.html`.
- `first-screen/`: the first screen, iPhone and Duo.
- No Duo pictures of the lower pages: Duo is the normal iPhone view, wider. Eight pages checked at that width kept the same layout.
- `1-` to `5-` in `reference/` are round (a). The new Unlock replaces the Unlock in `2-unlock-and-hand-over` and `5-duo`.

It extends `../2026-12-22-settings/`; where the two differ, this one wins. Words follow `../2026-12-22-settings/wording.md`.
Match the design closely, with Life's own tokens and native Apple parts (Liquid Glass, sheets, switches, haptics) where the drawing imitates one.

Corrections to the drawing, to build as written here:

- Voice with no samples: one inviting line, not "0 samples" and "Nothing left to check".
- Read receipts: the marks under each app must be legible, or go.

## Pages by group

Four groups that touch different files, so four builders can work side by side. Paths are under `apps/ios/Life/Settings/Areas/` unless they start with `Settings/`.
In the panel, a number is the row under "New in this round". "First time" is the fold "Every first time".

### 1. Computer and Unlock

Files: `UnlockLook`, `UnlockSheet`, `Settings/UnlockKey`, `ComputerPage`, `ComputerSetupPage`, `ComputerConnectionPage`, `BackupSheet`, `UpdatesSheet`, `SettingsHome`, `SettingsMorePage`, `SettingsListPages`.
Build "Named places" and "Changed by you" first: the other three groups use both. Unlock can be its own lane.

| Page | In the panel | Pictures |
| --- | --- | --- |
| First screen | 1 | `first-screen/` |
| Set up Unlock | 2; "Unlock from iPhone": Set it up, Password too long, Not tried yet | `unlock-set-up`, `-key-half-cut`, `-more-info`, `-saving`, `-saved`, `-too-long`, `-not-tried-yet` |
| Unlock | 3; "Unlock from iPhone": Unlock; "The computer answers after" | `unlock-look`, `-waiting`, `-open`, `-already-open` |
| A password that didn't work, and the other failures | 4; "Unlock from iPhone": one button each | `unlock-wrong-password`, `-no-clear-answer`, `-no-password-field`, `-another-user`, `-has-to-wait`, `-still-typed-there`, `-out-of-reach`, `-face-id-changed`, `-no-face-id` |
| Allow typing, remove the old Unlock | "Unlock from iPhone": Not allowed to type, Old Unlock there, A part of it left | `unlock-not-allowed-to-type`, `-old-unlock-there`, `-part-of-old-unlock-left` |
| Manage Unlock | "Unlock from iPhone": Manage, Change it, Turn off | `unlock-manage`, `-change-password`, `-turn-off` |
| Put a card off | 5 | `computer-put-a-card-off` |
| Computer out of reach | 6; First time: Computer out of reach | `computer-out-of-reach-trying`, `computer-out-of-reach`, `-again`, `computer-iphone-offline`, `computer-connected-again` |
| A fix, and one that didn't hold | 8; First time: A fix, and after | `computer-fix-backup`, `computer-fix-did-not-hold` |
| Named places | 9 | `computer-named-places` |
| Computer setup | 27 | `computer-setup` |
| Updates | 28 | `computer-updates` |
| Changed by you | 29 | `computer-changed-by-you` |

### 2. AI and agents

Files: `AIMorePages`, `AISheets`, `AISwitch`, `AIUsagePage`, `AgentAIPage`, `MemoryAIPage`, `SpendingLimitPage`, `AgentsPage`, `AutomationPage`.

| Page | In the panel | Pictures |
| --- | --- | --- |
| Limits | 10 | `ai-limits` |
| Backup AI | 11 | `ai-backup-ai` |
| AI by project | 12 | `ai-by-project` |
| Models and effort | 13 | `ai-models-and-effort` |
| Agents | 14 | `ai-agents` |

### 3. Privacy and you

Files: `AboutYouPage`, `DataSourcesPage`, `SourceSheet`, `PrivacySheets`, `SharedWithPage`, `UsageAndDiagnosticsPage`, `ConnectedAppsPage`, `SavedLoginsPage`.

| Page | In the panel | Pictures |
| --- | --- | --- |
| About you | 15 | `privacy-about-you` |
| History | 16 | `privacy-history` |
| A source | 17 | `privacy-a-source` |
| Usage and diagnostics | 18 | `privacy-usage-and-diagnostics` |
| Connect an app | First time: Connect an app | `privacy-connect-an-app-start`, `-code`, `-code-ran-out`, `-connected` |
| 1Password | First time: 1Password | `privacy-1password-start`, `-token`, `-checking`, `-tool-missing`, `-connected` |

### 4. Phone and pendant

Files: `TextSizePage`, `PhoneMorePage`, `MessagingNetworksPage`, `ChatFiltersPage`, `DiagnosticsPage`, `PendantMorePage`, `PendantPage`, `VoiceRecognitionPage`, `Settings/OwnerVoicePage`, `Settings/OwnerVoiceClipsSheet`.

| Page | In the panel | Pictures |
| --- | --- | --- |
| Text size and spacing | 19 | `phone-text-size-and-spacing` |
| Permissions | 20 | `phone-permissions` |
| Messaging networks | 21 | `phone-messaging-networks` |
| Chat filters | 22 | `phone-chat-filters` |
| Diagnostics | 23 | `phone-diagnostics` |
| Sign in to messaging | First time: Sign in to messaging | `phone-sign-in-whatsapp`, `-whatsapp-code`, `-line`, `-line-waiting`, `-line-failed`, `-line-connected`, `-imessage` |
| Sync a full pendant | 7; First time: Sync a full pendant | `pendant-sync-looking`, `-running`, `-stopped`, `-not-found`, `-bluetooth-off`, `-done` |
| Light guide | 24 | `pendant-light-guide` |
| Speaker names | 25 | `pendant-speaker-names` |
| Custom words | 26 | `pendant-custom-words` |
| Pair a pendant | First time: Pair a pendant | `pendant-pair-start`, `-looking`, `-found`, `-done`, `-none-found`, `-no-answer`, `-bluetooth-off`, `-not-allowed` |
| Record your voice | First time: Record your voice | `pendant-record-voice-start`, `-recording`, `-check`, `-saving`, `-done`, `-no-microphone`, `-unclear` |

## Unlock with one key

Replaces the earlier Unlock sheet and its number. This iPhone keeps the computer's password behind Face ID, and Life types it.

- The lock opens only on the computer's own answer. The key comes home whole when the password is kept, blank when it was forgotten.
- "Nothing was typed" is said only when the request never left the iPhone.
- "Kept only on this iPhone" means no iCloud and no copy in a phone backup.
- **More info** is a small quiet line on the setup sheet and on Manage. Its sentence stays word for word: "One catch: a harmful program already on your computer could see it too."
- **Still typed there**: Life typed the password, the computer stayed locked and Life couldn't clear the field. The lock stays shut, red dots stay in the field under it, and the key comes home whole. The red card says "Your password may still be typed there" / "Someone at your computer could press Return and open it. Trying again clears it first." / Try again.
- That card stays on the Computer page and comes first on the first screen, with no X, until a try clears the field or the computer is open. A try that never reached the computer doesn't end it.
- Trying again must clear the field before it types, or the card's promise is untrue.
- "Unlock now", right after saving, uses the same Face ID approval or shows the look again.
- iOS draws its own Face ID. With Reduce Motion, nothing crosses the screen: each state shows in place, for as long as it takes to read.
- The words in the drawn computer windows must match the real windows.
- No Unlock button for a Windows computer.
- Decide the longest password Life can type; the drawing names no number.

## Notes for builders

- **Backup:** "A full or unplugged drive stops it" is the general line. When Life knows the reason (setup step `backup`, `reason`), that sentence replaces it, as #4907 already does.
- **Computer out of reach:** "Life connects by itself once it answers" holds while Life is in front (it reads again every 30 seconds or sooner) and on coming back to it.
- **Pendant sync:** "What came in is safe" holds: a page leaves the pendant only once it is saved. While it runs: "You can close this. It goes on by itself."
- **Putting a card off** needs a stored reminder per item. "Never remind me" stays until it is turned back on. Try the system's `confirmationDialog` first.
- **Setup** needs "Skipped" stored per step.
- **A fix that didn't hold** needs the time of the last fix.
- The label "Allow on your computer" misleads; use the words drawn here.
- "Needs building", under the phone in `index.html`, lists what the app or the server still lacks.
