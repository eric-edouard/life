# Pendant — 1 December 2026

[Open the comparison](index.html). Select a state, light or dark, and compare all three or one at phone width.
Each phone is independent. The buttons and the switch play made-up transitions; the selector can jump to failures
and other readings. "Advance example" is outside the phone: it supplies the next fictional device report,
not a timer or a claim about when the real device answers. Open Settings stands for the system handoff.

**Recommendation: A, At a glance.** It is closest to the picked pendant page: one recognizable light, one
legible reading, and the switch immediately below. When recording cannot be confirmed, replace the switch
with the actual fix. It avoids a list of device properties and keeps the decision close to its explanation.

| Direction | How it reads | Trade-off |
|---|---|---|
| A · At a glance | Centered pendant identity → status → immediate control or fix → evidence | Calm, familiar; longer evidence scrolls |
| B · In context | Left-aligned light and title → explanation/action group → evidence | Faster to scan several issues; more filled surfaces |
| C · Within reach | Compact heading → scrollable evidence → fixed bottom switch/action | Easier to reach one-handed; an eye must travel between status and action |

The same Life tokens (black/cream, light equivalents, flag, ok), Manrope, spacing and pills apply to all three.
No new visual language. Pairing success is green; a fault is coral only when it needs attention; ordinary
recording breathes and a pause is hollow. Reduced motion leaves a still light.

## Coverage

Every selectable scene is in [states.js](states.js), with one set of words for all three directions and both
themes. The 74 scenes include 5 fixed entry examples; those do not vary because the owner's pick is already
settled. The existing system confirmation is also fixed, over each proposed page, not a new page or turn.

| Family | Source and coverage |
|---|---|
| Entry and return | RootView, OutsideThread, philosophy 28–30 Nov: recording, paused, flagged, uncertain, Duo controls together on right |
| Pendant page | PendantReading, PendantView, PendantPreviews: recording with/without time, intentional pause, pending pause/resume, low battery, Mac dictation, quiet transfer, checking, no pendant, no pendant found |
| Conditions | CaptureCondition + Copy: protected data, archive, five Bluetooth cases, no setup/found, pending pair, held elsewhere, checking/not ready, range, stale, incomplete transfer, no reply, write failure, phone and pendant low storage, full, unexpected stop, rejected/unconfirmed control; simultaneous issues and reconnect/sync busy, success and refusal |
| Pair | PendantPairing, PairPendantSheet: looking, found/pairing, first sync, paired, timeout, another app; retry/cancel |
| Replace | ReplaceSheet, NotOnTheMac: empty backlog, pending audio, upload, forget, failure, unreachable with and without phone audio, forced replacement; successful replacement leads to Pair |
| Evidence | IncidentCards, OmiCustodyCard: both copies, encrypted, undecodable, damaged, one unreadable page and grouped run, busy/refused/resolved, Omi firmware custody with and without another incident; confirmation for both copies and one or multiple gaps |

The controls stay local: no main-session turn for pause or recovery, no separate navigation, no dashboard
of battery/sync/bytes. Routine transfer is intentionally visually identical to healthy recording. No guess at
recording while disconnected or awaiting confirmation. Replacement first uploads what is left when reachable;
the alternative states state what is not on the Mac and why. Nothing promises erasure or recovery of lost audio.
Incident choices are equal; confirmation explains precisely which copy or gap is used and retains the evidence.

## Library and port

Composes LiveSettingsBlock, QuestionBlock, StepsLine, AskCard, and the shared check/ring marks in
`system/parts.js`. The local composition demonstrates existing Swift `StateDot`, the sheet chrome,
`CheckLines`, `IncidentCards`, and `OutsideThread.confirm`. These are proposed screen layouts, not new shared
components, new answer kinds or app changes. The library's light off-track is faint; a visible Off label
and the explicit paused heading keep the off state unambiguous. A native port should use the normal
44-point row/switch hit area, dynamic type and safe areas. The alert is a web approximation of iOS's fixed alert.
The actual progress steps, fresh recording status and error must come from the stores; the mock does not
simulate Bluetooth, Settings, hardware or upload. No phone or live memory is required.

Older rough proposals: [30 Nov](../2026-11-30-undesigned-areas/pendant.html). This board is an open proposal;
it does not change any dated decision or the shipped app.

## Preview images

| State | Dark | Light |
|---|---|---|
| Recording and immediate switch | [Dark](previews/dark-recording.png) | [Light](previews/light-recording.png) |
| First sync | [Dark](previews/dark-pairing.png) | [Light](previews/light-pairing.png) |
| Replacement with audio left | [Dark](previews/dark-replace.png) | [Light](previews/light-replace.png) |
| Incident confirmation | [Dark](previews/dark-confirm.png) | [Light](previews/light-confirm.png) |

All 444 scene/direction/theme combinations were rendered and inspected on a local browser.
The longest combination (Omi custody plus copy decision) scrolls its evidence with the footer
still reachable; both ends were checked in each theme. All 444 views had no horizontal overflow at 375 points;
representative 430-point and landscape frames were viewed as well. Local transitions were clicked through in all three
directions. No physical device, native Dynamic Type or live parity check was run.

## Native comparison (Debug only)

Launch the iOS simulator app with `-catalog pendant` to open the gallery. The direction menu,
scene menu and theme button compare all 74 examples; `-catalog pendant b pair-sync light`
opens one particular combination. Advance example plays the next fictional report.
The confirmation uses the real system confirmation presenter; Open Settings is a demo, not a handoff.
Capture and sync are not started in this gallery. The shipped Pendant page is unchanged.
