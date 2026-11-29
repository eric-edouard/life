# Turn by turn

The thread on the phone is turn by turn: each of his asks with what Life answered is a thread turn (`docs/glossary.md`,
"thread turn").

- The rule: `docs/design/philosophy.md`, "The thread", its lines of 29 Nov 2026. Read it; don't restate it.
- The real code: `ThreadTurns` (`apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadTurns.swift`, tested by
  `Kit/Tests/LifeConnectorTests/ThreadTurnsTests.swift`) and `ThreadView` (`apps/lifelog/apps/ios/Lifelog/Thread/ThreadView.swift`),
  drawn with `DesignSystem/ThreadComponents.swift`.
- What the app is built to: App v4 (`docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`), its turn engine
  ported from `docs/design/2026-11-28-turn-by-turn-v3/turn.html`; the app's outer views are `Lifelog/Thread/TurnByTurn.swift`.
- His thread layout setting (`docs/glossary.md`, "thread layout") switches to the threaded view; one list of turns feeds
  both, and only the outer view differs.
- What is still open: philosophy.md, "Open questions".
