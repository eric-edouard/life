# Thread turns

The thread on the phone is laid out in turns, whatever his thread layout: each of his asks with what Life answered is a thread turn (`docs/glossary.md`,
"thread turn").

- The rule: `docs/design/philosophy.md`, "The thread", its lines of 29 Nov 2026. Read it; don't restate it.
- The real code: `ThreadTurns` (`apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadTurns.swift`, tested by
  `Kit/Tests/LifeConnectorTests/ThreadTurnsTests.swift`) and `ThreadView` (`apps/lifelog/apps/ios/Lifelog/Thread/ThreadView.swift`),
  drawn with `DesignSystem/ThreadComponents.swift`.
- What the app is built to: App v4 (`docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`), its turn engine
  ported from `docs/design/2026-11-28-turn-by-turn-v3/turn.html`; the pager's outer views are `Lifelog/Thread/Pager.swift`.
- His thread layout setting (`docs/glossary.md`, "thread layout") picks pager, threaded or mix; one list of turns feeds
  all three, and only the outer view differs.
- Answer blocks (`BLOCKS`, `apps/server/src/records/answer-blocks.ts`): a block names a kind of content (a place, a
  paper, values in rows, things that wait), never a look; how it looks is the app's. A new need first extends an
  existing block or a new ref type that `items` draws; a new block only when no existing kind fits.
- What is still open: philosophy.md, "Open questions".
