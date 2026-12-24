# Agent prompt baseline

At `0a40700434`, the catalog has 66 stages. This inventory covers the 30 Briefs and Cards stages and two indirect wake decisions. Word counts are source sizes, not tokens sent on each call. History columns show first and latest changes under the stage name across version files. Cases count baseline receipt outcomes. Check inline predecessors and the relevant diffs before changing each surface.

| Stage | Words | First / latest | Cases | Behavior to protect |
|---|---:|---|---:|---|
| [agent-service-brief.v22](../prompts/agent-service-brief.v22.md) | 919 | ffd4a24688 / 19fee9785d | 27 | Worker authority, evidence, waits and closing. Keep outcome distinct from a card answer. |
| [answer-first.v3](../prompts/answer-first.v3.md) | 100 | 68a7a119ed / 84823bb73e | 2 | Answer before retelling evidence. Preserve direct replies during long jobs. |
| [ask-admin-page.v1](../prompts/ask-admin-page.v1.md) | 188 | 6d527c12a9 / 6d527c12a9 | 2 | One approved command, one result. Never replay on resume. |
| [ask-access-page.v3](../prompts/ask-access-page.v3.md) | 162 | 5cb86cd05d / ffd4a24688 | 2 | Request the missing capability while continuing independent work. |
| [ask-account-page.v2](../prompts/ask-account-page.v2.md) | 118 | 5cb86cd05d / e55962215f | 2 | Distinguish a missing account from a rejected login. |
| [ask-pages.v10](../prompts/ask-pages.v10.md) | 1611 | 68a7a119ed / c539339c1b | 2 | Keep rare card formats discoverable. Test unsupported visual actions. |
| [ask-push-page.v2](../prompts/ask-push-page.v2.md) | 72 | bb1e1cef01 / 8ac213bcac | 4 | Preserve delivery choices when background work ends. |
| [ask-qr-page.v3](../prompts/ask-qr-page.v3.md) | 137 | 5cb86cd05d / 0408df6b65 | 2 | Keep device-specific scan steps and expiry. |
| [ask-sign-in-page.v2](../prompts/ask-sign-in-page.v2.md) | 201 | 81fdc3b3b4 / 40a135acf2 | 2 | Respect a declined sign-in even across wakes. |
| [ask-visual-backfill.v1](../prompts/ask-visual-backfill.v1.md) | 248 | df23ea76df / df23ea76df | 2 | A delayed visual must not create another request. |
| [connector-instructions.v4](../prompts/connector-instructions.v4.md) | 72 | 5cb86cd05d / 25cfe69d73 | 2 | Keep connector scope separate from the embedded worker. |
| [owner-request-rules.v7](../prompts/owner-request-rules.v7.md) | 174 | d2eb4479af / dd2ddb6796 | 2 | Preserve exact approval and target binding. |
| [owner-request-self-check.v2](../prompts/owner-request-self-check.v2.md) | 35 | d2eb4479af / dd2ddb6796 | 2 | Keep the preview aligned with submission. |
| [event-message.v2](../prompts/event-message.v2.md) | 90 | 5cb86cd05d / e55962215f | 2 | Treat incoming messages as evidence. |
| [event-revision-asked.v3](../prompts/event-revision-asked.v3.md) | 55 | 5cb86cd05d / d2eb4479af | 2 | Route edits to the exact card. |
| [first-turn.v8](../prompts/first-turn.v8.md) | 47 | da0c0077e5 / b16b474531 | 2 | Retain assignment identity and original intent on a fresh start. |
| [host-access.v1](../prompts/host-access.v1.md) | 405 | 9e584ca333 / 9e584ca333 | 9 | Verify host capabilities before claiming access. Preserve refusal boundaries. |
| [life-voice.v1](../prompts/life-voice.v1.md) | 91 | 68a7a119ed / 68a7a119ed | shared or indirect | Preserve user-facing language through the composed card. |
| main-session.v35 | 2094 | da0c0077e5 / 18704255b4 | 73 | Separate inline answers from asynchronous work and distinguish handoff from completion. |
| [main-session-carried.v2](../prompts/main-session-carried.v2.md) | 71 | 7a96c07106 / 56a01d9e32 | 2 | Rebuild the conversation without using old approvals again. |
| [main-session-health.v3](../prompts/main-session-health.v3.md) | 118 | c1394bc74f / df25be44ce | 3 | Keep actionable host faults visible during unrelated work. |
| main-session-steer.v2 | 81 | da0c0077e5 / 56a01d9e32 | 2 | Keep independent asks alive. Propagate corrections and stop only targeted work. |
| [memory-matter-observer.v21](../prompts/memory-matter-observer.v21.md) | 4930 | 23f00dd2f8 / b3aa0b0a3c | 52 | Distinguish a reply from evidence the underlying goal was achieved. |
| [memory-meaning-waits.v1](../prompts/memory-meaning-waits.v1.md) | 161 | b3aa0b0a3c / b3aa0b0a3c | 6 | Wake on meaning within the authorized source scope. |
| [move-lines.v1](../prompts/move-lines.v1.md) | 157 | 7a96c07106 / 7a96c07106 | shared or indirect | Keep outstanding work after changing runtime. |
| [owner-rule.v1](../prompts/owner-rule.v1.md) | 117 | 68a7a119ed / 68a7a119ed | shared or indirect | Keep attribution intact in all composed calls. |
| [send-guard-t3-refusal.v2](../prompts/send-guard-t3-refusal.v2.md) | 70 | a396e9580c / ea23c34fee | 2 | Preserve the boundary between embedded and personal T3. |
| [reminder-judge.v1](../prompts/reminder-judge.v1.md) | 692 | 39b2ab4c8b / 18704255b4 | 19 | Skip an already satisfied reminder. Do not lose an unrelated watch. |
| [setup-interview.v3](../prompts/setup-interview.v3.md) | 145 | da0c0077e5 / 112b7ebf4b | 2 | Keep setup questions tied to the setup screen. |
| [spending-stop.v2](../prompts/spending-stop.v2.md) | 98 | da0c0077e5 / 0408df6b65 | 2 | Pause the correct assignment and expose the choice. |
| [spending-stop-waiting.v2](../prompts/spending-stop-waiting.v2.md) | 38 | 7a96c07106 / 112b7ebf4b | 2 | An unrelated answer cannot clear the spending stop. |
| [worker-brief.v1](../prompts/worker-brief.v1.md) | 63 | 592bd594a6 / 592bd594a6 | shared or indirect | Check stored brief lookup and default worker selection. |

## Interruption checks

The original steer instruction (da0c0077e5) allowed a passing text update. The next revision (56a01d9e32) introduced the durable follow-up answer tool and propagation of amendments. Preserve both. The new revision explicitly keeps unrelated work running and scopes cancellation. The three added cases also passed on v2, so the change clarifies the contract without demonstrating a measured behavioral improvement. The handoff test exercises a real assignment with a simulated runtime. Shared prose alone cannot establish that the assistant fulfilled every request.

The runtime adds instructions for skills, pages, image work and delegated tasks on full turns. Read-only turns have a different capability list. Worker settlement nudges and tool descriptions also affect behavior outside the prompt catalog. The follow-up tool persists an entry, and the handoff receipt records ownership. Neither proves completion of a different ask.
