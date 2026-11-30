# Ask Life — field, 1 December 2026

[Open the comparison](index.html). Forty scenes, each with the same example in three directions and two themes.
All examples are fictional. This is a proposal, not a change to the app or a new pick.

## Recommendation

**A · Compact** — the smallest footprint when empty, the same control positions whether typing or talking, and no
permanent blank writing area. It makes room for the conversation rather than making the composer the conversation.

| Direction | What changes | Trade-off |
|---|---|---|
| A · Compact | One-line dock; text grows upward; audio controls in the foot | Least space taken from the answer |
| B · Writing space | Full-width writing area over a right-hand control row; reserved space for live words | Better for long text and correcting speech, taller even when empty |
| C · Voice first | Leading microphone stays on the left as it becomes Pause; meter between microphone and Cancel; Send stays right | More direct for voice-first use, less room for typed words |

All three keep the decisions dated 29 and 30 November: one thread, field at the bottom, the same count and pendant,
no rotating suggestions, follow-ups below the latest answer, one quiet work line, Stop only for an empty working field,
and Tell Life's picked joined bar and field. The opened item's pill alone shows its sending state. Choosing a person
or naming a voice changes the original item; sending words makes a turn except for that voice-naming action.

## State coverage

- Compose: empty, keyboard empty and populated, multiline, dismissed keyboard.
- Dictation: opening, silence, live words, insertion at the caret, held, armed, pause and send while final words arrive,
  landed, cancel, no words heard. No timer, playback waveform or spoken answer.
- Recovery: all five problems in `Dictation.Problem` (Mac unreachable, not written, refused, busy, not started).
- Ask: working empty and populated, slow read, stopped, offline queued, failed, answer with follow-ups, follow-up sent.
- Words in context: own words, voice naming empty and matched, named.
- Tell Life: opened item, armed, typing, dictating, context cancelled, processing, answer.

## New component proposal (not built)

The library does not yet export `Field/AskField` or `DesignSystem/DictationField` (both appear in
`not-designed-yet.json`). The local composition proposes their rendering from semantic values: text, focus,
dictation phase, heard text, speech levels, problem and retry action, working, and the optional item title.
The existing `AskCard`, `QuestionBlock`, `StepsLine`, `EdgeView`, marks and brand tokens are composed unchanged.
Once a direction is picked, move the chosen field's reusable anatomy into those matching library files and register
its shown states alongside the actual app; no shared library or registry changes are made by this scoped proposal.

The field stays editable even during empty working state (the brief's rule; the current Swift field disables its
text input while Stop is present). C's leading control is an arrangement proposal, not a new gesture. The keyboard
is an illustration of the native keyboard; the HTML text area accepts real keystrokes. The board's state selector
includes intermediate timing and gesture states instead of recording audio or simulating real network timing.
All interactions are local demonstrations. Native keyboard, haptics, Dynamic Type, Duo and actual dictation
behavior need validation when this is implemented.

## Verification

Rendered all 40 states × 3 variants × 2 themes (240 phone renders) in a local browser, using the shared tokens.
Inspected the field and thread context in both themes. Fixed overflowing phone frames, low-contrast light-mode face
marks, placeholder contrast and control alignment with multiline text. Checked the 375-point narrow comparison.
No phone, real Life session, personal data, or prompts were used.

## SwiftUI selection gallery

In a Debug build, launch with `-catalog ask-field`. Choose the direction, any of the forty scenes, and the theme
at the top; the glow can also be switched off. For deterministic simulator captures, pass `-askVariant a|b|c`,
`-askScene <scene id from states.js>`, and `-askTheme dark|light`. All interactions stay within the fictional
gallery, with native keyboard editing and illustrative dictation states; the real Ask Life field is unchanged.
