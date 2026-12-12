# Settings

[Discovery](index.md) · 63 declared rows. Labels and effects come from the settings catalog. Visibility, editability and platform support still need checking per row.

## general

- [Ask ahead](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L3) · How many days before a due date Life surfaces a step you owe in your inbox.
- [Promise wait](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L19) · How long Life waits after you promise to do something before an agent steps in.

## notifications

- [Interrupt level](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L35) · The smallest matter importance allowed to send you a push notification.
- [Urgent window](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L60) · How close a deadline must be before a card breaks through as time-sensitive.
- [Open Life reminder](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L76) · Reminds you to open Life if pendant audio has been waiting to upload.
- [Low battery alert](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L112) · Sends one notification on your phone when your pendant battery drops below this level.
- [Full storage alert](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L144) · Notifies you when your pendant's internal storage fills past this threshold.
- [Mac alerts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L176) · Chooses where Life sends nightly reports and system health alerts.

## messaging

- [Show chats by](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L190) · How Messaging lists your chats: one row per chat, or one row per person.
- [Read receipts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L213) · Whether Life sends read receipts when you open a chat, letting the other person see you read their messages.
- [Typing indicators](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L227) · Whether Life shows "typing…" to the other person while you write a reply in Life.

## appearance

- [Theme](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L240) · Sets the light or dark look of Life on this phone.

## todosAndCalendar

- [To-do list](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L267) · The one task app Life reads from and writes your to-dos to.
- [Auto-add to-dos](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L280) · Lets Life add to-dos you mention aloud directly to your to-do list without asking first.
- [Daily limit](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L294) · The maximum number of to-dos Life may auto-add in a single day.
- [Appointments calendar](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L309) · The calendar where Life saves new appointments it catches from your conversations.
- [Appointment alarm](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L321) · The calendar alert added to each appointment Life creates.
- [Past days calendar](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L350) · A calendar where Life writes a quiet timeline of your past conversations and places.

## payments

- [Pay with](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L363) · Your preferred payment app for each currency when Life prepares a payment card.
- [Payments source](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L374) · Connects Life to your local payment tracker so it can see booked transactions.

## pendant

- [Pendant light](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L389) · Brightness of the indicator light on a Limitless pendant.
- [No pendant](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L423) · Tells Life you are using the app without a wearable pendant.
- [Pendant sync](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L436) · Syncs recordings from your Omi pendant over Bluetooth in the background.
- [Transcribe audio](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L449) · Sends recorded pendant audio to be turned into searchable text.
- [Dictation](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L465) · Chooses how Life transcribes when you dictate into the Ask Life field.
- [Vocabulary](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L490) · Up to 100 custom words, acronyms, or names you want the transcriber to spell accurately.
- [Speaker recognition](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L507) · Matches familiar voices in your recordings to people you have already named.
- [Voice naming](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L520) · Lets Life guess who an unnamed speaker might be during its nightly run using context.
- [Show voice guesses](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L534) · Displays unconfirmed speaker guesses as "probably Name" in your transcripts.

## sources

- [Enabled sources](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L548) · Choose which apps and services Life reads into your memory.
- [History start](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L651) · How far back Life reads past messages, emails, and notes into memory.
- [Photo descriptions](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L664) · The earliest date from which Life describes photos in Apple Photos for your memory.
- [Device names](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L675) · Friendly labels for your devices in Screen Time reports.
- [Agent report mail](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L686) · Email addresses whose messages Life treats as reports from your external agents.

## ai

- [Provider](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L701) · The AI service that builds your memory, powers Ask Life, and handles voice AI.
- [Monthly limit](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L734) · A monthly dollar cap on billed AI usage across memory and agents.
- [Backfill provider](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L751) · The AI provider used when importing and reading older history.
- [Memory language](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L787) · The language Life writes your memory summaries, pages, and translations into.

## agents

- [Run agents](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L799) · Turns Life's background agent runner on or off.
- [Default runtime](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L814) · The default program new registered agents run in.
- [Runtime per role](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L846) · Overrides the runtime for specific standing agent roles.
- [Models and effort](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L859) · Sets the preferred model and reasoning effort for each runtime.
- [Web search order](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L871) · The fallback order Life uses when an agent searches the web.
- [Agent notes folder](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L911) · The full path to a git folder on your Mac where agents keep their home and each task's notes.
- [Code repos folder](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L924) · The folder on your Mac holding your code repositories. Paths starting with ~/ are allowed.
- [Claude app](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L937) · The path to the Claude app on your Mac that opens when you tap Continue on your Mac for a Claude agent session.
- [Claude login](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L950) · The Claude Code login folder and the account it must be signed into for your agents' Claude sessions and Life's own Claude calls.

## profile

- [About me](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L965) · Adds Views and Health sections about you to people pages built from your memory.
- [Personas](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L980) · Lets Life write what each person is like and what patterns repeat between you and them.
- [Relationships](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L995) · Adds a Between us section to the pages of people close to you.
- [Monthly histories](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1010) · Sets the starting month from which Life writes a monthly history each night for everyone who has a page.

## devicesAndPairing

- [Connector](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1023) · The server on your Mac that lets this phone and paired apps talk to Life.
- [Remote access](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1039) · Lets your phone reach Life on your Mac when you are away from home Wi-Fi.

## mac

- [Update checks](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1053) · Lets Life check for updates and install them automatically.
- [Open at login](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1066) · Opens Life automatically when you log in to your Mac.
- [Backup](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1078) · Encrypted snapshots of your memory, settings, and voice recordings.

## developer

- [Agent wake delay](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1096) · How long new events must stay quiet before waking a waiting agent.
- [Voice summaries](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1112) · Enables the voice server's own built-in titles and summaries for recordings.
- [Transcriber](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1127) · Pins a specific transcription backend instead of picking one automatically from your spoken languages.
- [Voice server address](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1155) · Custom local address Life uses to talk to the voice server on your Mac.
- [T3 coding seat](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1168) · Uses your T3 Code app to run coding steps on your matters, along with the provider, model, and options each thread uses.
- [Life work threads](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1181) · Your two T3 Code threads for working on Life itself, one for look and screens and one for everything else.
- [Archived repos](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/wire/settings/setting-rows.json#L1194) · Archived GitHub repositories that Life should still read into memory.
