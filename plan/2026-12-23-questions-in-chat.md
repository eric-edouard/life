# Questions inside the main chat [IMPLEMENTING]

The owner's yes, 23 Dec 2026: "ok go". Goal: Life asks quick questions in the thread, he taps or ignores them, and nothing ever waits on his answer.

## Evidence

- `life:question` (`wire/answer-blocks.ts`) was used 104 times in the thread, then 0 times in 282 entries from 17 Dec. Its rule left the main session's prompt in 84823bb73e; its last mention in b16b474531. The prompt now lists only the bare name.
- A provider's own ask (Claude's `AskUserQuestion`) makes the turn wait for an answer inside the embedded T3. No Life code answers one. None was ever raised (0 rows of runtime requests).
- Two rules stand in the way: only the latest answer's buttons show (5 Dec), and the first message can carry no buttons.

## Decisions

1. Keep the `question` block. Never plug into the provider's dialog: it blocks the turn, and each provider differs.
2. Life judges when a question helps. The prompt says what the block does and that nothing waits on it; no quota, no trigger list.
3. A question stays tappable while the chat goes on (replaces the 5 Dec rule). A tap on an older one goes as a reply to that entry, so "Yes" keeps what it answers.
4. It goes once answered by tap, or once Life says it is settled: a later answer names the entry it settles, drawn as nothing. No timer. No new table or tool.
5. The main session is shown its open questions, so a fresh session knows them.
6. The first message may carry one question.
7. A provider's own ask is refused at once with words saying what to use: the block in the main thread, a request card for an agent. It never waits.
8. Agents keep request cards for what must wait for him. A question never proves consent to a send, a payment or a deletion: those keep their cards.

## PRs

- **Q1, today's look:** 2 to 7, a new main-session prompt version and a new first-message version, measured on cases (asks when a judgment is his; doesn't ask when it can find out; a settled question goes).
- **Design:** up to 4 quick questions at once, a short explanation per answer, several picks when it makes sense, his own words always possible. He picks before anything is built.
- **Q2, several questions:** the block takes them, drawn as picked, iPhone then Android.

## Milestones

- [x] Questions stay tappable, a provider's own ask can't hang a turn (#4999)
- [x] Several questions, one open at a time, on the iPhone (#5014)
- [ ] Android (with the Android thread, parked)
