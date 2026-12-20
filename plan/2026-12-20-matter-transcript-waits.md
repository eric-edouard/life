# Matter waits for relevant transcripts [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/matter-call-transcript-wake-wait

A worker should decide whether a conversation could change its work and defer that judgment until it can check the evidence. A call notice alone may leave the outcome unknown.

## Milestones

- [x] Trace · Canonical Matter waits clear the assignment filters. The Matter scheduler already reads closed conversations via explicit voice filters and delivers a turn ref in matter.woke. A chat filter alone cannot promise call.ended here.
- [x] Guide · Update the shared worker brief v15 to v16 (approved) and align wake tool help. Use a scoped voice time window, effectiveAt to cover eligible late arrivals, a separate waitId to preserve other work and a useful fallback. Read available evidence, revisit the decision on wake, keep unknowns and attribution explicit. No new scheduler, authority, stored schema, automatic matching or sends.
- [x] Prove · Run synthetic model cases for pending and irrelevant or resolved evidence, plus a real Matter wait through the wake loop with open, closed and unrelated recordings. Verify refs only, no duplicate, continued fallback and other waits. Run relevant existing prompt and wake tests, regenerate prompt receipts and docs.

The worker chooses whether and how to wait. Show channel availability in the short tool description, with exact inputs and limits discoverable in help.
Review found a limit on late arrivals. In requests-only mode the first eligible turn bounds dispatch even with effectiveAt. Keep that boundary and exercise the earlier end through routing and deadline dispatch. Check that the worker can use a fallback to read available evidence without an event. A failed or unavailable recording must leave a finite way to reassess. Reverting guidance leaves existing waits intact.

## Outcome

All 16 live model cases on fabricated inputs passed, including a pending call, a closed conversation, a deadline read and an unrelated missed call. The local worker test exercised discovery, rejection with Voice off, scheduling via the registered tool and dispatch of a turn reference or a deadline to a simulated runtime. 118 focused checks passed. Independent review of the exact revision and publication are tracked separately.
