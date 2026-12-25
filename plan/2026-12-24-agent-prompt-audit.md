# Agent prompt baseline

At `0a40700434`, the catalog has 66 stages. This inventory covers the 30 Briefs and Cards stages and two indirect wake decisions. Word counts are source sizes, not tokens sent on each call. History columns show first and latest changes under the stage name across version files. Cases count baseline receipt outcomes. Check inline predecessors and the relevant diffs before changing each surface.

| Stage | Words | First / latest | Cases | Behavior to protect |
|---|---:|---|---:|---|
| agent-service-brief.v22 | 919 | ffd4a24688 / 19fee9785d | 27 | Worker authority, evidence, waits and closing. Keep outcome distinct from a card answer. |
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
| [memory-matter-observer.v21](https://github.com/eric-edouard/life/blob/6a206ef5436ab5aa5014bb870cb9e5fd40af36c4/prompts/memory-matter-observer.v21.md) | 4930 | 23f00dd2f8 / b3aa0b0a3c | 52 | Distinguish a reply from evidence the underlying goal was achieved. |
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

## Current assembly and repetitions

At `5d07b25a6c`, main v36 has 2,185 source words and 76 recorded cases. [Steer v3](../prompts/main-session-steer.v3.md) has 73 words and five cases. The earlier table records the pre-change baseline.

Measured with a disposable directory, synthetic three-letter owner name, no standing instructions, no recipient list, default worker brief and two reader servers. Used `rulesOf` (reminders use `briefText` directly), `readInForce` and `instructionsOf` in dispatch order. Counts split on whitespace. Changing the host argument from macOS to Windows gave identical word counts. This checks rendering only. Paths and account settings vary.

| Role and power | Own Life rules | Own Life assembled | Other Life assembled | Copies of voice |
|---|---:|---:|---:|---:|
| Main, full | 2,341 | 2,945 | 2,498 | 1 |
| Worker, full | 1,097 | 1,790 | 1,120 | 2 |
| Worker, reads | 1,097 | 1,277 | 1,054 | 2 |
| Reminder judge, full | 692 | 1,385 | 938 | 1 |

These are standing inputs sent to T3, excluding user messages, tool schemas, history and provider wrappers. No provider billing or latency improvement follows from word counts. Distinguish prompt cache hits from a reused conversation and a loaded process.

- **Remove one exact repeat.** The worker contract embeds `lifeVoice()` and `readInForce` supplies the same 91 words (468 UTF-8 bytes here) again. That is 5.1% of own full worker instructions and 7.1% of own reads. Keep one copy through fresh and resumed turns, including standalone packets that do not get pinned rules. Main and reminder dispatches rely on the second source. Preserve fresh scoped instructions and interruption level.
- **Correct the account of interruption.** Main v36 says later words wait behind the turn. A delivered steer can be answered during the turn. Keep independent handoff for work that needs its own lifetime, and the shared safety stop. Verify both a successful steer and an unavailable steer before changing this language.
- **Do not charge reference pages to every turn.** `owner-request-pages.ts` splits pages for retrieval. The 1,611 words of ask-pages do not appear in these measurements. Model stage fixtures exercise selected frames. They do not measure T3's whole instruction stack.

## Why these instructions exist

Compared the latest text change in each versioned family against its predecessor where available. For first versions, checked the introduction or extracted inline source. The commit column below identifies the consequential change. The earlier table gives the first and latest revisions for each family. Preserve the listed behavior in any shorter wording.

| Surface and trigger | Change and decision |
|---|---|
| Main, answer-first | `68a7a119ed` extracted the opening from code after an answer repeated a draft instead of answering. `84823bb73e` prioritized a phone-readable answer in the user's language. `ea23c34fee` routed made work to visible workers. `60590dbb1f` added conflicting-source checks, quick contacts and resolved links. Keep evidence and delegation separate from visual examples. |
| Worker, first-turn, default registration | `b16b474531` shortened the kickoff and retained scoped standing instructions. `f180062b80` restored delegation after slimming. `d3fc0ed26d` added transcript waits, `1af46b45b2` supplied quoted asks and the runtime host, `b83978788a` exposed subjects. `592bd594a6` introduced the default worker after role removal. Its text also identifies prior registrations in `newestWorkerOn`. Do not change that identity casually. |
| Worker action authority | `19fee9785d` replaced a blanket prohibition with an explicit standing-instruction exception for mail and messages. That paragraph overrides the default brief. Preserve exact scope, distinguish urgency from authority, and never infer approval from records. Changing send policy is outside this audit. |
| Steer and carried history | `da0c0077e5` extracted mid-turn text. `7a96c07106` extracted previous exchanges. `56a01d9e32` distinguished retained corrections from reusable authority and included outstanding work. `5d07b25a6c` scoped interruption to relevant work. Preserve amendments, follow-up delivery and outstanding receipts. |
| Setup and health | Setup's screen-specific interview came from inline text at `da0c0077e5`. `112b7ebf4b` named registered tools. `df25be44ce` linked the update screen and kept computer confirmation explicit. Keep both conditional. |
| Voice and owner rule | `68a7a119ed` versioned the existing voice file and extracted the attribution constant. `promptText` prepends owner-rule to model calls. `briefText` fills slots without it. Preserve this distinction and verify the assembled voice count. |
| Host access and refusal | `9e584ca333` exposed host capabilities to eligible turns. `ea23c34fee` clarified that only workers delegate. Preserve the actual host, check available access, and retain main's worker handoff route. |
| Moves and spending | `7a96c07106` moved the transfer and recovery lines out of code. Keep open cards, file state and the optional session link. `0408df6b65` named finish_assignment and `112b7ebf4b` named the restricted waiting tools. A waiting spend card still controls that assignment. |
| Request rules and self-check | `dd2ddb6796` removed the fixed one-hour to fourteen-day deadline range and compressed the phone preview. Preserve future deadlines and checking available evidence before asking. |
| Ask pages, push, visual backfill | `c539339c1b` excluded endless timers and animations. `8ac213bcac` differentiated an agent's explicit push choice from the main default. `df23ea76df` added optional visuals to a pending card. Keep these details on demand or in the separate backfill call. |
| Access, account and QR help | `ffd4a24688` updated answered and lapsed event names. `e55962215f` replaced pronouns with the owner slot. `0408df6b65` named read_chat_history. Preserve recovery instructions and actual tool names on their pages. |
| Sign-in and admin help | `40a135acf2` clarified domain-wide credential removal. `6d527c12a9` introduced the one-command approval and result check. Keep refusal scope, one execution and the distinction between approval and observed result. |
| Connector and event descriptions | `25cfe69d73` tightened draft and explicit approval wording for external clients. Event-message changed attribution at `e55962215f`. Revision requests switched to submitted requests at `d2eb4479af`. Leave connector authority separate and bind revisions to their original card. |
| Reminder judge | `39b2ab4c8b` introduced tell, quiet and wait. `18704255b4` addressed partial or conditional outcomes. Preserve the judge's role in deciding whether a changed outcome deserves a notification. |
| Matter observer and meaning waits | `b3aa0b0a3c` added a conditional wait section and a separate matching prompt. Keep time and person constraints. A possible hit can trigger judgment without authorizing action or changing a Matter. |

### Inline instructions and tools

- In `t3-runtime.ts`, `3f8020c3ef` exposed the restricted server list. `3dc4d1dd6c` introduced delegation and `270392c712` clarified child lifetime. `22436c5bb4` supplied skill paths after isolating provider configuration. `1ca746e133` supplied the picture return path and `658a0bcd0d` the Life page route. Keep those capabilities visible where available. A recipient allowlist applies only when supplied. Full non-main roles share runtime text, so check their actual tool list before claiming a capability.
- In `settle-agent-turn.ts`, the worker nudge names the current wait and finish tools (`0408df6b65`). The reminder nudge names its three dispositions (`39b2ab4c8b`). Keep these recovery lines off the normal path.
- The handoff and step tool descriptions changed in `5d07b25a6c`. Match a Matter by outcome, preserve verbatim words and separate context, distinguish assignment from confirmed monitoring, and check the goal before ending the last step. A tool description alone cannot prove the selected assignment is appropriate.
- Measure any subsequent changes using identical role, power, tools and synthetic tasks. Compare total uncached inputs per completed outcome, cache reads and time to first useful answer. Include a correction, an unrelated question, a failed wait and a refused action. The scope here excludes replaying every historical provider version or measuring a live device.

## Candidate checks

Main v37 replaces the obsolete claim that new words always queue. Keep the inline lookup versus worker distinction and require evidence before promising monitoring. All 76 standard cases and two answer-order cases passed. Three extra synthetic probes checked that the model separates a permit from connectivity help for the same person, joins a permit email to the existing chat goal, and distinguishes an assigned task from a confirmed watch.

Two v22 rechecks stopped on preparing a call and formatting a short subject respectively. Worker v23 clarifies both, retains authority and keeps the last step until proof reaches the goal. All 27 cases passed in one run. Live calls on synthetic data establish sampled behavior, not a failure rate. The worker contract already carries the voice paragraph, so omit the second copy in standing instructions for workers only. Direct and Matter recovery can add context. No claim of a net billing reduction.

Compared each recorded call with the same case input and model at `5d07b25a6c` using `log.input` in the recheck receipts. Worker inputs fell from 40,323 to 38,946 tokens over 27 cases (51 fewer each). Main inputs grew from 278,932 to 280,300 over 76 cases (18 more each). These samples exclude runtime tools, live history, digest deltas and the duplicate paragraph removed from worker dispatch.
