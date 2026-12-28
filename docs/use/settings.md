# The email report, and settings with no screen yet

How-to: get the nightly report by email from your phone, and turn on the parts of Life the app has no screen for.

## The report by email

The nightly report stays on your computer. To get it by email too, open **Settings › Interruptions › Alerts and
wording › Computer alerts** on your phone and tap **By email**. It goes from your own Google account to that same
address, once a night. If Google isn't connected yet, the same tap signs you in first.

Only a tap in the app turns it on. The same page turns it off.

## Before the settings with no screen

Where your code lives, older months and your past assistant chats each take a checkout of Life
(`git clone https://github.com/eric-edouard/life.git`, then `bun install`) and a Terminal.

Point the checkout at the app's data first, in the same Terminal. Without these two lines a command acts on the
checkout's own folders and the app never sees it:

```sh
export LIFE_OWNER_DATA_DIR="$HOME/Library/Application Support/Life/data"
export LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state"
```

`bun life settings list` shows every setting with what it does; `bun life settings set <key> <value>` changes one (or
several together), with `--said` saying why and `--yes` confirming a change that sends more off your Mac. After a
change, quit Life from its menu and open it again, so it reads the new settings.

## Where your code lives

Life no longer reads commits. This folder is where Life finds your repos (a matter's coding step works in a worktree of one), so name the one
holding them:

```sh
bun life settings set reposFolder '~/Code' --said "my repos" --yes
```

## Your devices in Screen Time

Life reads Screen Time from the Mac and from each iPhone or iPad that shares it. Turn on **Screen Time** under
**Your data** → **Enabled sources**, then name each device by its id (the folders in `~/Library/Biome/streams/restricted/App.InFocus/remote/`);
one left out shows as "iOS device":

```sh
bun life settings set deviceNames '{"ED032E56-…":"iPhone Duo","33DF71A7-…":"iPhone 17"}' --said "my devices"
```

## What was on your screen

Turn on **Remember the screen** under **Settings → Computer** and Life keeps the words of the window you are using, never
pictures, so you can ask "where did I read about the lease?". A Mac needs Screen Recording for Life in System
Settings. A Windows PC asks for nothing, but reads in one language: the first of your Windows languages that has text
recognition installed. If yours is missing, Life offers to add it.

Tap **Remember the screen** to see today: each window is a mark on your day.

- **To forget:** pick a time under **Forget recent screen**, check the windows listed, then tap **Forget**. For anything
  older, ask Life: "forget what was on my screen this morning", or "everything from Mail".
- **To exclude an app:** tap it. Tap it again to have Life read it again. **Other app** takes any name.

Life never reads password managers or private windows it can recognize, and reads nothing while a password field is in
use. Safari's private windows can slip through: exclude Safari to be sure. On Windows, Life has to ask the app you are in
about password fields, so an app that gets that wrong is still read. Apps running as administrator are never read.
Turning the switch off stops it at once and keeps what is there.

## Older months

```sh
bun life memory historical-units --from 2026-01-01 --to 2026-09-30
```

Each night reads the last 7 days. Older months can be collected for search without model calls, one month at a time;
their end must be before those 7 days. Omit the dates to collect every available month. Collection reports unavailable
sources and uncertain time zones. The model backfill starts from the day picked under setup's "How far back".

## Personal add-ons

```sh
bun life settings set personal.personas true personal.relationships true personal.aboutMe true --said "add-ons on"
```

Parts of Life about you and the people close to you, each off until you turn it on.

- `aboutMe`: the Views and Health sections of pages.
- `relationships`: the Between us section of the pages of people close to you.
- `personas`: what each person is like and what repeats between them and you, read weekly.
- `histories`: `'{"from":"2026-09"}'`. Each night Life summarises, once, every finished month from `from` on between you
  and each person with a page, from your one-to-one chats and mail; a month is read again only when its messages
  change. Your assistant sees it on each person's page. Before turning it on or moving `from` back,
  `bun life memory histories --from 2026-09` prints how many people, months and model calls that is, calling no model.

With `histories` on, a person's page can also show a portrait: one picture, what they are like with you and your years
together. Only Claude draws it, so with another memory provider there is none until you pick Claude for it:

```sh
bun life settings set portraitEngine claude --said "draw the portraits with Claude" --yes
```

## Memory language

```sh
bun life settings set memoryLanguage French --said "write my memory in French" --yes
```

The language Life writes your memory in (titles, facts, pages, summaries). Absent: English. Quotes stay in the language they were said in. Already written memory is not rewritten.

## Voice naming

```sh
bun life settings set voiceNaming true --said "guess the voices"
```

Off until you set it. Each night Life guesses who the voices nobody named are, for the parts of long conversations
recorded in person, at most 40 calls. A guess is only stored; it needs a voice server that serves `/speakers/voices`.

## Your claude.ai and ChatGPT history

```sh
bun life settings set backfillEngine codex --said "imports on Codex" --yes
bun life import ~/Downloads/claude-export.zip --dry
bun life import ~/Downloads/claude-export.zip
bun life import --continue claude
```

Download your data from claude.ai or ChatGPT and give Life the .zip as it came, or its unzipped folder (a large ChatGPT
export comes as several `conversations-000.json` files: Life reads them as one). The optional `backfillEngine` selects the runner for
imports and historical model backfills; without it they use `engine`. `backfillFrom`, the day picked under setup's
"How far back", starts the backfill. Codex uses your subscription quota, while an
API engine uses its paid credits. This setting leaves the nightly runner unchanged.

The dry run keeps nothing and calls no model; it says how many conversations are new, how many Life has and what
reading them uses. The import waits while Life updates its memory. If it stops partway (a restart, an empty quota),
`--continue` goes on and reads only what is left; one import runs at a time. A new file takes the place of an import that
stopped. When some conversations can't be read, the import ends and says how many. A newer export imports the same way:
Life keeps every export as it came, never replacing an older one, so a conversation you deleted in the app stays in Life.
Each conversation reads at its latest version, and the real import judges in batches of ten only the new conversations
and those whose beginning changed. A failed Codex call waits for a retry.
Life collects the older messages it touched and updates search without reading them for facts. Any conversation, even
one Life did not keep, can be read back whole by its id.

Next: [back up and restore](backup.md).
