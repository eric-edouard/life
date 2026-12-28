# OpenRouter pause audit

A pause means the model did not receive the request. This audit follows the callers of `step.ask`, `run.ask`, `askOnce` and `askRoutes`, including optional calls and injected observer functions. Paths below start in `apps/server/src` unless stated otherwise.

| Caller | What happens when the model pauses |
| --- | --- |
| `models/providers/api-routes.ts`, `models/llm.ts` | Check before the first send and each retry. A pause escapes host retries. The log records the reason. Only a timeout qualifies for the extra call. |
| `memory/runs/run.ts` | The call count increments after an answer. The attempt rethrows a pause before counting failure. Workers stop taking batches. The enclosing run records offline. |
| `memory/appointments/build-appointments.ts`, `memory/communication-styles/communication-styles.ts`, `memory/episodes/episodes.ts`, `memory/intake/imports.ts`, `memory/ledger/pick-icons.ts`, `memory/observations/extract.ts` | The batch or attempt propagates the pause. Unanswered work gets no result and remains due. |
| `memory/pages/pages.ts`, `memory/pages/project-situations.ts`, `memory/pages/situations.ts`, `memory/people/closeness-writer.ts`, `memory/people/store-reply.ts`, `memory/units/message-files.ts` | The pause reaches the surrounding step. No page, relationship, reply or file result is written for the unanswered call. Local file catches do not wrap the model. |
| `memory/pages/page-pass.ts`, `memory/owner-requests/ask-visual-backfill.ts` | Stop taking work. Keep the input due without increasing its failure count, delaying it or saving an empty visual. |
| `memory/observer/owner-step-look.ts` | Both the first call and the follow-up propagate the pause before marking a batch tried. |
| `memory/observer/matter-observer.ts`, `matter-arrival.ts`, `meaning-waits.ts`, `matter-sweep.ts`, `matter-episodes.ts` in the same folder | The observer propagates a pause even on its second call. Arrivals and meaning checks spend no try and stamp nothing seen. A sweep writes no failed look or backoff. Episodes stay due. |
| `memory/observer/learn-skills-writer.ts`, `host/night/matter-night.ts` | Keep the cursor, end offline and propagate the pause through the nightly catches. |
| `memory/matters/rule-matches.ts`, `apply-instruction.ts` in the same folder | Save the instruction once. Report matching paused. Keep its ID and the original open matter IDs in state. The nightly sweep retries only still-open, eligible matters after checking the instruction still applies. Replacements, deletions and Undo win. |
| `host/watcher/chat-filter-reader.ts`, `host/messaging/chat-filters.ts` | Return the hourly call reservation. Cool down without charging a chat a content failure. |
| `host/watcher/message-translator.ts`, `host/messaging/translate-text.ts` | Background rows stay wanted with a later retry and unchanged tries. An interactive translation returns the error to the caller. |
| `host/life-thread/first-message.ts`, `personal/histories.ts`, `personal/personas.ts` | The attempt rethrows. An unanswered greeting, month, story or persona stays unwritten. The file-read catches are independent. |
| `models/voice-model-call.ts`, `host/status/hey-life-request-end.ts` | Voice work waits. The optional live end-of-speech check returns no decision, just as on its timeout. It has no durable job or try count. |
| `models/describer.ts`, `host/watcher/describe-photos.ts` | Photos use only the local vision transport. No OpenRouter request or retention pause is involved. |
| `memory/runs/tally.ts` | The pinned Flash judge propagates an unavailable route without producing a grade. |
| Repository scripts `scripts/evals/compare-observer-prompts.ts`, `scripts/evals/prompt-versions.ts`, `scripts/evals/replay-outside.ts` | Synthetic evaluations report case errors and do not advance production state. The outside replay proxy refuses a request without a current no-retention Flash route. |
