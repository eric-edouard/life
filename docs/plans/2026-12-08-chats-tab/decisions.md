# Messaging tab: owner's decisions (8 Dec 2026)

- Name: **Messaging** (the tab). "Inbox" stays his asks.
- Amend the dated picks: "one thread, no tab bar" (23 Nov), "never an endless scroll" (28 Nov), "reactions only 👎 👍 🤩 👀" in the Messaging tab.
- "Go to full conversation": handle both beautifully, open in Life's Messaging tab or in the real app. The real app's thread is always one tap away and looks good.
- A chat = one conversation on one app, or one person merged across apps: **both, a setting**.
- Email is **not** in the list.
- Calls show **inside** a conversation only.
- Unread and mark read: wanted (investigate how it works).
- Mute, archive, pin: all.
- Media gallery: no.
- Stickers and GIFs: render as well as possible; no sending.
- Link previews: yes. Forward and copy: yes. Typing indicators: yes, wherever possible. "Edited" labels: yes.
- Messages others deleted: shown muted and small under "deleted".
- New chat or group: not for now. Multiple accounts per platform: parked. iPad and Duo layout: not yet.
- Quick draft suggestions: build.
- Group pictures: the group's own image when there is one, else stacked avatars (cap, then "+N").
- Someone writes while he types: update the thread at once; a send after the thread moved is blocked with a clear explanation, then it flows on (fresh agent draft; his manual edit kept as his draft).
- "Not sent": make it look good.
- Bridge down or Mac asleep: a global toast; actions and the send button muted.
- Languages: Life should know which languages he speaks and which he wants translated; build it if missing.
- Notifications: user-configurable per platform, chat and person. The flow that matters: the real app notifies the message; when a draft is ready, Life notifies "Draft for X is ready: <draft text>". Tapping opens that chat with the draft, straight there with a loading state, never the last or default screen.

## Second round (8 Dec 2026)

- New archive tables for reactions, replies, read state, stickers, typing: **yes**.
- Sending: what he types becomes his own card, Send is his answer; it replaces an agent's open draft in that chat: **yes**.
- Face ID on send: **a user preference**.
- Several messages in a row send as he goes (reopens the 28 Nov batch parking): **yes**.
- Drafts: **no monthly cap**; draft only when contextually needed.
- Translating his text into theirs through his model provider: **OK**; prefer an on-device iOS model where it can.
- Voice notes: **transcribe**, show the transcript nicely, and while playing color the words live as the playhead moves (as in voice naming).
- Search across all chats: **yes, make it look nice**.

## Overnight run (8 Dec 2026)

- Screens that pass the UI review pass (fresh reviewer + design critic, light and dark) count as approved for the overnight build; he may redo any in the morning.
- Every PR merges to main on its Gemini debt verdict, phone PRs included.
- The spec, the amended design picks and the new SECURITY.md lines are approved by the Gemini plan review; he reads the summary in the morning email.
- Batching: 4 PRs (Mac data, Mac acts, phone list/search/thread, phone rest), one plan review over the spec, in-workflow adversarial checks, one Gemini verdict per PR, gate once per PR, one phone install at the end.

## Start and open decisions (8 Dec 2026, evening)

- The overnight GO comes from the "Triage Open Issues" thread once audit wave 2 has merged (his instruction there). Then: fetch, rebase on origin/main, re-read architecture.md, glossary.md, .claude/rules/ and docs/plans/2026-12-08-architecture-audit/report.md, and build on the new seams.
- Run 0's open decisions (open-questions.md §3), unanswered when he went to bed: take the conservative defaults. Read receipts and typing sent to networks are off by default behind a switch; mute, pin, archive and mark-unread are Life-only; no deletion of the WhatsApp duplicates (query fix only); outgoing translation is on-device by default, his provider one tap away; his languages become structured on his truth/ entry and Person.language becomes a list (truth writes only through changeDirectoryEntry; the backfill of 18 entries waits for his OK in the morning).
- Waits on him: granting Accessibility through the new setup step (built behind a live test), the Telegram re-login, and his OK on turning contacts' language into a list.

## Third round (8 Dec 2026, night)

- His languages (his truth, his words "this is my truth"): he speaks **English and French** fluently, no translation needed. **Thai is translated.** Rule: translate anything not English or French into his memory language. Write it to his truth/ entry through changeDirectoryEntry once the languages field exists (PR B), quoting his words.
- iMessage connector setup on the Mac: a nice onboarding step for the Accessibility (and Automation) permission platform-imessage needs, baked into the iMessage connector setup.
- Contacts' language becomes a list of any languages; the 18 existing values carry over (his OK, 8 Dec night).
- Communication styles, 100% of drafts, kept fresh (his word). Today: agents get the style in their packet (desk/door/agent-actions.ts, matters/matter-list.ts) and are told to draft "as he writes to that person", but nothing checks it; styles exist only for people with a page and a 1:1 chat or mail (none for groups); refreshed nightly, a person at most weekly, 200 calls a night. Build in PR B: every draft and quick suggestion is written with the style by construction (a test fails without it); a style per group chat (how he writes there); a style made on demand when a draft needs one that doesn't exist; refresh on events (his sent or hand-edited drafts first, then a debounced count of new messages) instead of weekly only.
- Multi-bubble drafts (8 Dec night): when his communication style with someone is several short messages in a row, the draft is several bubbles (style-driven, not a fixed count) on one card, all shown as drafts. Send sends them in order, 1 s apart, each bubble turning from draft to sent as it goes. Each bubble is sent exactly as shown, once. If a send fails or someone writes mid-sequence, the rest stay unsent with the clear "Not sent" state. Edit-as-is, quick suggestions and translation work per bubble. PR B (draft shape, send loop) and PR D (UI).
- Long press on a bubble (9 Dec, his screenshots of iMessage, Telegram and Instagram: /Users/ericedouard/.t3/worktrees/life/messaging-run/refs/long-press/728f4d37-a5e6-428e-8f59-dda969b0ffe6-2e6dc9a9-a19c-405d-81fd-f92c1a107c39.png /Users/ericedouard/.t3/worktrees/life/messaging-run/refs/long-press/728f4d37-a5e6-428e-8f59-dda969b0ffe6-33dc3c95-a598-4a1b-979b-8e751047266a.png /Users/ericedouard/.t3/worktrees/life/messaging-run/refs/long-press/728f4d37-a5e6-428e-8f59-dda969b0ffe6-620bf7ed-0dcc-4253-a22f-d6269ac01911.png ): the standard messaging pattern, fully Liquid Glass. The page dims and blurs, the bubble lifts in place, a glass reaction bar floats just above it (the network's quick reactions, his current one highlighted, a + or chevron at the end opening the full emoji picker; hidden where the network has no reactions), and the glass action menu sits below the bubble with the time as its header. One shared view (MessageFocus) with glassEffect/GlassEffectContainer, the bar and menu morphing out of the bubble, native springs and a haptic; never a plain contextMenu with a separate React item. C8-page builds the lift, blur and menu with an empty bar slot; D5 builds ReactionBar and D8 plugs it in with real reacts. Native first (his word, 9 Dec): use SwiftUI/UIKit's own pieces wherever they reach (contextMenu with a preview for the lift, blur and glass menu; a palette ControlGroup for an emoji row; system glass, springs and haptics), and write custom views or animation only for what native can't do, such as a tappable bar floating above the bubble if no public API gives one. It must still look and feel great.
- Native first, everywhere in the tab (his word, 9 Dec): system components, glass, springs and haptics before custom code; custom only where native can't reach.
- Face ID before Send is removed from Life entirely (his word, 9 Dec: "nuke it out of the code base"): no setting, no gate, no prompt. Its own PR off main removes it everywhere; D drops D1's Face ID half at its rebase and never adds a Face ID step.
- Live iMessage tests may message his own account (his OK, 9 Dec): the handle is in /Users/ericedouard/.t3/worktrees/life/messaging-run/owner-test-handle.txt, read at test time, never committed or written into code, tests, docs or logs.
- Settings rebuild alignment (owner, 9 Dec; settings thread 097390c4): (1) every key of settings.json's messaging block keeps its default and allowed values in the zod schema, no hidden code defaults (the settings gate lists them, B); (2) changeChatMarks gets an Ask Life door (main session tool, his words) and a bun life command, both through changeChatMarks, its rules and action-log line unchanged (B, with tests; acts-and-sends.md and SECURITY.md updated in the same PR); (3) MessagingSettings is one self-contained view, its rows drawn only with the design system's pieces (Pieces.swift), no hand-drawn rows (C, D); (4) his languages live only on his truth entry, written only through changeDirectoryEntry, never a settings key (B).
- Heavy queue (9 Dec, PR #2779 on main): tools/heavy.sh in this worktree is main's newer copy (identical to origin/main; committing it is fine). Every simulator, mock or screenshot run goes through `HEAVY_LANE=sim tools/heavy.sh ...`, never ad-hoc lockf, and shuts its simulator down when done.
- Kit test hang (9 Dec 14:15): a full `swift test` of Kit hung 16 min at 0% CPU in the AudioPipelineTests bundle and held the Mac-wide heavy slot; it was killed. Run Kit tests with --filter for the suites you touched, wrapped in `timeout 600`; if a run sits at 0% CPU, stop it and find the hung test instead of waiting.
- HOLD (9 Dec 14:35, debt burndown thread with the owner's OK): LIFTED at 16:12 (burndown #2801 merged); this hold no longer applies. It said: never run `bun run check`, a full test suite, a push/merge, ANY simulator (no boot, no e2e, no screenshots, no UI review shots). App compiles (xcodebuild build, through tools/heavy.sh) are allowed (owner, 15:20). Targeted tests only (one test file, or a Kit --filter run). A gate agent that reaches this hold waits, checking this line every 5 minutes, up to 60 minutes.
- Compact tabs (owner, 9 Dec 14:50; refs: /Users/ericedouard/.t3/worktrees/life/messaging-run/refs/tabs/): today's system tab bar is much too large. On compact-width iPhones, tabs are small icon-only glass buttons under the field, like ChatGPT's: the chosen one in a glass pill, no labels (accessibility labels kept), Messaging's unread badge kept; when the field is focused (keyboard up) the tabs hide and the field takes the room, with a native spring. On iPhone Duo, foldables and other regular-width layouts, keep the native side tabs (sidebarAdaptable). Use a native API if one gives this; else one small custom bar built only from Liquid Glass (GlassEffectContainer, glassEffectID morph), looking native. Own PR (feat/messaging-compact-tabs), merged after C.
- Checks (9 Dec, #2800): tools/heavy.sh here is main's newest copy. While a check is red, rerun ONLY the failed step's files (bun test <file>, tsc, ultracite check <path>), never repeat `bun run check`. HEAVY_LANE=sim only for simulator, mock or screenshot runs, never for swift test.
- Landing order (owner, 9 Dec 16:15): the Settings work lands first (setting rules, then its iPhone screen), then Messaging (C, then B and the rest), then the debt batches; one landing at a time on the Mac. Before any gate run, `git fetch origin && git merge --no-edit origin/main` (main moved a lot: #2801, #2794) and resolve keeping both sides' intent. Builders never push or merge; the parent lands.
- CPU (owner, 9 Dec 16:35): keep the Mac at 80-90% CPU. Messaging runs ONE heavy job at a time (xcodebuild, simulator, gate, tsc, a bun test of more than one file), always through tools/heavy.sh; C has priority, others do light work (edits, reading, reviews, one-file tests) while C's heavy step runs. Cap parallelism: xcodebuild -jobs 6, bun test --parallel=4, swift test --jobs 6.
- Speed (release train, 9 Dec 16:45): right after your next commit, `git fetch origin && git merge --no-edit origin/main` (acd3ccb84 brings bun test --changed and the shared SPM cache: checks drop to ~15 s). Hold HEAVY_LANE=sim only around the actual simulator command, never across thinking or waiting; shut the simulator down when done.
- Settings gate landed (#2805): B's settings.json messaging keys need a row each in apps/server/src/core/setting-rows.json under a 'Messaging' section (words by Gemini via T3, never by Claude); scripts/settings-complete.test.ts fails on any stored key without a row. Merging origin/main into B conflicts in scripts/imports.test.ts (and maybe more): resolve when B resumes.
- Fast lane (release train, 9 Dec 16:55, #2813): run every heavy.sh job with HEAVY_PRIORITY=1 (Messaging is on the critical path); main's check.ts caps -jobs 8 / --parallel=6 and skips untouched Mac Swift builds. Settings B1b lands before C now.
- Settings rows (9 Dec 17:00): Gemini's words for messaging.readReceipts and messaging.typing are already in setting-rows.json. No Face ID anywhere: nothing in Life asks Face ID to turn a network on (the owner nuked Face ID; no code implements it). Drop the Face ID sentence from both rows' notes (readReceipts keeps 'Only applies where the network supports read receipts.'; typing's note goes) and from the comments in core/settings.ts and core/setting-definitions.ts.
- Main red (9 Dec 17:05): origin/main has 2 failing Kit swift tests (CardWordsTests.aCardsWordsAreTheAppsOnEverySurface, LifesEnumsTests:141). Do NOT fix them here: Settings B1b lands the fix now; merge origin/main again before the gate to pick it up. If they fail in your run, note it and move on.
- heavy.sh (9 Dec 17:08): main's newest tools/heavy.sh copied into this worktree (1-10 file bun tests go to the light lane with no wait). Pass -jobs 6 on any manual xcodebuild.
- Release train (9 Dec 17:25): never hold a heavy lane across thinking turns (no hold files or waiting loops inside heavy.sh); take sim only around the actual simulator commands.
- Release train (9 Dec 17:25): B skips its own full check: B lands only inside the combined feat/messaging-rest push, which runs the one full gate. B's gate agent: report 'deferred to the combined landing' with targeted light tests + tsc only. Never run bun run check here again.
- Release train (9 Dec 17:30): HEAVY_PRIORITY=1 is for messaging-c only until C lands; never set it here.
- Main red (9 Dec 17:42): clock.test.ts fails on scripts/run-step.ts (Date.now()). Do NOT fix it here: Settings B1b (#2821) fixes it; merge origin/main before the gate.
- 9 Dec 17:50: Settings B1b (#2821) merged: main is green again (Kit LifeLink instruction kind, CardWordsTests, clock.test). Merge origin/main before the gate.
- Compact tabs (9 Dec 17:30): the tabs run is stopped (code built and committed on feat/messaging-compact-tabs). Lane 1's UI review covers it: its first UI-review agent also runs `git merge --no-edit feat/messaging-compact-tabs` with lane 2, and reviews the compact tabs screens too.
- Lane 3 (9 Dec 18:50): D9 (draft-ready notifications) is built in messaging-d3, branch feat/messaging-phone-rest-d9. Lane 2 stops after D10's UI review. Lane 1's first UI-review agent merges feat/messaging-phone-rest-notify AND feat/messaging-phone-rest-d9 (and feat/messaging-compact-tabs).
