# Diagnostics · 1 December 2026

[Compare all three directions](index.html). Choose any state, appearance or individual direction. Each phone plays
independently. All examples are invented. These are design proposals, not approval or a Swift implementation.

## Recommended: A · What needs checking

A leads with the finding, explanation and the existing check action. It groups the readings that need attention before
the rest. Someone trying to understand why Life did not answer need not know the distinction between its two
connections before finding the relevant row. The report remains a separate quiet action. This is diagnostics that
someone asked for, not a dashboard presented on opening Life.

| A · What needs checking | B · One report | C · Follow the audio |
|---|---|---|
| Finding → action → flagged readings → other readings → copy | Finding → one compact report, with fixed row order, build and both actions inside | Finding → Life on the Mac → audio path (Pendant, waiting audio, uploads, server) → actions |
| Fastest to recover when there is a problem; more space when several readings are flagged | Familiar and concise for a repeat report; a failure can be lower in the list | Most explanatory for someone investigating where audio is waiting; more scrolling |
| Developer dump starts with simulator and intents | Developer dump starts with the raw status/wakes report | Developer dump divides pendant status from sync and phone, then wakes, intents and simulator |

All three use the same readings and actions. The primary check is explicit, not an attempt to silently repair a fault.
The answer is left-aligned under the user's words in the continuous thread; count, pendant and ask field remain fixed.
The locally answered “diagnostics” turn is reachable offline, including through Settings. No dashboard, overlay or
navigation stack is introduced. Long answers scroll within the turn, not behind the composer. The optional edge is on
in the previews and remains off by default in the app.

## Coverage and behaviors

The source is `apps/lifelog/apps/ios/Lifelog/DiagnosticsView.swift` (public rows, `runAll`, copying and debug capture dump),
`Connection/ConnectionSummary.swift` (`LinkState`), `Connection/ConnectionCheck.swift`, `Settings/LiveSettingsBlock.swift`
(the local turn and Settings entry), `DesignSystem/Pieces.swift` (`StateMark`), and `FakeScenario.swift` (debug scenarios).
See [state fixtures](states.js) for all 34 selectable examples.

| Family | States drawn in A, B, C and both themes |
|---|---|
| Healthy and pending | Both connections work, connected pendant, fine uploads and no waiting audio; nonzero waiting audio without an error; no upload sample |
| Separate connections | Life no answer; pendant server no answer; neither answers; Life unpaired; pendant server unpaired; neither paired |
| Pendant | Connected and not connected, independently of the servers |
| Check and copy | Pending initial reading; one connection still checking; explicit run in progress; fresh healthy result; still failing; copied |
| Developer-only entry | Release contains no Capture dump action; debug contains it |
| Developer dump | Real transport example; empty and populated background wakes; all 12 simulated scenarios; returning to real requires relaunch; intent feedback |

The two link values each support Works, Checking, No answer and Not paired. Their independent values are composed
rather than conflated into a single network status. A disconnected pendant is not proof it has stopped recording.
“Fine” is the absence of a recorded upload error, not a claim that all audio has arrived. The two upload rows are
currently omitted by Swift when there is no sample; presenting them as “Not available” is a proposed clarity improvement,
not a new reading. This also distinguishes no sample from a known empty queue.

**Run all checks** concurrently refreshes Life's items and checks the pendant server. It does not force a pendant
reconnect, retry uploads, confirm recording or test notifications. Both link marks read Checking during this operation;
the other readings stay available. The control shows its busy state and then returns to its normal label; the
reading, including a failure, stays in the turn. Disabling Copy report during the run is proposed to avoid copying a
transient check state. The example click replays the same fictional readings, not a network call or real latency.
Fresh recovery and continued failure can also be selected directly.

**Copy report** is a local clipboard action: build/iOS and the available rows in Swift's fixed order, with no addresses,
tokens or private content. The button briefly reads Copied, then returns in place. The preview never writes a
clipboard. It does not send the report anywhere. The missing upload rows are omitted from the copied report as in Swift.

**Capture dump** stays developer-only. Its current Swift `NavigationLink` is drawn here as a local in-thread turn
(proposed, not built), preserving the 30 Nov decision. All 14 status fields, the newest-first wake rows (up to 30 in
the real view), empty wake log, file path, four intents, fake-only delayed press, simulated scenario picker, hold/toggle
recording and Record 100 pages are included. Selecting Real Pendant after a fake selection does not switch transport:
the instruction to relaunch is visible. The sample intents acknowledge a request only; they never simulate successful
hardware activity or touch a phone. The OS-owned picker is the standard selector, not a new Life overlay.

The earlier [Into the chat](../2026-11-29-into-the-chat/index.html) sketch showed notifications, background wakes and
Sync now / Reconnect in the main diagnostics turn. The current public Swift view does not provide those checks or
controls. Wakes, Sync now and Reconnect are therefore shown only in the developer dump where they actually exist.
The old [30 Nov rough areas](../2026-11-30-undesigned-areas/) have no dedicated diagnostics page; the previous
connection/Settings sketches are the nearest comparison. The new board keeps their separation of connection and
diagnostics turns, with a complete state matrix and independent, clickable examples.

## Library and implementation handoff

Uses the existing `QuestionBlock` pills, `StepsLine`, `AskCard` report container, `EdgeView`, shared marks and brand token
scale, with no custom palette, fonts, restyled library classes, or standalone screen navigation. The phone shell
illustrates the same fixed count/pendant/field as the other 1 Dec proposals. Both theme values come from the shared
tokens; words and marks communicate the status together. All actions are at least 44 points high in the mock.

**New component** (library counterpart not built): `DiagnosticsView.js` in the folder mirroring
`Lifelog/DiagnosticsView.swift`. It composes existing pills and a general **new component** `DesignSystem/StateMark.js`
(Swift type exists in Pieces.swift): `{ word, glyph: "ok" | "off" | "flag" | "busy" }`.
The diagnostics input is `{ life, server, pendantConnected, uploads?: { lastError?, unsentDuration }, build, iOS,
isChecking, copied, debug? }`. Debug input is a snapshot of capture status/freshness, newest-first wake entries,
selected scenario and intent feedback. Local fixtures use display strings only; the real implementation must read
the existing stores, not persist a second state or invent a model block. A later component port registers
`phone turn: diagnostics` and removes its legacy not-designed entry; the library and registry remain unchanged in
this design-only PR. The report container is not an ask, does not change the waiting count, and requires no decision.

## Rendered previews

| Scene | Dark | Light |
|---|---|---|
| Upload failure | [Compare](previews/dark-failing.png) | [Compare](previews/light-failing.png) |
| Healthy | [Compare](previews/dark-healthy.png) | [Compare](previews/light-healthy.png) |
| Checking | [Compare](previews/dark-checking.png) | [Compare](previews/light-checking.png) |
| Copied | [Compare](previews/dark-copied.png) | [Compare](previews/light-copied.png) |
| Developer capture dump | [Compare](previews/dark-dump-real.png) | [Compare](previews/light-dump-real.png) |
| Simulated low battery | [Compare](previews/dark-dump-lowBattery.png) | [Compare](previews/light-dump-lowBattery.png) |

Visual verification: rendered every scene in all three directions and themes in an isolated local browser, including
scroll continuations; inspected the views for hierarchy, clipping, contrast and reachable controls. Fixed status-mark
spacing, failure headlines, repeated feedback and the overlong developer layout. Scripted examples exercised recheck,
persistent failure, transient Copied, independent phones, scenario selection and relaunch, plus a narrow viewport.
No personal data, live checkout, actual phone or native Swift behavior tested.

Decision sources: [current brief](../../../.claude/skills/life-design/SKILL.md), [dated decisions](../philosophy.md),
[brand](../../brand.md), and [product](../../product.md).
