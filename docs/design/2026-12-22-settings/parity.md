# Settings parity

Every real setting, and where the prototype keeps it.

**83 settings. 8 more were removed on purpose, with the owner’s yes of 22 Dec 2026.** Dictation’s engine choice went on 23 Dec (#5208). Before that, 336 values made with the prototype’s own controls passed Life’s validators.

**Where** is the prototype’s. The lower pages of 23 Dec (`docs/design/2026-12-23-settings-depth/`) moved many “More” rows onto their area’s own page; `apps/ios` holds the current place.

Taps start on the first screen of Settings. A range means the main choice first, then its deepest part.

| Key | Where | Taps | How it is edited |
| --- | --- | --- | --- |
| `phone.notificationWording` | Interruptions > More > Notification wording | 3 | Title and text of each kind, with Life’s usual text one tap away |
| `reporting.diagnostics` | Privacy > Life’s developer | 2 | On or off |
| `reporting.analytics` | Privacy > Life’s developer | 2 | On or off |
| `reporting.setup` | Privacy > Life’s developer | 2 | On or off |
| `preferences.minInterruptImpact` | Interruptions | 1 | Pick one: Only what I ask, Urgent only, Life decides (default) |
| `preferences.cardDeadlineMarginHours` | Interruptions > More > Deadline margin | 3 | Any value, 0 to 48 |
| `openAppAfterMinutes` | Pendant > More > Pendant alerts | 3 | Pick one: Off, 10 min, 15 min, 30 min, 60 min |
| `phone.pendantBatteryWarning` | Pendant > More > Pendant alerts | 3 | Pick one: Off, 10%, 20%, 30% |
| `phone.pendantStorageWarning` | Pendant > More > Pendant alerts | 3 | Pick one: Off, 70%, 80%, 90% |
| `mail` | Interruptions > More > Computer alerts | 3 | Email address to send from and to |
| `phone.messagingRows` | The chat list, first in its filter row; not in Settings | 1 | Pick one: Chat, Person |
| `messaging.agentReplies` | Automation > More | 2 | On or off |
| `messaging.readReceipts` | Privacy > Data sources > WhatsApp | 3 | On or off for each messaging app; all apps together in Privacy > More > Read receipts and typing |
| `messaging.typing` | Privacy > Data sources > WhatsApp | 3 | On or off for each messaging app; all apps together in Privacy > More > Read receipts and typing |
| `phone.appearance` | Phone | 1 | Pick one: Auto, Light, Dark |
| `phone.haptics` | Phone | 1 | On or off |
| `todoList` | Automation > More > To-do list | 3 | App and Google account. Nothing stored shows “Not set” |
| `autoAdd` | Automation > More | 2 | On or off |
| `appointmentsCalendar` | Automation > More > Calendars | 3 | Account and calendar |
| `preferences.calendarReminderMinutes` | Automation > More > Appointment alarm | 3 | Pick one: Off, 10 min, 30 min, 60 min |
| `pastCalendar` | Automation > More > Calendars | 3 | Account and calendar |
| `payments.payWith` | Automation > More > Payment apps | 3 to 4 | App for each currency or person; add, change, remove |
| `payments.backend` | Automation > More > Payment apps | 3 | On or off |
| `phone.pendantLight` | Pendant | 1 | Pick one: Dim, Low, Medium, Bright |
| `phone.siri` | Phone > More | 2 | On or off |
| `phone.noPendant` | Pendant > More | 2 | On or off |
| `phone.androidSyncOn` | Pendant > More | 2 | On or off |
| `transcription` | Pendant > Speech to text | 2 | On or off |
| `vocabulary` | Pendant > More > Custom words | 3 | Add, change, remove |
| `voice.heyLife` | Pendant | 1 to 3 | On or off |
| `voice.heyLifeThreshold` | Computer > More > Developer > Hey Life sensitivity | 4 * | Any value, 0.5 to 0.99 |
| `voice.heyLifeTranscriber` | Pendant > Speech to text > “Hey Life” questions | 3 | Pick one: On your computer, Cloud |
| `voice.speakers` | Pendant > More > Speaker names | 3 | On or off |
| `voiceNaming` | Pendant > More > Speaker names | 3 | On or off |
| `voiceGuessesShown` | Pendant > More > Speaker names | 3 | On or off |
| `sources` | Privacy > Data sources | 2 to 4 | On or off for each source |
| `memory.hiddenSources` | Privacy > Data sources | 2 to 4 | Show or hide each source |
| `backfillFrom` | Privacy > Data sources > History | 3 | Any date, or a quick choice |
| `describePhotos.from` | Privacy > Data sources > Photo descriptions | 3 | Any date, or a quick choice |
| `deviceNames` | Privacy > Data sources > Device names | 3 | Name for each device |
| `agentReportSenders` | Computer > More > Developer > Agent report mail | 4 * | Add, change, remove |
| `engine` | AI usage > Memory AI | 2 | Pick one: OpenRouter, Claude, ChatGPT, allmodels.io |
| `subscriptionReservePercent` | AI usage > More > Limits > Background work limit | 4 | Any value, 0 to 100 |
| `memoryTier` | AI usage > Memory AI > Memory thinking effort | 3 | Pick one: Economy, Balanced, High |
| `openrouter.speed` | Computer > More > Developer > OpenRouter routing | 4 * | Pick one: Balanced, Cheapest, Fastest |
| `budget.monthlyUsd` | AI usage > Spending limit | 2 | Any amount, or no limit |
| `preferences.workSpendingStopPercent` | AI usage > More > Limits > Task spending limit | 4 | Any value, 0.1 to 100 |
| `preferences.importantWorkStopTimes` | AI usage > More > Limits > Important task limit | 4 | Any value, 1 to 10 |
| `preferences.pastMonthWakeDelayMinutes` | AI usage > More > Limits > Slowdown at the limit | 4 | Any value, 0 to 1440 |
| `preferences.callsPastSpendingStop` | AI usage > More > Limits > Steps after the limit | 4 | Any value, 0 to 50 |
| `backfillEngine` | AI usage > More > History AI | 3 | Pick one: Same as Memory AI, OpenRouter, Claude, ChatGPT, allmodels.io |
| `portraitEngine` | AI usage > More > Portrait AI | 3 | Pick one: Same as Memory AI, Claude |
| `memoryLanguage` | Privacy > About you > Language | 3 | Type it |
| `agentService.claudeLogin` | Computer > More > Developer > Claude login | 4 * | Folder of the Claude sign-in |
| `search.semanticModel` | AI usage > More | 2 | On or off |
| `agentService` | Automation > More | 2 | On or off |
| `agentService.requestedWorkSince` | Automation > More | 2 | On or off |
| `agentService.promptSuggestions` | Phone > More | 2 | On or off |
| `agentService.keepAwake` | Computer > Computer sleep | 2 | On or off |
| `agentService.backgroundCompaction` | Computer > More > Developer | 3 * | On or off |
| `agentService.autoUpdateProviders` | Computer > Updates | 2 | On or off |
| `agentService.defaultSelection` | AI usage > Agent AI | 2 to 3 | AI account, model and effort |
| `agentService.roleSelections` | AI usage > Agent AI > Ask Life AI | 3 | Same as agents, or its own AI, model and effort |
| `agentService.scopes` | AI usage > More > AI by project | 3 to 4 | For each project: AI, model, effort, what it starts on and what it may see |
| `agentService.instanceDefaults` | AI usage > More > Models and effort | 3 to 4 | Model and effort for each account |
| `agentService.agentsRepo` | Computer > More > Developer > Agent notes folder | 4 * | Type it |
| `reposFolder` | Computer > More > Developer > Code repos folder | 4 * | Type it |
| `personal.aboutMe` | Privacy > About you | 2 | On or off |
| `personal.personas` | Privacy > About you | 2 | On or off |
| `personal.relationships` | Privacy > About you | 2 | On or off |
| `personal.histories` | Privacy > About you > Monthly histories | 3 | Any start month, or off |
| `connector` | Computer > More > Connection | 3 | On or off |
| `connector.origin` | Computer > More > Connection | 3 | Type it |
| `host.neverSleep` | Computer > Computer sleep | 2 | On or off |
| `host.unlockFromPhone` | Computer > More | 2 | On or off |
| `updateChecks` | Computer > Updates | 2 | On or off |
| `openAtLogin` | Computer > More | 2 | On or off |
| `backup` | Computer > Backup | 2 | On or off |
| `phone.composerScreenCapture` | Computer > More > Developer | 3 * | On or off |
| `phone.pendantLightOff` | Computer > More > Developer | 3 * | On or off |
| `voice.ai` | Computer > More > Developer | 3 * | On or off |
| `voice.transcriber` | Pendant > Speech to text | 2 | Pick one: On your computer, Cloud for some languages, Cloud |
| `voice.url` | Computer > More > Developer > Voice server address | 4 * | Type it |
| `githubRepos` | Computer > More > Developer > Archived repos | 4 * | Add, change, remove |

\* Developer, hidden until turned on. Search or All settings also finds it and offers to turn it on.

## Removed on purpose

Life judges these case by case. A number someone changed becomes an instruction first. Deadlines and a guard against floods of to-dos or agent turns stay in code.

`askWithinDays`, `urgentWithinHours`, `cardMaxHoldHours`, `notNowHoldHours`, `ownPromiseWaitHours`, `autoAddDaily`, `wakeSettleSeconds`, `eventWakeGapMinutes`

`phone.dictation`: Life picks the engine itself (#5208).

**Card alerts** is now an exception in words, such as “Everything together at 09:00”.

## Explained differences

- **Read receipts and typing:** not offered for the 14 sources that are not messaging apps. A stored value for one still shows.
- **Claude login email:** not offered. Life has retired it and reads it nowhere.

## Pages that are not settings

| Page | Where | Taps | What it does |
| --- | --- | --- | --- |
| Instructions | Automation | 1 to 2 | Read, add, edit, remove, all in the person’s own words. An end or a person is said, not picked (“until Friday”, “only for Nadia”). Each shows how Life understood it and if it applies now |
| Exceptions | Interruptions | 1 to 2 | Same as Instructions |
| Saved logins | Privacy > More > Saved logins | 3 | See sites and accounts, delete, connect 1Password |
| Permissions | Phone > More > Permissions | 3 | State of each phone permission; opens the phone’s settings. The computer’s are in Computer setup |
| Connection | Computer > More > Connection | 3 | State, turn connections on or off, remote address |
| Phone backup | Computer > Backup | 2 | State, back up now |
| Voice recognition | Pendant > More > Voice recognition | 3 | Confirm clips, add training clips |
| Connect an app | Privacy > Connected apps > Connect an app | 3 | Pairing code; connected apps show last used, repeats grouped, Revoke |
| About you | Privacy > About you | 2 to 3 | Name, about you, goals, what Life may keep, languages |
| Agents | Automation > More > Agents | 3 | What each one does now, its AI, model and effort; stop or start again |
| Backup AI | AI usage > More > Backup AI | 3 | Shown here, chosen in T3 on the computer |
| Text size and spacing | Phone > More > Text size and spacing | 3 | Size and spacing of each text style |
| Messaging networks | Phone > More > Messaging networks | 3 | Sign in, reconnect, draft notifications |
| Chat filters | Phone > More > Chat filters | 3 | Add, edit, remove |
| Diagnostics | Phone > More > Diagnostics | 3 | Readings, run all checks, copy report |
| Computer setup | Computer > More > Computer setup | 3 | Each step and its state, computer permissions included; finishes at the computer |
| Updates | Computer > Updates | 2 | Phone and computer versions, update now |

## Not proven here

The script proves that each value can be set and stored. It does not test a real iPhone, Safari or VoiceOver.
