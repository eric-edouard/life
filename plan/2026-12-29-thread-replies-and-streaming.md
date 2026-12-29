# Thread replies, message order and streaming words [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/reply-header (R1), then one branch for each milestone

## Goal

In Life's thread, on iPhone, Mac and Android:

1. **Reply header.** His message sent from a request's, draft's or matter's page shows what it is about inside his bubble,
   over his words: icon, title, one grey line (what it is or where it stands) and ↗ at the right. A tap opens that page
   (the owner's pick of 29 Dec 2026, "for the designs I prefer A"). The composer is unchanged.
2. **Order.** A message he sends while Life works comes after what Life had already said, and nothing already said moves or
   vanishes, live or reopened, as T3 does.
3. **Words.** New words of a live answer fade in left to right again. The working line comes once the words have finished
   coming in, with the same motion.

Limit on all three (the owner, 29 Dec 2026: "be careful about layout recalculation etc so we don't have perf regression,
perf now is great"): no layout pass added per frame or per token.

## What is there now

- `thread_entry.screen` holds the open page's ref and title with each ask; `wireThreadEntryOf` sends neither. His words are
  stored as "About <title>: …" and drawn so, or bare with a matter.
- `ThreadTimeline` (Swift and Kotlin) moves a turn's whole response under the newest message steered into it.
- `hearAnswer` drops the words said before a tool call from the stored answer; the phone keeps them on screen until the
  answer settles, then they go. `deliver_part` already stores a part of an answer as its own `follows` entry.
- #5532 replaced the SwiftUI ink with `MarkdownView(isLive:)`, drawn by a `UITextView` the ink can't reach.

## Approach

Reviewed 29 Dec 2026 (reshape); every blocker is folded in below.

### 1. Reply header
- Wire: his entry gains `about: { kind, line, ref, title }`, read from its stored `screen`, when `words` carry the
  "About <title>" prefix or `open` is a matter or a known request. `words` stay as stored: a retry, a copy to edit and the
  search match them, and only the drawing strips the prefix. The title is the one he saw, so the bubble's height never
  changes. The state comes from the requests and matters the page already loads. No new read, no new stored data.
- Never leaks: a request, matter or person he deleted or hid gives no `about`, and its title goes from `words`. The Lock
  Screen read (`readPushIdConversation`) clears it with the rest.
- The phone draws it at once from the entry's own `screen`, at the height it keeps after.
- One view per platform in the bubble, a button of at least 44 pt opening through the existing door, which already
  says when a page is closed. Files with no words keep the bubble for it.

### 2. Order
- One rule: **each message holds its own answer.** No new rows, nothing split on the phone, and the code that moves a
  response under the newest message goes.
- `Update` `words` carries T3's message id, so the server knows where a message ends, with or without a tool call.
- When a steer S is taken (not refused, not unsure), the message under way ends on the entry it began on. What Life says
  next streams to S and is stored on S. Several steers chain. An entry with nothing said before the next message settles
  empty. S answered on its own (`answer_follow_up`) gives the target back.
- Handed work, acts, pushes and the Live Activity follow the entry they are stored on, as now.

### 3. Words
- Fade the newest range with TextKit 2 rendering attributes (colour alpha), set in the same pass that assigns the text, so
  nothing flashes. Never layout, never height. One display link for the one live tail, stopped when caught up.
- Prototype first and count layouts. If UIKit ignores the attributes or redraws cost frames, sweep a layer mask over the
  tail instead. SwiftUI `Text` is ruled out unless its wrapping matches: a paragraph would jump when it settles.
- All at once, Reduce Motion, VoiceOver, scrolled away, reopened or settled: no fade.
- `WorkingLine` waits for the end of the fade, one fade at most, then comes in with the same curve.
- Android: a draw-phase brush on the newest range.

## Checks

- Order, on the server, live and on reread: a steer mid sentence with no tool call, with one, before any word, two steers,
  one refused, one unsure, one answered on its own, a `question` before it, a phone rejoining from line zero. The same on
  both timelines; C21 asserts the first answer's `minY` never changes when he sends.
- Header: request, draft, matter, settled, deleted, hidden, on the Lock Screen, files only, unanswered, a retry, a long
  title at the largest text size.
- Fade: a test counts layout invalidations and `measureHeight` calls over a paced answer: equal to main's. A long answer is
  filmed before and after; hitches must not rise.
- Three apps, light and dark, iPhone and Duo.

## Milestones

- [ ] Reply header · R1
- [ ] Message order · R2
- [ ] Words and working line · R3
