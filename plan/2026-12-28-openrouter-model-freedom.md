# Any OpenRouter model, with an honest retention mark [DONE]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/openrouter-user-billing
PRs: #6213 (reused as the first change)

## Goal

The owner's decision (28 Dec 2026): the person chooses any OpenRouter model, whether or not its hosts promise zero
retention. Life makes the difference clear in the model selector and suggests an alternative. It never blocks or warns twice.
This replaces the rule limiting OpenRouter to hosts listed for zero retention (8 Nov 2026) and the block on Anthropic and OpenAI hosts.

Done when: Claude Opus 5.6 can be picked for memory and for agents on iPhone and Android, shows "May keep a copy", and answers;
an unmarked model never reaches a host without an explicit no-retention promise found in the catalog.

## Facts checked (28 Dec 2026, live)

- `GET /api/v1/endpoints/zdr` (public, no key) lists model and host with `safety_retention`. No row: no promise. `/models/<id>/endpoints` carries no retention field.
- 189 listed models fit Life's needs once `~` aliases, `:batch` and `:free` are left out: 110 have a host that reports no routine storage, 25 only hosts with `safety_retention: true`, 54 no row.
- `zdr: true` alone still reached Google for a model whose only hosts are `safety_retention: true`. Host pinning is needed.
- `data_collection: "deny"` answered on Claude Opus 5.6, Qwen4 Max, Kimi K3.2 Flash and Gemini 3.5 Flash Lite. It stays on every request.
- The store step `retired-openrouter-models` rewrites every OpenRouter agent model but Flash back to Flash at start.
- `openrouter.model` already accepts any `author/model` id. The catalog list is what limits it.

## Decisions

1. **Retention of a model** comes from the catalog in one server function: `nothing` (at least one host with `safety_retention: false`),
   `flagged` (only hosts with `true`), `noPromise` (no row, or no explicit flag), `unknown` (catalog not read). It is sent with each model
   as `retention`. The phones never derive it.
2. **One routing decision, taken right before sending.** `readOpenRouterRoute(model, speed)` returns either the hosts and the exact `provider` object, or a
   pause with its reason. `askRoutes` calls it for every OpenRouter request; settings only carry model and speed, and `openRouterRouteFor` stops
   embedding hosts. A route that names hosts (the pinned judge, a developer's override) has them intersected with the decision, never trusted.
   - A model with healthy no-retention hosts uses only those, with `zdr: true`, accepted or not.
   - Otherwise an accepted model uses its healthy hosts, without `zdr`.
   - Otherwise it pauses. `data_collection: "deny"`, `only` and no fallback are on every request. The Anthropic and OpenAI host blocks go.
   - A model whose no-retention hosts are only unhealthy right now fails as today (no host), and does not turn into a pause or use a retaining host.
   - Catalog not readable: Flash keeps its fixed hosts, the one exception. Any other model waits. A loaded catalog overrules the fixed hosts.
3. **Acceptance is one write with the choice.** `change_setting` takes an optional `acceptsRetention: <model id>`, valid only on an owner app's tap
   (`isOwnersApp`, no `said`), and only for a model that this same change selects or that is already selected (to accept a paused one).
   `setSettings` writes the selection and adds the id to `openrouter.mayKeepCopy` in the same locked write; a refused or failed change stores neither.
   The key is in `NOT_SETTINGS`: no screen, Ask Life, worker or CLI change can write it. The gate keeps refusing, by words, a change that widens what leaves; his tap in the selector is the confirmation.
   It is a list of model ids, and one acceptance covers every use of that model; the model's page says "For memory and agents".
4. **A pause is like being offline, never lost work.** `askRoutes` throws `model_paused` before any host. `attempt` in `run.ts` rethrows that one name, so
   a run stops instead of counting its items failed. The nightly and the backfill ask the same decision before starting, and treat a
   `model_paused` failure as they treat an offline one: no try spent, no failed week, no mail. Voice returns `waits()` with its own words.
   Memory AI says "<model> may now keep a copy. Life stopped using it." with "Keep using it" and "Choose another". A model
   saved under the old promise lands here too: asked, never assumed.
5. **Agents, checked twice from the same decision.**
   - Before each turn `requireT3Selection` resolves the `pi` model through decision 2 and refuses with a `model_paused` reason (`catalog unknown`: `check_unavailable`, retried as today).
   - It then writes that model's route to `openrouter-routes.json` in Life's Pi home: atomically, private, `{ [model]: { provider, until } }`, `until` the snapshot's own `fetchedAt` plus the catalog TTL, never a new hour.
     While a turn runs the server refreshes the catalog before `until`, renews the entry, and removes it when the new evidence or a settings change withdraws permission. A failed refresh lets it expire.
   - The Pi extension (T3 patch 0014) reads the file on every request, by the payload's own model. Valid: it sets that `provider`. Missing, malformed, expired or
     another model: it replaces the whole payload with one that has no messages, no tools and a model id that does not exist, so OpenRouter answers 400 and none of his words leave.
     It never throws, because Pi catches a throw and sends the original payload.
   - The store step converts only the old alias `flash`; every other OpenRouter model stays.
   - `model_paused` is resumable like `check_unavailable`: Ask Life keeps the ask with Continue and a link to the model's choice, live and as stored
     (`presentPrePromptRefusal`, `isInterrupted`). A worker's claim already rolls back, so its wake stays due.
6. **Agent choices offer only what Pi can run.** `agentChoicesOf` joins each T3 model of the `pi` instance with its `retention`, tier, price and maker from the
   catalog. The phones stop inventing slugs. A selected model missing from either list stays shown by its name with "Couldn't check", never as Flash.
7. **Selector (28 Dec design, wording updated 31 Dec to reflect OpenRouter’s exception):** one line, "What you send isn’t normally stored. Some models are marked “May keep a copy”."; the mark is a copy glyph and
   "May keep a copy" on the row; models that report no routine storage come first in each group. A model's page draws the same two made-up lines "While it works" and
   "After it answers": they fade for the usual zero-retention case, they stay otherwise. Marked: one row "Also strong, not normally stored", picked on the phone from the list it
   already has (same maker, then nearest price, same tier). `flagged` says "The company running it may keep any message to check for abuse."; `noPromise` says "The company running it
   can hold on to what Life sends." No retention time, since the API gives none. Tapping "Use <model>" is the acceptance. No second warning.
8. **Claims:** "Not normally stored" for OpenRouter follows the chosen model in Memory AI, Data sharing, provider words and status words. `SECURITY.md`,
   `.claude/rules/models-and-prompts.md`, `docs/operations.md`, `docs/product.md`, `docs/glossary.md` and the setting's own info change in the same PR.

Unchanged: Flash stays the default, evaluation's judge stays on its pinned model, cloud speech stays on zero retention, the development replay stays on Flash.

## Contract between server and phones

- `read_settings` `openRouterModels[]`: today's fields, plus `retention` (`nothing`, `flagged`, `noPromise`, `unknown`) and `isAccepted` (boolean). It lists every
  eligible model, and always the one memory uses, even when the catalog lost it. `hostCount` and `hosts` count the hosts Life would use.
- `read_settings` `openRouterPauses[]` (absent when none): `{ use: "memory" | "agents", model, name, reason: "retention" | "unchecked" }`. `unchecked` offers no acceptance: Life tries again itself.
- Agent choices, each model of the `pi` instance: `openRouterModel` (the id in `openRouterModels`), `retention`, `isAccepted`. `id` stays T3's own slug and is what is saved.
- `change_setting`: optional `acceptsRetention` (an `openRouterModels` id) beside `changes`. Sent only by the tap on "Use <model>" or "Keep using it" for a `flagged` or `noPromise` model.
- An unknown `retention` value, or none, reads as `unknown` on the phones.

## Checks

- Routing, each input class: explicit false, explicit true, missing flag, no row, mixed hosts, only unhealthy no-retention hosts, no catalog; each with and without
  acceptance. Assert the exact `provider` sent, and that no request is made when paused. A route built while warm is reused after the catalog changes.
- An accepted model that regains a no-retention host uses it.
- Acceptance: a cancelled draft and a failed validation store neither value; two saves at once keep both; `said`, a worker, Ask Life and a paired agent are refused;
  a model other than the one selected is refused; accepting an unchanged paused selection works.
- Pause: more paused ticks than the normal retries allow, a restart, then accept or switch: the nightly and the skipped-week counter are untouched and the original work completes. Voice waits and resumes.
- Pi at the HTTP boundary, with a local server recording bodies: valid, missing, malformed, expired, another model, resumed turn, compaction. In each refusal the body holds none of the prompt.
- An almost expired catalog followed by a failed refresh stops at `until`. An Ask Life request paused, then Life restarted, then the model accepted: Continue finishes the original ask.
- Store step: old `flash` converts; an Opus selection survives a normal restart. Project and role overrides are checked by their own model.
- Both phones: list, marked page, unmarked page, paused, couldn't check, in light and dark; iPhone Duo; large text; Reduce Motion.
- Live: one harmless call on Opus 5.6 for memory's route and one agent turn; Flash's route unchanged.

## Milestones

- [x] Plan reviewed · D01
- [x] Server, settings and memory routing · D02
- [x] Agents: Pi extension and store step · D03
- [x] iPhone selector · D04
- [x] Android selector · D05
- [x] Claims and docs · D06
- [x] Reviewed, proven on screens, landed (#6213) · D07
