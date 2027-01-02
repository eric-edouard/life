# Keep live requests grounded during interruptions [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/live-voice-input
PRs: #6997, #6998, #6999, #7004, #7006, #7019

## Goal

One voice gives the immediate next action while the main session pursues the request. A guess by the voice cannot stand in for what the owner said. This affects the shared Mac and Windows host for all three clients.

## Milestones

- [x] Evidence · Trace the session, timings and versions in private. Compare prior work with main.
- [x] Input · Use only this request's input in the two live adapters. Preserve typed words, completed transcripts and late corrections. Refuse missing, empty, stale or cancelled input without dispatch, including after a cut or a lookup. Keep the model interpretation separate, never a fallback. A tool error permits clarification. Keep the open microphone send hold.
- [x] Agency · Expose the existing browser and private sign-in routes to full turns before the choice of tools. Verify what is installed, distinguish unknown access from refusal and preserve all consent checks. Reuse the browser guide. No new login or screen tool.
- [x] Conversation · Address stale audio after cancellation, competing responses and unclear attribution of direct voice replies in recent history. Keep real interruptions fast. Measure timing without recording content. Change versioned instructions only with approval, then evaluate urgency, fresh evidence, silence and follow-up questions.
- [ ] Replay and delivery · Exercise the production boundaries with invented moving, noisy, multi-topic scenarios and a distinct quiet case. Land each independent change as ready, verify the installed version separately.

## Checks and boundaries

Use local fake provider sockets to interleave a pending lookup, a brief sound, a rejected interpretation, a correction and a late answer. Check output audio and dispatch counts before and after, including out-of-order transcripts, typed input and a valid short interruption. Keep send approval, hidden subjects and shutdown tests. No language or length filter, no rule to guess the speaker. Only change noise detection if a synthetic audio comparison supports it. A protocol replay cannot prove acoustic quality.

Test full and restricted turn contexts, unavailable tools and real refusals. Simulate an urgent changed fact and an unrelated follow-up. No credentials, tool logs or new categories of data reach a provider. No live actions in the replay. Use the existing release path and revert a failing slice independently. No stored shape or client protocol change.

Independent plan review passed after the decisions below. The joint run of both adapters, the shared session and the send boundary passed 48 checks. Full and read-only route tests and the history restart regression passed.

## Outcome

Ten matching replay cases in `live-voice/session.test.ts` failed on the previous host and passed on main. The cases include the last shuttle in a crowd, a changed stop, a second task, interrupted audio and microphone silence. The separate pause detection change in #7007 has its own sound comparison.

The approved voice and host prompts passed 21 and 31 synthetic text cases respectively. A local integration check also exercised urgent answers on both providers through a final reply and a follow-up during another request. All four reached the provider with the send hold intact. A worker's later result can appear only in chat.

Host timing events contain identifiers and phases. They cannot establish which person spoke or when useful words played on a device. Signed update availability, installation and live behavior still need separate verification.

## Decisions after independent review

Each slice touching HTTP, agent service, skills or prompts takes independent strict review. No slice waits for a versioned prompt change.

1. Remove the fallback once in LiveVoiceSession.askLife. Require valid tool arguments and nonblank new input, with the interpretation only as data. OpenAI uses the completed transcript for the committed item (including a final correction during the wait), never a delta or another item. A name lookup does not consume words. Gemini keeps its split transcript wait and takes only new input, with no reuse of consumed words. Preserve typed input independently of late transcript chunks. Invalidate pending input on a new utterance, typed replacement, cancellation, interruption or session end. Never retract already dispatched work. Test missing, whitespace, malformed, consumed, stale, partial, valid short, split, typed, late, superseded and cancelled inputs in live-voice/{session,openai,gemini}.test.ts. Keep main-session/live-voice-input.test.ts green.
2. The full-turn skill index names a file. Clarify the index entry and the existing web skill to distinguish a failed isolated connection from extension access under lock and the worker's Vault sign-in from inspecting a password. Test instructionsOf for full and reads turns. No probe, new power or claim about installed connections. If approved, correct the conflicting lock wording in host-access and prioritize urgent verified results over stale suggestions.
3. In OpenAI, consume pending speech on the provider's automatic response to a new utterance. Keep tool results in context, never restart an interrupted response or play its late frames. Bound any hold if input ceases. Gemini already schedules tool answers when idle, discard cancelled output through turnComplete. Test late chunks, a queued result, recovery, mute and real barge-in at the socket. In live-voice-context mark voice-only history distinctly from main answers and test the provider-filtered restart in live-voice-routes.test.ts. Record local timing markers only, never raw audio or text.
4. Conditional on prompt approval, replace the resume-at-a-word and status scripts in live-voice with context for ignoring background speech, keeping answers brief and checking missing facts and actions with Life. Evaluate synthetic noisy and quiet conversations, fresh and stale evidence and real refusals separately from deterministic protocol checks.
