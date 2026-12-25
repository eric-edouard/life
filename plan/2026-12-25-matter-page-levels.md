# The matter page: one level above a request [DRAFTING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: `t3/matters-page-conceptual-ux`
PRs: none yet

## Goal

A matter's page says at a glance where it stands and what it needs from him, whether it holds one thing or six.
Today it stacks up to twelve sections, some of them an agent's working notes, in the order Life stores them.

**Works when:** opening any open matter, he can say within five seconds what it is about and whether he must act; every
control and proof of today's page is still reachable; an obvious matter is one sentence, not a form.

## The three levels

| Level | Answers | Shows |
|---|---|---|
| Chat | What do you need from me? | the request, answered in place (24 Dec, unchanged) |
| Request | Why, and what exactly? | today's page; its way up to the matter moves from top to bottom |
| Matter | How does it all fit together? | this plan |

He never has to go down a level to answer. Length follows the number of separate open pieces: no "complexity" value, no
setting, no second layout.

## Settled: do not reopen

What this design has already swung between, and where it stops.

| When | Decision | Now |
|---|---|---|
| 23 Nov | A matter page by state, then "no page of its own"; show only what is needed, the rest by asking | The page stays; the rule is what shapes it |
| 26 Nov | An ask does not show its matter, for now | Replaced on 4 Dec |
| 4 Dec | `full-screen-matter-and-ask`: every section, breadcrumb at the top, who moves next | **Replaced here**: its sections and breadcrumb. Kept: closing the whole matter is on this page alone |
| 22 and 25 Dec | Life's drawing replaces goal and overview (#4587); a drawing must earn its place (#5538) | Kept: at most one, usually none |
| 23 Dec | A person's page: a sentence, then dated rows (#4957); no Inbox | Kept; this page is its sibling |
| 24 Dec | One draft at three levels; grouped requests in the chat (#5489) | Kept; the same rows are used here |

On landing, `docs/design/philosophy.md` gets one pick, `matter-page-levels`, naming what it replaces. It reopens only on
new evidence: a real matter he could not read, or a control he could not find.

## The page

Top to bottom. Whatever has nothing to say is absent, never empty.

1. **Name**, quiet: the stored name, the same words as the row he tapped. No second, model-written name.
2. **Headline**, large: where it stands, one sentence.
3. **Drawing**, only when Life made one.
4. **Needs you**: every open request, as the chat's own rows (`GroupedThreadActionRow`, `GroupedThreadDraftRow`), the
   first one open, the others folded. Its day stands on the left when it has one.
5. **Also open** (**Still open** when nothing needs him): the other pieces, a day on the left, a title, one sentence.
   They do not open: there is nothing behind them.
6. **History**, one row to a page: steps, his words, evidence with its quote and audio, how it closed; newest first.
7. The one field: "Ask or tell Life about this".

••• holds: Mark as done · I'll handle it / Let Life handle it · Instructions · Hide in Life / Show in Life · Drop.
Done and Drop keep their confirmation.

Look: the person page's own parts (`PersonTop.swift`: `LabelledRows`, `RowWords`, the day numeral), DM Sans headline, no
cards, borders, badges or status colours. The label over the rows is the status.

### What leaves the page

| Today | Then |
|---|---|
| Status badge, "Moving", "Waiting" | The headline says it |
| Goal, Overview, Waiting for | The headline and the pieces say it, in words meant for him |
| Overview's text (`situation`, the agent's working notes) | Agents only; no phone reads or draws it |
| Agent and coding progress | Not on a phone page; what it changes for him is a piece. Ask Life for the rest |
| Open questions | A doubt that changes what he would do is in a piece |
| Mark matter done, Drop, who moves next, instructions, hide | ••• |
| Conversation, Steps, Evidence, Sources, Details | History |

### States

- **Opened from a row:** the name he tapped stands from the first frame; the rest arrives once, without moving it.
- **No text yet, or the call failed:** the name in the headline's place, then live requests, then History. Still a whole
  page, never an error and never the agent's notes.
- **Something changed since the text was written:** requests are always live. A piece whose request ended leaves at
  once. The rest stands until the next text; a deletion or a newly hidden source takes the text away at once.
- **Closed:** name, "Done · 24 December" or "Dropped · …", drawing none, History.
- **He holds it:** the headline still says where it stands; ••• offers Let Life handle it, and the quiet line under the
  headline says "You're handling this".
- **Hidden in Life:** the same quiet line says "Hidden in Life".
- **Life out of reach:** what was last read shows, controls off, as other pages do today.
- **Very long:** all pieces show; nothing is cut or counted.

### The way up from a request

`AskHeader`'s breadcrumb goes. Under the answers, one quiet row: the matter's name and "4 other things open". It shows
only when the matter holds something else open; otherwise the request's ••• menu has "See the matter". A matter opened
from anywhere always opens its own page: no redirect to its request.

## Who decides what

**The model** judges meaning: where it stands, which pieces are separate, which day a piece turns on, which piece a
request would move, whether a drawing helps. It gets the goal, notes, steps, sources, what it waits for and the open
requests, and is told what the page already shows. No count, length class, type of matter or keyword picks a layout.

**Code** guarantees:

- Every pending request shows, whether or not the text mentions it.
- A piece's `request` must be one of this matter's open requests, once; anything else is dropped, the piece kept.
- Numbers must appear in the input (`unsupportedNumbersOf`), days must be real dates.
- Nothing deleted, cut or hidden is sent, kept or shown (today's `matterRefFilterOf` rules, unchanged).
- The working notes, an agent's prompt titles and ids have no path to a phone's page.

## Build

One generated text per matter, `matterNow`, beside `personNow`: `{ headline, parts: [{ title, text, date, request }],
visual }`. Kept in the rebuildable visuals folder (category B: never exported, no migration, no stored matter touched).

**Server**

- `prompts/matter-now.v1.md` replaces `matter-visual.v2`: one call writes text and drawing. Same model tier (`fast`), same
  eligible matters, so no second call per matter.
- `matter-now` becomes the third part on the shared loop `writePageParts` (retries, engine check, standing text, sweep).
  `idOf` there learns matter ids. `backfillOpenMatterVisuals` and its own loop are deleted.
- Host builds the input (as `person-now-inputs.ts` does), since open requests live there. The digest covers it all but
  the clock.
- Due when: the input changed (a request asked or answered included), or a day it names has passed since it was written.
  Runs where the drawing runs today, and right after his answer to a request of that matter.
- `read_matter` gives `matterNow` on his reads only. A request's `shownMatter` gets `otherOpen`, counted from the same
  `matterNow` and live requests, absent at zero.
- `situation`, `document` and `history` stay for agents, unchanged.

**iPhone and Android, one PR**

- iPhone: `MatterFullScreenView.swift` rewritten small; a `MatterHistoryView`; the rows of `PersonTop.swift` shared, not
  copied. Deleted: `MatterControlBar`, `MatterWaitStrip`, `MatterCodingStrip`, `MatterBreadcrumbLink`,
  `MatterSectionHeading` and the status badge, once nothing else uses them. `Matter` stops decoding `situation`.
- Android: `MatterPage.kt`, `MattersAPI.kt`, `MatterWords.kt` to the same shape and words.
- Docs: `philosophy.md`, `product.md`, `glossary.md` ("matter now"), `prompts.md` (generated), floorplan.

No compatibility path: server and both phones move together.

## What was tried first

The trial prompt ran on six real matters, twice each, three wordings (36 calls, none failed; the text stays off this
repo). The matter with several strands split the same way every time. Obvious ones mostly came back with no pieces.
Final wording: 12 of 12 readable, no ids. What it taught:

- A model-written short name changed between runs and was once wrong: dropped, the stored name is used.
- Its drawings of dates were plain lists: days are native rows, and the prompt says never to draw one.
- It once put the wrong weekday on a date: the prompt asks for day and month only.
- An old matter reads as old: hence rewriting once a named day has passed.

## Checks that would expose a wrong result

1. **Regression case:** a matter whose notes hold a branch name, a tool name and a `dec_` id, and whose worker has a
   prompt title. None of it is in `matterNow` or in either phone's page, with a text and without one.
2. A pending request the reply left out still shows; a made-up or repeated `request` is dropped.
3. Answering one of two requests removes its row and piece at once, before any new text.
4. Deleting a source takes the text away on the next read; an unrelated new step does not.
5. A named day passes: one rewrite, not one per pass.
6. Prompt cases (made-up): several strands; one obvious thing; nothing for him to do; long notes full of machinery; a
   gap between two trips (a drawing may help); a plain list of dates (it must not be drawn).
7. Every control and proof listed in "What leaves the page" is reached on both phones, by VoiceOver and TalkBack too.
8. Real screens, iPhone and Android, dark and light, largest text size, on six real matters (private, off the repo).
9. Calls per day, first day live, against the day before.

## Milestones

- [ ] Independent plan review, findings folded in · P01
- [ ] His yes on the look and the new prompt · P02
- [ ] Server: `matterNow`, prompt measured, old drawing pass deleted · P03
- [ ] iPhone and Android pages, request row, History · P04
- [ ] Reviewed on real screens, landed, seen live on his phone · P05

P03 and P04 land in one PR.

## His to decide

1. The look: day numerals beside requests, pieces that don't open, the bottom row on a request, the ••• menu.
2. A new prompt version, and one rewrite of the open matters on the `fast` model (at most one call per open matter).
