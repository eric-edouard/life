# Halo controls · 1 December 2026

[Open the interactive comparison](index.html). Pick a state, dark or light, and compare all three or a single direction.
The phones are independent; taps never reach Life or a device. All settings are fictional examples.

**Recommendation: A · Just enough.** A person asking to tune the halo sees the edge itself, its colour, which state is
being previewed, speed, brightness and Save without first choosing a category. The other controls are still one tap or
a short scroll away. B is for precision tuning in one pass; C is better if you already know which part you want to edit.
These are proposals, not approved designs or an app port.

| A · Just enough | B · Every detail | C · Tune by part |
|---|---|---|
| Bare switch, swatches and compact state pills; only the two everyday sliders are exposed. Other state controls and shared parts unfold independently. | Contained sections in one continuous scrolling answer. Every knob is visible without opening anything; Save stays near the start. | An ordered list of the parts, with one part unfolded at a time. State selection includes a short description of each preview. |
| Direct, compact colour answer. | Named colour palette and actions in one block. | Named swatches as two-column choices, with the selected colour checked. |

The identity is the same across all three: Life's pure black/cream and light equivalents, Manrope, quiet token fills,
semantic green and coral reserved for outcomes; the only glow is the actual edge. No new overlay, screen, tab bar or
navigation system. The count, pendant, and field keep their fixed places; those are context, not another area to redesign.
The two fixed one-line work/failure turns intentionally match, rather than inventing three different product behaviors.

## Coverage

[Fixtures](fixtures.js) mirror `AuraSetting.standard` and the `Aura` schema in `core/settings.ts`. All 34 states have all
three layouts in both themes (204 phone renders). The board opens the appropriate part and scroll position for the
precision-control examples. Every slider has a value and its allowed endpoints, and updates the full phone's edge.

| Family | Examples and controls |
|---|---|
| Local halo switch | First use off, explicitly on, off with unsaved edits retained, speech turning it on or off. On/off takes effect on the phone immediately; no Save needed for visibility. |
| Preview | Idle, You speak, Working, No Mac; all ten theme-aware swatches. The state picker chooses a demonstration, not an actual connection/recording state. A colour tap previews Working so the colour is visible. |
| Per state | Speed, brightness, glow width, blur, colour mix, moving lights, and pool of light, independently editable in each of the four states. |
| Shared edge | Border width and opacity; glow opacity, calm ring, working ring, and pool radius. |
| Each moving light | First light, second light, working arc: opacity, turn duration, direction, peak, end and strength. Opening either calm light previews Idle; opening the arc previews Working. The peak must stay before the end. |
| Save | Clean, changed, Default (preview), Undo (last kept), saving, Saved, Mac not answering, Life not confirming; failed saves retain the draft and never say Saved. A second tap cannot start another save while one is running. |
| Spoken changes | Palette with every name, teal, red → rose, a step toward red and its hue limit, green → sage, livelier or calmer idle and both limits, changing, failure and on/off. Red and vivid green remain reserved. The chosen outcome is shown only after the fictional acknowledgment. |

The manual knob limits are the current wire/Swift ranges. The prototype's older narrower bands still govern the simulated
spoken liveliness examples, preserving the distinction between idle/speaking/working. No Mac is dim and stationary; reduced
motion stops all turning lights. The board demonstrates, not promises, the timing and outcomes of requests. When the actual
halo is off, values are kept; only the explicit switch or a corresponding setting act changes visibility.

## Library and handoff

Composes `EdgeView`, `StepsLine`, and the shared marks and brand tokens from `docs/design/system`. The library's `EdgeView`
currently accepts only a state; [the 30 November library comparison](../2026-11-30-library-vs-app.md) identifies the missing
values. The local [preview adapter](preview.js) feeds the existing edge layers with the fixture's colours, width, blur,
opacity, periods, directions, peak/end, gain, pool radius and state; it is the same renderer for all three directions.
Its CSS blur and compositing approximate Swift's Core Animation layers, not pixel-level native parity.

**Missing library counterparts (proposed, not built):** `Edge/AuraBlock.js` and `Edge/AuraKnobs.js` (existing Swift types in
`Edge/AuraKnobs.swift`), the native state choice, ranges, swatches and tap feedback composed from the setting value, a
local draft, selected preview state, on/off and save phase. The current library switch and value pills are smaller than
44 points, so these local controls use native inputs or labelled 44-point button targets with the same tokens. Move the
selected layout into the library and register its shown states when approved; no global library, registry or Swift changes
are made in this design-only proposal. The current `shown-kinds.json` maps the prior six aura scenarios to App v4. The new
settings/act scenarios above are proposed, not new parity claims.

The decision sources are the [current brief](../../../.claude/skills/life-design/SKILL.md), [decision history](../philosophy.md),
[the earlier aura controls](../2026-11-23-chat-first/2026-11-25-app-v4-design-system.md#the-aura), and the
[30 November sketches](../2026-11-30-undesigned-areas/settings-rows.html). The scope is the halo only, in its existing turn.

## Preview comparisons

| State | Dark | Light |
|---|---|---|
| Idle and initial layout | [Dark](previews/dark-idle.png) | [Light](previews/light-idle.png) |
| Working preview | [Dark](previews/dark-working.png) | [Light](previews/light-working.png) |
| All ten colours | [Dark](previews/dark-palette.png) | [Light](previews/light-palette.png) |
| Failed save | [Dark](previews/dark-failed.png) | [Light](previews/light-failed.png) |
| Working arc precision tuning | [Dark](previews/dark-arc.png) | [Light](previews/light-arc.png) |

Rendered and inspected all 204 layouts in a local desktop browser, including contact sheets for every state in both
themes. Fixed the initial layout's clipped essentials, save placement, palette labels, overly long focused list, and
live slider bounds. Checked every combination at 375-point viewport for horizontal overflow and enabled hit targets
of at least 44 points. Clicked through enable, colour edit, Undo, Save, failure retry, border slider and Default in each
direction. Exercised every per-state and shared knob, all ten swatches, the peak/end constraint, normal/reduced motion,
and a landscape viewport. Validated saved and draft values of every fixture against `Aura`. Browser demo only: no live Life, owner data,
phone, or native Dynamic Type/parity verification.
