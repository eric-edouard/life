# Shared components — 1 December 2026

[Open the three-way comparison](index.html). Choose a component family, a single state or the whole family, and
dark or light. Scroll each phone independently. The state captions are specimen labels, not additional app copy.

**Recommended: A · In line.** The label and state stay close, and an action follows immediately. B gives a contained
object more weight when facts and controls belong together. C uses the large reading hierarchy when a person needs
time to understand a result; it has less room for other information. None changes the picked thread layouts or the
meaning of a control. The variants are arrangements of the same facts, not different brand palettes.

## Coverage

| Family | Existing Swift anatomy represented |
|---|---|
| Controls and choices | Pieces: pill styles, busy/disabled/done, QuietChip, TintPill, TextLink, SegmentedChoice; settings switch and value rows |
| Rows and results | Row, RowMenu, RowSwitch, RowButton, RowGroup, TapLine: known, asking, saving, done, refused and marked |
| Checks and state marks | StateGlyph, StateMark, StateDot, CheckLines, StillRing, Spinner, ThinkingMark and ShimmerText: pass, running, wait, fail, off, limited, milestone and quiet work |
| Fields and credentials | Field, CredentialField: empty, entered, email, password, phone, code, username/token and error; no voice input to credentials |
| Read-along | ReadAlong: ready, fetching, playing, paused, failed, no timings, no audio |
| Links and identity | LinkCard, NetworkMark, Face, Glyph, DurationText: known and unknown destination, missing key fact, initials, fallback and source |
| Headers and feedback | SheetHeader, Caps, BadgedIcon, RatingRow, ReactionBar, ReactionMark, HeldSeparator and EarlierDraftRow |

The selected scene does not create a new app category or surface. The field stays below the thread; count and pendant
remain in their picked positions. The sheet examples are restricted to existing sign-in and pendant sheet use.
No separate details screen, all-well notice, waveform, universal undo, or rating-as-consent. No hairline proposal:
the legacy Hairline helper is intentionally not used, per the current no-hairlines decision.

Composes QuestionBlock, LiveSettingsBlock, StepsLine, WhichPersonBlock, TableBlock and the marks in parts.js.
Missing HTML counterparts are **planned**, not new wire kinds. Local specimens illustrate their existing Swift
anatomy and sample props (state, detail, label, mark, type, value). Once a direction is picked, the native builder
can consolidate the selected layout into those named counterparts and register them in the global coverage table.
Existing theme contrast issues in the library need to be resolved there, not by page-specific class overrides.
The board's controls do not perform real actions. Switches and value choices can be changed locally.

The 30 November settings, connection, onboarding, pendant, profile and backup rough drafts showed these parts
only in context. This board isolates their states so the same treatment can be chosen across those surfaces.
Detailed Ask, answer blocks, composer, navigation and thread items have separate studies.

Decision sources: [current brief](../../../.claude/skills/life-design/SKILL.md),
[dated decisions](../philosophy.md), [brand](../../brand.md). This is a design proposal, not an approved pick or a Swift port.

## Verification

Rendered each family in all three directions and both themes, including the lower states on each phone.
Native VoiceOver, Dynamic Type, Duo, motion and live device behavior remain unverified by this HTML study.
