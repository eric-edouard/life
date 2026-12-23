# One list of setup steps, worked out on the computer [DONE]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/setup-list

## Goal

The phone can say, at any time and on any phone, what setup still lacks. One list on the computer answers it, in one
order, with one meaning per state. Settings' first screen ("Finish your setup", approved by the owner, #4907) is its first
reader. The phone's new onboarding will be the second, once the owner has picked its design. This PR draws nothing.

Seen as working: on a made-up install the whole `read_settings` answers `setupSteps`; signing in, stopping, skipping and
undoing each move the right step to the right state.

## Why today's reads are not enough

- `macSteps` holds only what is done at the computer, has no "skipped", and calls the AI and Google done while they are
  still connecting.
- `read_integrations` says what is broken now, not whether it ever worked.
- The phone keeps its skipped steps to itself, so a second phone asks again.

## The contract

`setupSteps`: an array in the whole `read_settings` (no `key`, no `section`), left out of the agents' 30 KB read. A step
that doesn't exist on this computer is not in it. An older computer sends no list, and the phone then shows no card.

| Field | Meaning |
| --- | --- |
| `id` | The step, below |
| `label`, `gain` | Its name, and what the person gets |
| `state` | `needed`; `waiting` (open at the computer, where a person must act); `working` (Life is busy with it); `done`; `broken` (a fact shows it worked before); `skipped`; `unknown` (Life couldn't tell) |
| `isTested` | On `done`: Life saw it work, not only that it is set |
| `reason` | On `needed` or `broken`: one line, when Life knows one |
| `undo` | On `skipped`: the one `change_setting` change that asks for it again |
| `by` | Who can finish it: `phone`, `computer`, or `life` while working |
| `isSkippable` | False for the memory's AI alone |
| `macStep` | The Mac step that opens it at the computer, when there is one |

| id | Done when | Tested | Broken when | Otherwise |
| --- | --- | --- | --- | --- |
| `full_disk_access` (Mac) | the permission is there | yes | | |
| `ai` | signed in and its host answers | no | | offline or an unread balance: `unknown` |
| `power` | the system's permission is there | yes | | never sleep off: `skipped` |
| `unlock` (Mac) | wanted, installed, this iPhone trusted | yes | half of it is missing | |
| `reach` | an address others can reach is set | no | | |
| `backup` | set, its password readable, on time | once one was made | one was made, and it stopped (the overview's rule) | off: `skipped` |
| `how_far_back` | a day is picked, or Life already has a memory | no | | |
| `agents` | an account is ready in T3 | yes | | T3 not answered yet: `unknown`; agents off: not listed |
| `google` | its integration works | yes | an account it holds stopped working | a failed check: `unknown` |
| `pendant` | the voice server knows one | once it was heard | | "No pendant": `skipped`; no answer: `unknown` |
| `transcription` | as the Mac step | no | | listed with a pendant, or while the voice server can't run without it |
| `owner_voice` | the voice is known | yes | | listed with a pendant only |
| `messaging` | one network works | yes | signed out, and it holds messages | a bridge not answering: `unknown` |
| `computer_screen` | on, with its permission | yes | | |
| `health`, `notifications`, `location`, `interview` | the phone knows | | | always `unknown` |

Order: `full_disk_access`, `ai`, `power`, `unlock`, `reach`, `backup`, `how_far_back`, `agents`, `health`,
`notifications`, `google`, `location`, `pendant`, `transcription`, `owner_voice`, `messaging`, `computer_screen`,
`interview`. What Life can't do without comes first, then the order the phone's setup will use.

## Decisions

1. **States come from pure functions over facts Life already reads.** Done wins over skipped, skipped over the rest, then
   waiting, then what the facts say.
2. **Nothing remembers that a step was done.** The first plan kept a file; the review showed it would call a switched
   engine or a source turned off on purpose broken, and miss what broke before the first read. Each `broken` above has its
   own fact; where none exists the step says `needed`. Settings' red cards already come first for those.
3. **What couldn't be read is `unknown`**, never "not set up": offline, a restart, a failed check.
4. **Skipped is a setting**, `setupSkipped`, an optional list in settings.json (additive, category A), so no new tool and
   no second writer. Its ids are plain strings, so a step retired later never stops the settings from opening. No list of
   settings shows it (`isUnlisted`): the steps themselves do. Switches that already say no read as skipped, each with its
   own `undo`.
5. **Facts, not Mac step statuses.** Those call a thing done when it is off by choice. The list takes from them only what
   is open at the computer, so it works before and after #4907.
6. **The phone's own facts stay the phone's**: whether an iPhone allows notifications is true of one phone.
7. **Nothing here starts, opens or sends anything**, and no upgraded phone is sent through setup again.

## Work

`core/gog.ts` keeps why an account's check failed, so no network no longer reads as signed out in this list, the
integrations or the computer overview. The `google` Mac step and Mac setup still ask to reconnect while offline, as before.

`wire/settings/setup-step-catalog.ts` (ids, order, words), `host/status/setup-steps.ts` (facts and states),
`setting-tools.ts` (the field), `setupSkipped` in `core/settings.ts` and `setting-rows.json`, the glossary.

Not here: any screen, the phone's decoding (Settings adds it with its first use), a link per step (the id is the
address), testing notifications.

## Risks

- **Rollback**: a build from before this one refuses a settings file that holds `setupSkipped`, as with every new setting.
  Only a downgrade by hand after a skip meets it.
- **A slow read**: the integrations are cached and already part of this read; the whole list is kept 15 s.

## Milestones

- [x] Plan reviewed (reshaped: eight findings, all taken) · S01
- [x] List built and tested · S02
- [x] PR reviewed · S03
