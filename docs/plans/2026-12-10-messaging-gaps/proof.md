# Messaging gap proof (10 Dec 2026)

Batch M, G2: SQLite backup of Messages opened only on a copy. LIFE_OWNER_DATA_DIR and LIFE_STATE_DIR both pointed at the temporary copy. The newest three days held 35 source events and zero tapbacks: 13 units before and after, zero changed or removed units. This sample confirms unchanged ordinary messages, but cannot demonstrate a real tapback removal. Made-up fixtures prove tapbacks and removals produce no memory units, and incoming tapbacks produce no message wake. No stored memory was reprocessed.

G3: Telegram stays signed out. Made-up archive call fixtures only; telegram-call-notices-are-calls passes.

D9: existing quick suggestions prompt rechecked with made-up Thai, Japanese and French open-chat questions, and arrival prechecks for question punctuation and Thai/French particles. The model is stubbed in deterministic tests; no live model quota was spent.

Verdict fixes: the thread wire fixture checks open and closed cards' sealed file tokens, plus an unchanged version poll. Focused validation passed: 40 Bun tests, the three filtered Kit regressions, two filtered LifeAppCore regressions, TypeScript, the old linter and Swift format. Life.app and life-eventkit built with the hidden-launch permission request. The real macOS consent prompt was not exercised. Final full gate follows the verdict-fix commit.
