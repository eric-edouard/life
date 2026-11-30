# Settings rows · 1 December 2026

[Open the comparison](index.html). Static full-turn previews: [dark](preview-dark.png) · [light](preview-light.png). Proposal, not a pick or a shipped app change. All examples are fictional. The state and theme selectors are outside the phone; inside, settings stay in a single scrollable thread turn, with the count, pendant and Ask Life field in place.

## SwiftUI comparison (Debug only)

Launch the simulator app with `-catalog settings-rows`. The gallery's A/B/C buttons keep the same fictional values and scene as you switch layouts. The scene menu and theme control cover the same 18 states in dark and light; the controls only change the fixture. The shipped settings turn is unchanged.

For a reproducible capture, add `-settings-layout A -settings-scene normal -settings-theme dark` (or B/C, a scene ID from `scenes.js`, and light). `-settings-scroll <points>` starts lower in the turn.

## Three layouts

- **A — Grouped controls (recommended).** One quiet surface per related group; spacing rather than dividers. Short labels, immediately visible values, requests for attention first. The quickest to scan repeatedly without remembering where a setting lives.
- **B — Explain the choice.** One surface per setting, with the consequence under the label. Useful if settings are unfamiliar, but considerably longer to scroll.
- **C — Open list.** The thread itself is the surface; choices and permission actions sit under their labels, with cards only for switches and the dictation choices. Less enclosure, but weaker visual grouping.

The controls themselves stay consistent across layouts: a switch, equal value pills with a selected fill, two dictation options with the privacy consequence always visible, and a permission's one available action. A focused single control uses the same component, not a new screen. No hidden settings or extra menu.

## States drawn

| Scene | What it covers |
|---|---|
| All settings | Face ID before Send, appearance, all three thread layouts, dictation, transcription, open-app reminder, battery/storage warning, phone access, build and Help |
| Needs you | Life and recording server unreachable; credits exhausted; Mac away; notifications off, without repeating the fix below |
| Not paired | Both connections not paired, unasked permissions, server settings not known |
| Limited permissions | Quiet notifications, Bluetooth off, approximate location, microphone off |
| Location half done | Second iOS location request pending, no pendant |
| Access off | Location only while open, Bluetooth and microphone off, Health unsupported and omitted |
| Health read missing | Read missing; no claim that Health permission was refused |
| Offline | Unknown server settings do not invent a switch value; local settings remain |
| Change waiting to save | Selected but pending server values, not success |
| Change saved | Local and server acknowledgments |
| Change refused | Previous value restored, reason beside the changed control |
| Other values | Off switches, instant dictation, light appearance, mix, custom stored warning value |
| Focused switch/value/access | Settings block with only the requested keys; notification action present when Needs you is not shown |
| Offered setting, off/asked | An offered switch asks Life; a submitted request is not a saved preference |
| Permission request in progress | Waiting for iPhone; no second Allow while waiting |

These states are composed from the same made-up inputs for all three variants. Switches and value pills update the comparison in place; the scene selector reproduces acknowledgments, failures and unavailable values. Native permission, pairing, connection, diagnostics and backup actions are appearance-only here. Their destination turns and iOS prompts are in the [picked Into the chat design](../2026-11-29-into-the-chat/index.html) and [setup permissions](../2026-11-29-setup-permissions/index.html); the named aura/glow control is already covered by the [edge design](../2026-11-28-edge-states.html).

## Grounding and limits

- [Current brief](../../../.claude/skills/life-design/SKILL.md), [dated decisions](../philosophy.md), [brand](../../brand.md).
- Source: `Settings/LiveSettingsBlock.swift`, `FaceIDRow.swift`, `AppearanceRow.swift`, `ThreadLayoutRow.swift`, `ServerRow.swift`, `PhoneAccess` in `LifeConnector/Onboarding.swift`, and `PhoneChange.Key.numbers` in `MainSessionWire.swift`.
- The preview composes `LiveSettingsBlock` and `QuestionBlock` from the existing library. Dictation uses the quiet/selected button inside a card with its consequence; no custom renderer. The library still has a pale off-switch track in light mode, so the row explicitly says Off as well. Fix the shared switch track (not a page-specific override) in the implementation lane.
- Rendered all 18 scenes × 3 layouts × 2 themes in desktop Chromium, including the full scroll content. Checked the 375-point viewport for horizontal overflow and exercised a switch and a value choice. Native Dynamic Type, Duo postures and live iOS interaction are not proven by this HTML comparison.
