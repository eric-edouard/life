# Ask cards — 1 December 2026

[Open the interactive comparison](index.html). A proposal, not a pick or an app change. Every scene uses the same
fictional content in three directions and two themes.

## Recommendation

**A · Decision first.** Read the act, why it is yours, the thing itself, then choose. A short vertical path makes
the frequent decisions easiest and leaves the most room for the actual chat or payment details.

| Direction | Layout | Trade-off |
|---|---|---|
| A · Decision first | One compact card with its title, reason, paired facts, and action; dense bare rows in lists | Fastest to scan and act |
| B · Evidence in hand | A face-led heading, object-shaped previews before context, paired fact columns; fixes separated from decisions; details indented under the row | Useful when checking several facts; more scrolling |
| C · Read it naturally | Large left-aligned heading, more reading space and stacked facts; the open item reads like a letter | Easiest to read slowly; less visible at once |

The empty greeting, system notification and silent held arrival retain their picked layouts across directions.
There is no sideways list, new tab, sheet, banner, or separate details view. The full count list opens immediately;
multiple items can unfold in place. The field and count/pendant stay put. Exactly what is sent, spent or changed
is visible before the corresponding answer; ratings never serve as consent. The light theme uses the brand's
inverted primary fill, not a separate palette.

## State coverage

The [scene list and Ask fixtures](states.js) are the local coverage register for this proposal.

- Opening, empty, full and long count list, multiple open rows, arrival, held arrival, down pill, OS notification,
  notification open, answer while away, already answered.
- All need kinds in `needs.ts`: access, account, amount, app, paid search, event, link, place, QR and text;
  payment checking/not found/found, Mac access progress, actual cap, calendar result/failure, search result/failure.
- All check groups in `Check.swift`: decision, ending, name, voice (guess, self, no guess, typed name), fix,
  Contacts, guessed person, new matter, same person, at organization, your move. Also call, plan and quoted clip.
- Draft, mail with file and CC, reply/mention, reaction, batch exact texts, redraft in flight and replaced draft,
  short hold/cancel, committed send, known sent, delete confirmation/working/result/failure, definite send failure,
  uncertain send, stale draft, competing draft, partial and complete batches.
- Needs you, Later, skipped, queued, recheck conflict, under way/estimate, stalled, stopped, waiting, outdated,
  settled; optional rating and rating result; Tell Life armed, working and answer in the thread; non-actionable notice.

Shared library: `AskCard` (composed body and header), `ItemRow`, `DraftBlock`, `WhichPersonBlock`,
`PhraseBlock`, `PlaceBlock`, `CardNotification`, and `EdgeView`, plus marks and brand tokens. Nothing in the library
or its registry is restyled or changed. The local typed-needs body, answer controls and state receipts illustrate
the planned anatomy of the existing Swift card's body and controls; they are not new wire shapes or new app views.
The library has some dark-only literals (notably the deletion confirmation); the proposal composes a token-coloured
confirmation with equal pill controls instead. This is a parity gap for implementation, not a new overlay or new
deletion rule. Once picked, consolidate the selected anatomy into the shared library and register the chosen scenes
in the existing global coverage registry.

All interactions are local examples, including the brief hold and simulated outcomes; no duration is promised.
The QR image encodes plain fictional text, not payment instructions. The bank, source, chat, copy and phrase controls
illustrate the handoff without opening or writing to an external app. No actual recording, send, calendar write,
payment, search, consent, or data read occurs.

## Verification

The 27 example card payloads were parsed against the real `Ask` schema. Rendered each scene in all three directions
and both themes on a local browser and inspected the results, including scrollable lower controls. Checked narrow
375-point and landscape frames, with no horizontal overflow. Adjusted light-mode deletion text, redundant draft
headings, folded outcomes, redraft consent, the joined Tell Life bar and selection/feedback controls after inspection.

This is HTML design proof; native Dynamic Type, motion, VoiceOver, Duo, actual send timing and live parity are
implementation checks, outside this proposal. No phone, personal data, real Life session or prompts were used.
