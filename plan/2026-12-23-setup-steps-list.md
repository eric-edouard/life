# One list of setup steps, worked out on the computer [REVIEWING]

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

`setupSteps`: an array in the whole `read_settings` only (no `key`, no `section`). A step that doesn't exist on this
computer is not in it. An older computer sends no list, and the phone then shows no card.

| Field | Meaning |
| --- | --- |
| `id` | The step, below |
| `label`, `gain` | Its name, and what the person gets |
| `state` | `needed`; `waiting` (opened at the computer, a person must act there); `working` (Life is busy with it); `done`; `broken` (was done and tested, and stopped); `skipped`; `unknown` (Life can't tell) |
| `isTested` | On `done`: Life saw it work, not only that it is set |
| `reason` | On `needed` or `broken`: one line, when Life knows one |
| `by` | Who can finish it: `phone`, `computer` or `life` |
| `canSkip` | False for the memory's AI alone |
| `macStep` | The Mac step that opens it at the computer, when there is one |

| id | Done when | Tested | Settled another way |
| --- | --- | --- | --- |
| `full_disk_access` (Mac) | the permission is there | yes | |
| `ai` | its integration works | yes | never |
| `power` | the system's permission is there | yes | `host.neverSleep` off |
| `unlock` (Mac) | installed and trusted | yes | |
| `reach` | the connector has an address others can reach | no | `connector` off |
| `backup` | set, its password readable | once a backup succeeded | `backup` off |
| `how_far_back` | `backfillFrom` is set, or there is nothing to read | no | |
| `agents` | an account is ready in T3 | yes | not listed while agents are off |
| `health`, `notifications`, `location`, `interview` | always `unknown`: the phone fills them | | |
| `google` | its integration works | yes | |
| `pendant` | the voice server knows one | once it was heard | `phone.noPendant` |
| `transcription` | as the Mac step | no | not listed without a pendant |
| `owner_voice` | the voice server knows the voice | yes | not listed without a pendant |
| `messaging` | one network works | yes | |
| `computer_screen` | on, with its permission | yes | |

Order: `full_disk_access`, `ai`, `power`, `unlock`, `reach`, `backup`, `how_far_back`, `agents`, `health`,
`notifications`, `google`, `location`, `pendant`, `transcription`, `owner_voice`, `messaging`, `computer_screen`,
`interview`. What Life can't do without comes first, then the order the phone's setup will use.

## Decisions

1. **States come from one pure function.** `setupStepStateOf(fact, { isOpened, isSkipped, wasDone })`: done wins over
   skipped; skipped over everything else; then waiting; then broken if it was done before, else needed. Connecting is
   `working` until it was seen working, and stays quiet (`done`) for a step that already was: a reconnect is no news.
2. **"Was done" is kept**, in `LIFE_STATE_DIR/setup-steps-done.json` (`{id: at}`), written when a read finds a step done
   and tested. No other fact tells "stopped" from "never worked". Skipping a step forgets it. The file missing means
   nothing was seen yet, which is true of an upgraded install until its first read.
3. **Skipped is a setting**, `setupSkipped`, an optional list of ids in settings.json (additive, category A), changed
   through `change_setting`, so no new tool and no second writer. Switches that already say no count as skipped too, so
   nobody answers twice.
4. **Mac steps stay as they are.** The list reads them and keeps their ids. `macSteps` still serves the Settings rows.
5. **The phone's own facts stay the phone's.** Whether an iPhone allows notifications is true of one phone, so the
   computer says `unknown` rather than remembering one phone's answer for another.
6. **Nothing here starts, opens or sends anything**, and no upgraded phone is sent through setup again.

## Work

- `wire/settings/setup-step-catalog.ts` and its words: ids, order, words, who, Mac step.
- `host/setup/setup-steps.ts`: the pure function, the facts, the record.
- `mac-steps.ts`: the integrations and opened state it already reads are shared, not read twice.
- `settings-view.ts`, `setting-tools.ts`: the field and its help.
- `core/settings.ts`, `setting-rows.json`: `setupSkipped`.
- `docs/glossary.md` (setup step, setup steps list), `docs/SCHEMA.md` (both stored facts).

Not here: any screen, the phone's decoding (#4907 adds it with its first use), a link per step (the id is the address),
testing notifications.

## Risks

- **An older build reads newer settings** after a rollback: `setupSkipped` must follow whatever the settings' strict
  schema does for other new optional keys. Checked against `rollback-shape.ts` before landing.
- **#4907 changes `power` and `backup` in `mac-steps.ts`.** This PR doesn't touch those lines and works before or after it.
- **The agents' read has a 30 KB budget.** The list goes in only if it fits; else the phone alone gets it.
- **A slow read**: the integrations are cached and already part of this read; the voice server's answer has its own
  short limit and becomes `unknown`.

## Checks

- The pure function: every state, and each pair that could be confused (first failure against a stop, reconnecting
  against first connecting, skipped against done).
- On made-up state: AI connecting is not done; Google signed out after working is broken with its reason; skip then undo;
  no pendant hides the voice steps; Windows has no `unlock` nor `full_disk_access`.
- `mcp-compat-gate`, `settings-complete`, `data-migration-gate`, `imports`, the reads budget, `what-leaves`.

## Milestones

- [ ] Plan reviewed · S01
- [ ] List built and tested · S02
- [ ] PR reviewed and landed · S03
