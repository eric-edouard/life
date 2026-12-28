# Any OpenRouter model, with an honest retention mark [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/openrouter-user-billing
PRs: #6213 (reused as the first change)

## Goal

The owner's decision (28 Dec 2026): the person chooses any OpenRouter model, whether or not its hosts promise zero
retention. Life makes the difference clear in the model selector and suggests an alternative. It never blocks or warns twice.
This replaces the rule "OpenRouter only on hosts it lists as keeping no data" (8 Nov 2026) and the block on Anthropic and OpenAI hosts.

Done when: Claude Opus 5.6 can be picked for memory and for agents on iPhone and Android, shows "May keep a copy", and answers;
an unmarked model never reaches a host without an explicit no-retention promise found in the catalog.

## Facts checked (28 Dec 2026, live)

- `GET /api/v1/endpoints/zdr` (public, no key) lists model and host with `safety_retention`. No row: no promise. `/models/<id>/endpoints` carries no retention field.
- 189 listed models fit Life's needs once `~` aliases, `:batch` and `:free` are left out: 110 have a host that keeps nothing, 25 only hosts with `safety_retention: true`, 54 no row.
- `zdr: true` alone still reached Google for a model whose only hosts are `safety_retention: true`. Host pinning is needed.
- `data_collection: "deny"` answered on Claude Opus 5.6, Qwen4 Max, Kimi K3.2 Flash and Gemini 3.5 Flash Lite. It stays on every request.
- The store step `retired-openrouter-models` rewrites every OpenRouter agent model but Flash back to Flash at start.
- `openrouter.model` already accepts any `author/model` id. The catalog list is what limits it.

## Decisions

1. **Retention of a model** comes from the catalog in one function: `nothing` (at least one host with `safety_retention: false`),
   `flagged` (only hosts with `true`), `noPromise` (no row), `unknown` (catalog not read). It is sent with each model as `retention`. The phones never derive it.
2. **Accepted models:** `openrouter.mayKeepCopy`, a list of model ids. The phone adds the id before it saves a marked model, on the same tap.
   A list, not a flag: memory and each agent can run different models. Changing model cannot carry an old acceptance to another one.
3. **Memory and voice routing:** a model with no-retention hosts uses only those (`only`, `zdr: true`), as #6213 does. Otherwise, an accepted
   model uses its healthy hosts, without `zdr`. Otherwise nothing is sent. `data_collection: "deny"` and no fallback stay everywhere.
4. **Pause:** in that last case the call fails with its own reason, work waits like it does with no key, and is never dropped or counted as an empty answer.
   Memory AI says which model stopped and offers the selector. A model saved earlier under the old promise is treated the same way: asked, never assumed.
5. **Catalog not readable:** Flash keeps its fixed hosts (#6213's documented limit). An accepted model needs its host list, so it waits. The selector shows "Couldn't check".
6. **Agents:** the server writes the accepted ids and each chosen model's no-retention hosts in Life's Pi home. The Pi extension (T3 patch 0014) reads that file on each
   request: hosts pinned with `zdr: true`, or an accepted model without `zdr`. File missing or model absent from it: `zdr: true` as today. The
   Anthropic and OpenAI `ignore` goes. The store step keeps other OpenRouter models and still converts the old name `flash`.
7. **Selector (design shown to the owner on 28 Dec, then "full send"):** one line, "Models keep nothing you send, unless marked."; the mark is a copy glyph and
   "May keep a copy" on the row; models that keep nothing come first in each group. A model's page draws the same two made-up lines "While it works" and
   "After it answers": they fade when nothing is kept, they stay otherwise. Marked: one row "Also strong, keeps nothing" (same maker first, then nearest price, same
   tier). `flagged` says "Its safety checks can keep messages they flag."; `noPromise` says "The company running it can hold on to what Life sends." No retention time, since the API gives none.
8. **Claims:** "Keeps no data" for OpenRouter follows the chosen model in Memory AI, Data sharing, provider words and status words. `SECURITY.md`,
   `.claude/rules/models-and-prompts.md`, `docs/operations.md`, `docs/product.md` and the setting's own info change in the same PR.

Unchanged: Flash stays the default, evaluation's judge stays pinned, cloud speech stays on zero retention, the development replay stays on Flash.

## Checks

- Routing, each input class: explicit false, explicit true, missing flag, no row, no catalog; each with and without acceptance. Assert the exact `provider` sent, and that nothing is sent when paused.
- A model that loses its last no-retention host pauses, and resumes once accepted or switched, with its waiting work done.
- Acceptance of one model does not open another, and memory's choice does not open an agent's model.
- Pi extension: pinned, accepted, missing file. Store step: an Opus selection survives a restart.
- Both phones: list, marked page, unmarked page, couldn't check, in light and dark; iPhone Duo; large text; Reduce Motion.
- Live: one harmless call on Opus 5.6 for memory's route and one agent turn; Flash's route unchanged.

## Milestones

- [ ] Plan reviewed · D01
- [ ] Server, settings and memory routing · D02
- [ ] Agents: Pi extension and store step · D03
- [ ] iPhone selector · D04
- [ ] Android selector · D05
- [ ] Claims and docs · D06
- [ ] Reviewed, proven on screens, landed · D07
