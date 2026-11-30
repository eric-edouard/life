# Answer blocks · 1 December 2026

[Open the three-way comparison](index.html). Static previews: [dark](preview-dark.png) · [light](preview-light.png). Proposal only; not an approved pick or an app port. Use the scene selector to compare the same fictional answer in each direction, in Dark or Light. The phone shell is held constant.

## Directions

- **A — Direct (recommended).** Answer, the thing itself, the useful context afterwards. The document is legible at a glance, the table and items live on the thread itself, and pictures have a single lead image. No container around the whole answer. Best for quickly getting one thing done.
- **B — Together.** One compact, quiet surface groups the result, its context and the evidence. A paper-like document, denser tables and equal-size photo thumbnails. Useful for a brief with several parts; less room for the content on a small phone.
- **C — Room to read.** Larger headline, more room for each section, a full-width large reading treatment for documents and photos, and air between table and item rows. Useful for showing a phrase or document to someone else, but long answers require more scrolling.

All three preserve the chosen continuous thread, left-aligned answer, fixed count and Pendant, field, full-width Maps tile, face-first disambiguation, equal question pills with the recommendation on the right, a single open item as a card and several items as bare vertical rows. The working line is the same approved one in all three. It is not another decision to make. Neither a question nor a person choice becomes a counted ask. A tap never performs a real send, payment or setting change in this board.

## Coverage

| Family | Scenes |
|---|---|
| Document | Receipt, booking, ticket, invoice, other (with and without amount), unavailable attachment |
| Items | One open, several folded, multiple unfolded, settled / Later / under way / waiting / replaced / queued, unresolved refs |
| Phrase | Ready to show, enlarged in its turn, long translation |
| Pictures | One, several, focused photo in turn, partial, unavailable, and actual iPhone's people-by-ref reading |
| Place | Normal and long address, Maps destination |
| Question | Two, three, four answers, value pills, chosen, answer did not go through |
| Which person | Two and four faces, chosen (original choices stay and the picked face stays lit) |
| Settings | Selected keys, all groups, needs attention, offered switch off/on |
| Table | Two columns with total, four columns, one column without and with numeric total, 40 rows |
| Full answer / read | Mixed document, place and item; working, slow, offline, partial read, failed read |

Controls update their scene in place. The caption retries a read in the demonstration; photo taps focus the selected image inside the turn; Maps is a simulated handoff; no external navigation, actual settings writes or queued requests. The settings scene is the answer-block composition, not a competing settings-controls design; see [settings rows](../2026-12-01-settings-rows/index.html) for the complete per-key controls and failure states and [Into the chat](../2026-11-29-into-the-chat/index.html) for destinations.

## Library and contract

The wire fixtures use the nine kinds and shapes in [answer-blocks.ts](../../../apps/server/src/records/answer-blocks.ts). Layout is fixed by the app; the model never supplies styles or HTML. The scene's example resolution, interaction state and prose are separate from the wire body. The source of every example is made up. Local SVGs stand in for the fictional photos.

- Composed from the library: DocumentBlock, ItemRow, AskCard, PhraseBlock, PlaceBlock, QuestionBlock, WhichPersonBlock, LiveSettingsBlock, StepsLine and EdgeView.
- **Proposed component extension:** DocumentBlock's Direct and Room to read rendering use the existing kind/title/lines/total/from fields, without inventing structured fields. TableBlock's spacing-only rendering uses the existing columns/rows/total/from fields and handles a one-column total. Both extend the same Swift-named components, not a second kind.
- **New component proposal:** `Items/PicturesBlock.js` (Swift view exists in `Items/ItemsBlock.swift`). The wire accepts file refs; the present Swift implementation resolves parties and draws faces rather than files. File-ref resolution, image loading, and in-turn focusing are proposed, not supported yet. The separate people-by-ref scene shows the existing behavior without pretending those people are files.
- The legacy library's literal dark face disc and duplicated unfolded item headers were avoided by composing its own mark and body interfaces; the light theme's off-switch has a weak track, so the offer includes its Off state in words. The chosen treatment belongs in the shared library once picked. The phrase's speak control is present in the HTML library but is not built in Swift; the enlarged phrase is part of the original turn, never a new cover.
- [Current design brief](../../../.claude/skills/life-design/SKILL.md), [decision history](../philosophy.md), [brand](../../brand.md), [library-to-app comparison](../2026-11-30-library-vs-app.md). No new approval or change to a picked decision.

## Verification

Every schema-backed fixture was parsed using the real Zod block catalog. Rendered 47 scenes × 3 variants × 2 themes (282 phone views) in desktop Chromium and inspected all of them. Checked the ends of long scrolls, 375-point narrow layout, landscape browser width, reduced motion and local selections, image focus, setting offer, item folding, phrase enlargement and Stop. No horizontal overflow or browser errors. This is design proof only: native Dynamic Type, Duo postures, real photos, real Maps handoff and native interaction are not proven by the HTML board. No live checkout, owner data, prompts, or phone were used.

## Native comparison

In a Debug simulator build, launch Life with `-catalog answer-blocks`. The scene menu contains all 47 scenes; the three direction buttons and theme button change the same fixture in place. For capture, pass `-answerScene receipt -answerDirection Direct -answerTheme dark` (directions: `Direct`, `Together`, `Room to read`; themes: `dark`, `light`). Everything is local fictional content; taps simulate the chosen state without contacting Life or opening other apps. This is a comparison, not a picked production treatment.
