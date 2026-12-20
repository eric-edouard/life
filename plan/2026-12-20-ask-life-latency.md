# Ask Life first words [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/warm-life-session

Make time spent composing useful and give a direct answer or early, specific feedback from the selected model. Keep the existing thread design and one real turn.

1. Reuse empty Ask Life presence on first focused text or dictation in the Life composer, excluding chats and edits. Coalesce bursts. Keep foreground presence. Never pass draft content, wait on a warmup to send, or retry abandoned work.
2. For the main instance, even before registration or with an obsolete thread, warm only the shared T3 server, authenticated RPC connection and selected provider readiness (including the existing refresh on refusal). No registration, stale thread access, inference, prompt, credentials for tools, actions or model switch. T3 has no promptless provider attach. Keep fresh selection and authority checks and detach at Send and turn end. A failed hint cannot veto Send.
3. With owner approval for v17, recheck a main brief that leaves quick answers alone and asks for a concrete sentence about the decision before investigation, then useful findings. Use existing live public text and safe steps. No reasoning contents. Preserve the final answer alone.
4. Check synthetic presence, stale and stopped sessions, provider refusal, permission boundaries, iOS trigger and text/step/final ordering. Use CLI synthetic data only. Compare cold and prepared T3 readiness separately from model time and measure first public words, tool order and finish on simple and investigative asks. Report any gaps and avoid extrapolating to phone latency. Revert the change if it delays asks or leaks context.

## Milestones
- [x] Prepare · D01
- [x] Early replies · D02
- [x] Measure · D03

## Outcome

Independent plan review passed. Keep the provider boundary in T3. The phone coalesces presence per pairing for 15 seconds. The host checks only the instance, with no model request or access to a conversation. A cold T3 catalog initially reported an unchecked provider, so interactive checks refresh once and read the catalog again. Polls stay read-only.

Local CLI, isolated embedded T3 on macOS, fabricated inputs, Claude Opus 5.5 medium. Times below are milliseconds. No phone, network transit from a phone, live memory, or production tools. Model times start at runtime talk and end at public Life lines and run completion. These small samples illustrate the behavior.

- Fresh T3 processes, interactive readiness on Send cold 3947, 5356, 3271, 5922. With completed presence 6, 7, 6, 14 after doing 3290, 3758, 3858, 4994 ahead of Send. One extra test launch failed on a reused port and was repeated with separate ports.
- Two orders of v16 and v17 on fresh threads with the same quoted fees, allowing only reads of the two synthetic files. First words v16 7051, 6231 (after tools), v17 2431, 2969 (before tools). Completion v16 7086, 6298, v17 7706, 6771. Both found that 120 shipments at 8 plus 120 monthly and 90 setup beats 20 plus 80 monthly by 870 per year. Only the answer remained. First words on subtracting 25 minutes from 12:45 were 2623, 1667 vs 1822, 1404. All answered 12:20 directly.
- Final runtime with an earlier v17 draft, fresh cold and prepared processes. Readiness plus first investigation words 6021 and 1889. First tool steps followed at 6568 and 2315. Direct follow-ups on new threads took 1454 and 1541 to first words.
- Exploratory hidden OK turn on an earlier draft, followed by normal provider detach and resume. Each warmup consumed about 39k input tokens including cache reads. First words on the next asks took 5559 and 9515 versus 2095 and 6827 without it. Omitted from the implementation.
- All 14 main-session, 2 answer-first and 16 agent-service-brief prompt cases passed on synthetic inputs. Tested a stalled hint racing Send on both sides, refusal after successful preparation, public steps and final replacement. Windows and on-device performance unmeasured.
