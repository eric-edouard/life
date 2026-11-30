# Connection · 1 December 2026

[Open the comparison](index.html). Choose a state and a theme; compare all three or one at phone width. Each phone is independent. These are proposals, not picks or a Swift port. All readings, addresses and times are invented.

## Recommendation: A — What to do

The most useful information is why something has stopped and what to do next, not the address or the check that failed. A gives a direct headline, moves the connection that needs attention above the other, and puts its recovery control before evidence. When both work, both are quiet. The other connection remains independent; checking one never claims to repair the other. B is useful when diagnosing a fault; C is strongest when both statuses matter at once, but makes you travel further for the details.

| A · What to do | B · What happened | C · Both at a glance |
|---|---|---|
| Issue-first answer, bare status and action, followed by evidence | One complete contained reading per connection, checks before action | Two statuses in one compact group, followed by the controls and corresponding evidence |
| Pairing: headline, exact destination/replacement, steps and immediate action | Pairing: one composed card with its consent and progress | Pairing: identity summary with separate destination/step groups |

Same brand and type, not three different visual identities. Black/cream and the light equivalents, Manrope, semantic green and coral, quiet surfaces, 44-point controls. No dashboard, extra tabs, modal or model call. In a real thread the components are independent of the selected pager/thread/mix layout.

## Coverage

[State fixtures](states.js) contain the same facts for all three directions and both themes. The header-only notices intentionally stay the same in each direction because their design is picked.

| Family | Screen/state coverage and source |
|---|---|
| Connection turn | Two independent readings, initial check, check per connection, passed, no Mac answer, no server answer, both offline, no pair for either or both, rejected pairing, unreadable thread. `Settings/ConnectionPage.swift`, `Connection/ConnectionCheck.swift`, `Connection/ConnectionSummary.swift` |
| Pending server work | Audio duration and upload error, edits, 1/multiple backup files, each of five waiting reasons, mixed waiting, each of four refused intents, acknowledgment; simultaneous failure and backlog. `ConnectionPage.waiting` |
| Pair turn | First and existing phone, invalid paste, single or dual destination, replacement disclosure, explicit confirmation, checks running, each complete outcome, expiry, refusal, unreachable, token rejected, not kept, partial success either way, kept pairing with failed first read. `Settings/PairingCard.swift`, `LiveSettingsBlock.PairLinkPaste` |
| Reachability | Offline with/without queued answers, Mac away, caught up with/without answers sent. `Items/Notices.swift`, `RootView.buttons` |

The connection turn is local and works offline. A check updates in place; Pair starts a pairing turn. The link's credentials are never shown. The Camera is iOS's own scanner, not a Life overlay. Paste in the design plays a fictional link offer rather than reading the clipboard. Consent names both the new and previous destinations; a refused pairing does not claim the old one is reachable. Completion is distinct from a readable thread. Server refusal acknowledgment only dismisses that edit; it doesn't send it again. Retry checks and successful pairing taps use fixed sample results rather than promising real network timing. The separate Settings, Diagnostics, Backup, first setup questions and pendant hardware pairing are covered by their own designs; no duplicate screen here. The fixed top controls, field and notices are carried through, not redesigned. Only the coral reachability control opens this turn; the normal count and pendant are inactive in the preview.

## Library and build handoff

The board composes `AskCard`, `QuestionBlock` and shared marks (`parts.js`). The small local row compositions mirror the existing Swift `ConnectionPage`, `CheckLines`, `StateMark`, `PairingCard` and `NoticeBlock`. These are missing library counterparts, not new app concepts: planned locations `Settings/ConnectionPage.js`, `DesignSystem/CheckLines.js`, `DesignSystem/StateMark.js`, `Settings/PairingCard.js`, `DesignSystem/NoticeBlock.js`. Data shapes are the fixtures' `links` (kind, address, outcome, last reading, waiting, refused), check labels and per-step state, pairing targets and per-target outcome, and notice title/message/settled state. The shared library and registry stay untouched in this proposal. A native port uses stores, real check reports, safe areas and accessibility scaling; it must not derive the result from this fixture's timing. Settle notices in place as picked, without a tap or answers. The phone's normal thread layout and initial setup remain unchanged.

Earlier rough design: [30 November](../2026-11-30-undesigned-areas/connection.html). Decision sources: [life-design brief](../../../.claude/skills/life-design/SKILL.md) and [dated decisions](../philosophy.md). This exploration changes neither.

## Rendered previews

| Example | Dark | Light |
|---|---|---|
| Both connected | [Dark](previews/dark-healthy.png) | [Light](previews/light-healthy.png) |
| Mac not answering | [Dark](previews/dark-mac-away.png) | [Light](previews/light-mac-away.png) |
| Partial pairing | [Dark](previews/dark-pair-partial.png) | [Light](previews/light-pair-partial.png) |
| Long mixed failure, scrolled to the end | [Dark](previews/dark-mixed-bottom.png) | [Light](previews/light-mixed-bottom.png) |

Rendered all 342 combinations (57 states × three directions × two themes) in a local desktop browser, viewed the comparisons in contact sheets, and re-rendered after fixing wrapping of check labels and conversation counts, misplaced pending work, and the rejected-pairing action. Inspected long turns at the bottom in both themes. All 342 combinations at a 375-point viewport passed horizontal-overflow and enabled-button minimum-size checks. Clicked through retry, pair consent/cancel/complete and refused-edit acknowledgment in each direction. No live Life, phone or personal data was used. Native Dynamic Type and physical-device parity remain unverified.

## Native comparison (Debug)

Launch the simulator's Life debug build with `-catalog connection`. The gallery has a direction picker, all 57 fictional states, and a light/dark switch. Controls play the local samples, never the connector, clipboard, Camera or pairing stores. Changing the direction or state starts that example afresh. The released connection and pairing turns are unchanged.

For a full-phone capture without the gallery toolbar, add `-connectionScreenshot -connectionVariant a -connectionScene healthy -connectionTheme dark`. The direction accepts `a`, `b` or `c`; scene ids are in [states.js](states.js). Add `-connectionScrollBottom` to capture the bottom of a long turn. Screenshots are kept under the requested local Git metadata directory, not committed.
