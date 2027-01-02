---
title: Settings
description: Reference for every setting area in the app, including computer sleep options.
code:
  - apps/server/src/core/settings-schema.ts
  - apps/server/src/wire/settings/**
  - apps/server/src/host/settings/**
  - apps/server/src/host/http/tools/setting-tools.ts
  - apps/server/src/host/platform/never-sleep.ts
  - apps/ios/Life/Settings/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/**
---

Life groups its settings into nine areas in the app. Most changes apply right away, while settings that send data outside your computer ask you to confirm first. You can also ask Life to change a setting.

## Keeping your computer awake

Open **Settings → Computer → Computer sleep** to choose when your computer may sleep:

- **Never**: holds your computer awake, even with the lid closed, so your phone can reach Life. On Mac, this needs a one-time setup step. At 10% battery or less Life lets it sleep until it has power or more than 20%. It can also sleep while it reports that it is too hot (on Mac, and on Windows where hardware thermal sensors are exposed).
- **When no agent works**: keeps the computer awake while an agent is running.
- **System default**: follows your computer's normal sleep settings.

## Pendant

One page shows the pendant's state, what to do next and its settings. Your voice, speaker names, custom words and speech to text are under **Voices and words**.

| Setting | What it changes |
| --- | --- |
| **Light** | How bright the pendant's recording light glows |
| **Recording privacy** | What Life keeps of what the pendant hears |
| **Speech to text** | Transcribes recordings on your computer, in the cloud, or hybrid |
| **Local speech models** | Allows Life to download local speech transcription and voice recognition models onto this computer (off until you agree, or already present on disk) |
| **“Hey Life” questions** | Where "Hey Life" clips are transcribed |
| **Transcribe audio** | Turns audio transcription on or off |
| **Hey Life** | Listens for "Hey Life" spoken requests |
| **Speaker names** | Turns speaker recognition on or off |
| **Suggested speaker names** | Lets Life suggest names for unknown voices |
| **Show suggested names** | Shows or hides speaker name suggestions |
| **Custom words** | Words and names to help spelling during transcription |
| **Pendant sync** | Background pendant sync on Android |
| **Use without a pendant** | Hides pendant screens when you do not use one |

## Phone

Additional controls live under **Text and messaging**.

| Setting | What it changes |
| --- | --- |
| **Appearance** | Light, dark, or match your phone |
| **Haptics** | Tactile feedback taps in the app |
| **Show chats by** | Groups the chat list by chat or person |
| **Siri** | Lets Siri ask Life and read close contact names (iPhone only; off on new installs) |
| **Prompt suggestions** | Shows suggested follow-up prompts |

## Computer

Additional controls live under **Connection and setup**.

| Setting | What it changes |
| --- | --- |
| **Computer sleep** / **Never sleep** | Keeps your computer awake even with the lid closed. Off on a new installation |
| **Sleep now** | Puts the computer to sleep. Only someone at the computer can wake it |
| **Keep awake while agents work** | Prevents sleep while an agent is running |
| **Backup** | Sets the cloud folder for nightly encrypted backups |
| **Encryption** | Shows whether Life's folder is encrypted, or why it can't be. On a Mac that already had Life, turns it on after verified backups and your approval |
| **Updates** | Checks GitHub for Life updates |
| **Agent program updates** | Auto-updates bundled agent programs |
| **Remember the screen** | Reads and remembers words from your front window |
| **Apps left out** | Apps excluded from **Remember the screen** |
| **Speech to text** | Where voice recordings are transcribed |
| **Other apps can connect** (**App connections** on Android) | Turns paired phone, connected Life and assistant connections on or off |
| **Away from home** (**Remote access** on Android) | Turns your public web address on or off |
| **Unlock from iPhone** (**Unlock from phone** on Android) | Lets your paired phone unlock your Mac with biometrics |
| **Screen on your phone** | Lets your paired phone view and control your screen |
| **Open at login** | Starts Life automatically when you log in |

## Interruptions

Additional controls live under **Alerts and wording**.

| Setting | What it changes |
| --- | --- |
| **Interruptions** | Minimum importance needed for Life to notify you |
| **Message notifications** | Which connected messaging apps notify you directly, and the **Group chats** default (**All**, **Quiet**, **Off**) |
| **Sounds** | Sound played for each kind of notification, person, chat or messaging app |
| **Low battery alert** | Pendant battery percentage that triggers a warning |
| **Full storage alert** | Pendant storage percentage that triggers a warning |
| **Upload reminder** | Minutes before reminding you to open Life to upload |
| **Deadline margin** | Hours before a deadline that a card alerts you |
| **Computer alerts** | Shows how Life tells you when something breaks, and sends the nightly report by email from your own Google account |
| **Notification wording** | Controls how much detail appears in notifications |

## Automation

Additional controls live under **Agents and apps**.

| Setting | What it changes |
| --- | --- |
| **Automatic work** | Lets agents start work on their own |
| **Start only when I ask** | Limits agents to tasks you start |
| **Draft replies** | Lets Life draft replies to incoming messages |
| **New to-dos** | Lets a connected assistant add to-dos you say aloud, without asking |
| **To-do list** | Which to-do app Life reads and writes |
| **New appointments** | Calendar where Life adds new events |
| **Past days calendar** | Calendar where Life logs past days |
| **Appointment alarm** | Minutes before an event that reminders ring |
| **Payment apps** | Apps offered when paying a bill |
| **Payment tracker** | Source used to track payments |
| **Background compaction** | Compacts long conversations ahead of time |

## AI usage

Additional controls live under **Accounts and models**.

| Setting | What it changes |
| --- | --- |
| **Memory AI** | Provider that builds your memory |
| **Memory thinking effort** | How much reasoning effort memory jobs use |
| **OpenRouter memory model** | Specific OpenRouter model used for memory |
| **Speed** | OpenRouter speed preference |
| **Agent AI** | Default provider and model for agents |
| **Access for new agent work** | Chooses **Full Access** (default) or **Isolated** (OS-sandboxed OpenRouter Pi workspace with approved Life lookups only) |
| **Ask Life AI** | Provider and model for Ask Life |
| **Spending limit** | Monthly amount in dollars after which Life slows or stops background work |
| **Background work limit** | Subscription usage percentage where background work pauses |
| **Task spending limit** | Percent of monthly budget before an agent task asks to continue |
| **Important task limit** | Multiplier for important tasks before pausing to ask |
| **Slowdown at the limit** | Wait minutes between wakes once past the monthly limit |
| **Steps after the limit** | Extra agent steps allowed after a spending stop |
| **Models and effort** | Default model and effort per AI account |
| **AI by project** | Assigns specific AI accounts or models to projects |
| **History AI** | Provider used for reading older history |
| **Portrait AI** | Provider used for people portraits |
| **Search by meaning** | Downloads and runs the local semantic search model |

## Preferences

| Setting | What it changes |
| --- | --- |
| **How Life behaves** | Plain-text preferences for tone, formatting and when agents ask you first |
| **Learned skills** | Skills Life saved from your feedback |
| **Developer mode** | Reveals the **Developer** page under **Settings → Computer → Connection and setup** |

## Privacy

Additional controls live under **People and services**.

| Setting | What it changes |
| --- | --- |
| **Recent AI activity** | Shows up to 50 direct AI requests Life tried to send or blocked on your computer |
| **Data sources** | Sets each source to **In memory**, **Hidden from memory**, or **Off** |
| **Google accounts** | Lists each Google account and what Life does with it, adds another, signs in again or removes one (inside **Data sources**) |
| **History** | How far back Life reads when importing history |
| **Photo descriptions** | Date from which Life generates local photo descriptions |
| **Device names** | Friendly names for your devices |
| **Language** | Language Life writes memory entries in |
| **Sensitive topics** | Whether Life writes notes about your views and health |
| **What each person is like** | Whether Life writes personality notes about other people |
| **You and people close to you** | Whether Life writes relationship notes |
| **Monthly histories** | Whether Life generates monthly history summaries |
| **Connected Lives** | Manages links and sharing rules with other people's Lives |
| **Hidden** | Hides specific people, chats or matters from memory |
| **Read receipts** | Sends read receipts on networks you choose |
| **Typing** | Sends typing indicators on networks you choose |
| **Error reports** | Sends error categories to PostHog, in the EU, under random IDs |
| **Feature use** | Sends feature counts to PostHog, in the EU, under random IDs |
| **Setup progress** | Sends setup step events to PostHog, in the EU, under random IDs |

> **Note:** All three reporting switches (**Error reports**, **Feature use**, and **Setup progress**) start off on new installs. Earlier versions turned them on automatically, and existing settings stay as they were. **Share setup progress** covers setup from **Start** until your phone pairs. At the end of setup, you can choose separately whether to share feature usage and error reports; leave both off and tap **Open Life** to decline. Your first answer applies to your phones and computer, and you can change it anytime in **Settings → Privacy → Usage and diagnostics**.

**Recent AI activity** resets when Life restarts on your computer. **Attempted** means Life tried to send the request and cannot confirm delivery; **Blocked** means Life stopped before sending. The list excludes agents, speech and AI subscriptions, so an empty list cannot confirm whether any requests were made.

## Security

| Setting | What it changes |
| --- | --- |
| **Whose voice counts** | Checks your voice on "Hey Life" only, or on every word |
| **Unlock from iPhone** (**Unlock from phone** on Android) | Saves your Mac password on your phone behind biometrics |
| **Your Vault** | Website logins and payment cards saved on your phone (including import from other password apps) and 1Password connection |
| **Codes and passwords** | Keeps codes from messages you open behind device lock, with optional encrypted saves under a Vault recovery key |
| **Plugins** | Lists local plugins, lets you review and turn them on or off, and sets allowed chats and plugin fields |
| **Connected apps** | Lists and revokes paired phones, Macs, satellites and assistants |

## Next steps

- [Overview](../privacy-and-security/overview.md): review how Life protects your data and privacy
- [Troubleshooting](troubleshooting.md): diagnose offline status, stuck helpers and missing data
- [Back up and restore](back-up-and-restore.md): configure nightly encrypted backups
