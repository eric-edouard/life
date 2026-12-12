# Reference for Codex runtime parity

```text
Owner asks in Life → agent starts → Mac restarts → desk resumes the same work
Agent needs permission → owner answers in Life → agent finishes → Life shows the result once
```

Codex is first class when someone with only a Codex account can use Ask Life, the caretaker,
scheduled work and coding agents end to end. The desk owns dispatch and recovery. Opening a
native client is outside the acceptance criteria. A required decision in Life is a successful
pause. Needing someone to restart a stuck agent is a failure.

## Evidence on 12 December 2026

The desk used Codex CLI 0.177.3. Check the executable the desk resolves separately from
the model engine bundled with Life. The audit passed 29 Codex tests and 32 shared tests.
A real CLI against synthetic model and MCP responses blocked a forbidden send before the
tool ran. These checks leave unattended work with a real provider unproven.

## Runtime verification

A fresh Codex selection stays on Codex when unavailable. Surface the reason in Life and
keep the work on that provider. Existing Claude fallback and default choices stay as they are.

On authenticated Codex with synthetic data, Ask Life read a test value once. A new
process resumed the same session and recalled it in 5.7 seconds without a second read.
An immediate resume while the old process still held the writer failed. The desk must
retain that wake until the writer releases it. Four concurrent prompts for caretaker,
coding, schedule and card scenarios finished in 11.2 to 15.1 seconds, with four calls
to a local test tool in total. Each used 2,624 to 2,660 uncached input tokens, 33,536
cached tokens and 100 to 111 output tokens.

These runs exercised the runtime with a synthetic door. Keep end-to-end certification
open until the desk itself dispatches each scenario with the same cases on all three
providers, including a real restart and an answered synthetic card. No default change.

## Separate scale work

- The first settings offer per desk handle scans historical answers in
  `main-session-lines.ts`. Preserve every prior offer across restarts while bounding
  the read. A persisted index would need migration approval.
- The connector pages the people list after `readPeopleAndOrganizations` builds it.
  Pass the page through to the reader and verify that all pages together still return
  the complete ordered set, including search results.

## Implementation order

1. Run the same fixtures against Claude, Pi and Codex using the
   [desk contract](../../apps/server/src/desk/runtimes/contract.ts). Cover setup with only
   the selected provider, fresh and resumed sessions, concurrent assignments, steering,
   cancellation, compaction, usage, transcripts and visible failure. Start with a failing
   case for an interrupt the app server never acknowledges.
2. Bound Codex requests and start the stop deadline before awaiting an interrupt. Simulate
   silence, disconnect, late events and restart during a tool call. Settle each turn once,
   reject events from the previous turn and leave unrelated sessions running. Reconcile
   uncertain actions before retrying. Test steering across parallel tools and adjacent
   steps where Codex supplies no step ID.
3. Verify the effective instructions, login environment, working directory and tool access
   for each role on start and resume. Resolve [main session isolation](https://github.com/eric-edouard/life/issues/2665)
   and [setup](https://github.com/eric-edouard/life/issues/2667). Preserve normal agent
   permissions. Reject missing guard trust before dispatch, cross-assignment writes and
   sends outside the exact approved draft. Test untrusted tool output with synthetic
   instructions. Check model availability and report unknown costs explicitly.
4. Use an already approved model on isolated synthetic matters with real authentication.
   Exercise every role, including a scheduled wake, a card answer, a coding worktree and
   recovery after restart. Record completion, interventions, latency and usage against the
   same Claude and Pi cases. Require correct final state, visible outcomes, no lost wakes,
   duplicate actions or manual rescues. Keep defaults unchanged until separately approved.

After parity, evaluate native review on a fork and streamed diffs for independent checks
without disturbing the working session. Keep the desk responsible for accepting results.
Cross-provider quota routing is low priority. Follow [#3091](https://github.com/eric-edouard/life/issues/3091)
for Pi privacy and uncensored modes. An outage must never silently change the selected provider.

## Separate decision on Continue on your Mac

Track retirement for Claude and Pi in [#2666](https://github.com/eric-edouard/life/issues/2666).
Keep both working until removal ships. The [Codex reopening experiment](2026-11-20-codex-reopen.md)
is historical. The existing life-babysit skill can diagnose failures independently of this work.
