# First reconciliation · 12 December 2026

[Discovery](index.md) · [Mapping decisions](../../../plan/2026-12-12-product-map.md)

Keep each LIFE-J identifier with its user goal through renames and regrouping. The audit owns its own identifiers. Links below refer to the [draft rubric](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json) at `d7240f8dc`. Retained means included in that draft. No grade is implied.

## LIFE-J001

**Send the reviewed draft once, even if the connection drops.** The [provisional scenario](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/openspec/specs/cards/spec.md#L20) covers one failure point. Split the cases by what Life knows.

- **Lost acknowledgement.** The [phone fixture](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/ios/LifeE2E/Flows.swift#L259) expects two answer requests with the same key and one simulated send. This scenario was read only.
- **Crash before handoff.** The [server test](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/send-crash.test.ts#L116) shows that an answer can stand with zero deliveries.
- **Crash after starting.** [Delivery can be uncertain](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/send-crash.test.ts#L131). Life must avoid another handoff. After a recorded success the outcome remains sent.

The product check still needs to verify what the person sees after recovery. Reusing the answer key protects against duplication. It cannot guarantee delivery.

The draft retains [decisions.gating.send-path-pins](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json#L3883), which checks the safeguards in the test suite. The more direct [decisions.server.send-once](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json#L3778) is [deferred](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json#L51). Keep the crash cases on the pilot shortlist regardless of grading.

## LIFE-J002

**Avoid acting on an obsolete proposal.** A replacement arrives while a card is open. The [phone scenario](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/ios/LifeE2E/Flows.swift#L428) expects Send to disappear without submitting an answer. If an old answer reaches the server anyway, the [revision test](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/host/cards/answer-stale-revision.test.ts#L156) checks refusal without side effects for the guarded actions. It also checks exceptions such as Later.

[decisions.server.answer-validation](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json#L3835) covers the server boundary. Still verify the replacement and refusal as seen by the person on the phone. A successful server refusal alone cannot show whether they understand what happened.

## LIFE-J003

**Identify a new speaker while an older recording has problems.** The [sample queue test](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/voice-server/src/naming/excerpts.test.ts#L351) checks that fresh work gets a turn ahead of failed jobs across restarts. The [phone scenario](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/ios/LifeE2E/Flows.swift#L736) covers naming a voice separately.

[voice.scale.queue-progress](https://github.com/eric-edouard/life/blob/d7240f8dc136d0c48fb74fc082adacb8f98f2ac9/docs/health/map.json#L2467) includes naming and transcription. The sample test covers only one part. Still trace a new sample through to a visible question, then check that the chosen name appears on the right recording. Whether the model suggested the right person requires a separate known-speaker fixture.

## LIFE-J004

**Leave an identity question for later or dismiss it permanently.** Keep two distinct outcomes.

- [Skip on iPhone](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/ios/Life/Items/AskActionsSection.swift#L200) moves on without an answer. The [phone fixture](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/ios/LifeE2E/Flows.swift#L392) checks the request count.
- [Explicit dismissal](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/desk/main-session/main-session-inbox.test.ts#L90) suppresses a Life identity question by reference. An agent card is refused. [The suppression test](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/decisions-dismissed.test.ts#L10) checks that the question stays dismissed.

No audit link needed here. Check the wording of spoken requests separately, since the word “skip” alone could mean either outcome.

## Evidence and next checks

At [Life c0c500192](https://github.com/eric-edouard/life/tree/c0c5001923ede3f88574d4a79c716b1102a5a2b3), two isolated Bun runs passed 44 tests with 181 assertions. The first ran [dismissals](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/decisions-dismissed.test.ts), [send crashes](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/send-crash.test.ts), [answers](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/memory/decisions/answer-decision.test.ts) and [inbox changes](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/desk/main-session/main-session-inbox.test.ts). The second ran [stale revisions](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/server/src/host/cards/answer-stale-revision.test.ts) and [speaker samples](https://github.com/eric-edouard/life/blob/c0c5001923ede3f88574d4a79c716b1102a5a2b3/apps/voice-server/src/naming/excerpts.test.ts). No simulator, real send, audit scoring or model evaluation ran.

Next check an old notification after pairing with a different Life and a matter taken over while an agent is already running. When a linked criterion changes, inspect only the affected scenarios. Record a new result only after exercising the behavior on an identified build.
