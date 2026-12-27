# Search as the third tab [IMPLEMENTING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/search-tab-build
PRs: #6153 (S02), #6155 (S01)
Design: [docs/design/2026-12-27-search-tab](../docs/design/2026-12-27-search-tab/index.html) (picked 27 Dec 2026: C, by kind)

## Goal

One place finds anything in the owner's life but his chats. Search is a third tab beside Life and Messaging, in place of the round button at the bottom right. The field, the tabs and the blur under them stand at the same place on all three tabs. Swiping between tabs goes. Both phones.

Asked by the owner (27 Dec 2026): third tab, reuse the search there is, no swipe, same composer and blur everywhere, people, projects, matters, transcripts and mail, chats kept to Messaging, words and meaning, live results with the fast ones first, "nothing" only once settled.

## What there is

- iOS: `Search/` is a page pushed on either tab (`OutsideThread.search`), with its origin tab, its zoom source and its exits. `Root/TabPager.swift` (303 lines) exists for the swipe; the Duo held sideways already uses the system `TabView`.
- Android: `search/` is a pushed page; `Shell.kt` holds the tabs in a `HorizontalPager`.
- Server: `search_phone` gives Life's answers and screen words (`fast`), recordings and screen by meaning (`deep`). Mail, notes and photos are already ranked by words and meaning in `memory/search/search.ts`, for agents only, as prose.
- Time on the owner's Mac, 24 to 27 Dec, 199 agent searches: median 0.6 s for the question's vector, 0.9 s for mail and notes, 3.2 s for recordings, 11 s for recordings at the 90th percentile. `search_phone` `fast` answers in about 5 ms.
- A word matches inside another ("please" for "lease"): `GlobalSearch.matches` and `matchesAll` use `contains`.

## Decisions

1. **By kind, in the order kinds are found** (the owner's pick of C, and the builder's order for it): People (organizations too), Matters, Projects, Settings, Asked Life, On your screen, Mail, Notes, Photos, Said aloud. Three rows a kind, "All N" beside a heading that holds more, a chip per kind found. That order is what the reads usually give; a kind found late goes under the ones shown and stays there until he types again. Nothing waits for a slower read, and a row on screen never moves: a later read adds to its kind, without doubles. "Ask Life" and "Search your chats" come once everything has answered. "Nothing found" only when every read answered; when one failed, what could not be looked in is named instead.
2. **One row.** The mark says who or what, a small badge where it came from, the title names it, the line under it is the proof with his words in full ink. A result by meaning alone has none in ink, and no label.
3. **People and settings are on the phone; matters and projects are named by the computer** in `fast`, which answers in milliseconds. A directory of them on the phone would be a second copy to keep fresh and to hide from. (Changed after the plan review: the reads the phone has leave out sleeping, closed and finished ones.) With the computer away, the phone finds people, settings and what it holds of Asked Life, and says so.
4. **Chats stay in Messaging.** No chat or message shows here. The last row carries his words over to Messaging's own search.
5. **A tap on Search shows the tab, keyboard down,** so the field doesn't move as he changes tab. A second tap, or a tap on the field, brings the keyboard. His words and results stay until he clears them.
6. **Matching starts at a word's beginning,** accents and case aside, on the server and both phones. Thai and Chinese keep matching anywhere.
   **A misspelt word finds what he meant** (added after the intent check, 27 Dec 2026): a word that starts nothing in Life's memory is respelled as the closest one it does hold (`memory/search/respelling.ts`), by the server alone. Each kind keeps what holds the word as typed; one with nothing shows what holds it respelled, and the phone looks through its own people, settings and answers for it too (`spelled` in the reply). A word the memory knows is never respelled, so "march" never brings Marcel. Out of reach, words are matched as typed.
7. **Opened last and Searched last** are kept on the phone only, cleared by Clear, and go with the pairing, and when he hides or deletes anything in Life.
8. **Later, not now:** payments, calendar, places, files and to-dos have their own stores and pages. Ask Life covers them meanwhile.

9. **Every result opens a page that exists:** a matter, a person and a setting their own; an answer its place in the Life chat; mail, notes, photos, screen and recordings the evidence page, by their ref (`fetch`), so one mail opens and never the rest of its thread. A project gets a small page from `read_matters(project:)`: its goal, where it stands, its matters.

10. **Settled while building iOS:** what the phone holds of Settings and Asked Life waits for `fast` (at most 600 ms, not at all out of reach), so People, Matters and Projects stand first. "Opened last" keeps only named things: a person, a matter, a project, a setting. Both search fields (Search, Messaging) are one row always and Return searches (`AskComposer.isSearch`); the microphone and the clear key stay.

## Plan review

Independent (gpt-6.3-astra, 27 Dec 2026), at `620574382`: reshape, four blockers, all taken.

1. Agent search keeps hidden people on purpose, so its filter is not enough. What he hid is refused where hits leave memory for the phone, one refusal test each.
2. The ranking without mail holds chats. Sources are picked before ranking.
3. A directory on the phone would miss sleeping, closed and finished ones. Decision 3.
4. The 1.5 s hold and "never above" contradicted each other. Decision 1.

Its optional cut of S02 was not taken: it had not seen the measurements (82 of 199 searches ran into the 5 s limit).

## Milestones

- [x] Server: `search_phone` tiers `memory` (mail, notes and photos by words) and `meaning` (the same by meaning), apart so words never wait for the embedder; `fast` names matters and projects. · S01
- [x] Voice server: recordings by words answer while the embedder is busy: the question's vector gets 2.5 s of the caller's 5 s. Two characters are enough. · S02
- [x] iOS: `AppTab.search` with its own path. Remove `TabPager`, `swipesBetweenTabs`, `SearchPresentation.origin`, `closeSearch`, `CompactSearchZoomSource`, `compactSearchCenter`, the rail's Search button and the "chat over Life's search" exception. One `TabView` everywhere. · I01
- [x] iOS: the tab as picked, on the same composer glass; the project page. · I02
- [x] Android: the same tab and page, `HorizontalPager` gone. · A01
- [x] Docs, gates and picks: supersede the 25 Dec sideways swipe, `global-search` and "two tabs"; the `design-decisions`, `thread-covers` and `SR1SearchTests` cases. · D01

- [x] Misspelt words, on the server and both phones. · F01
- [ ] Smoothness: tab changes with results, keyboard closing, open and back, on both phones. · F02

S01 and S02 land alone. I01, I02 and A01 land together.

## Risks and checks

- The native `TabView` ran until #5941 brought `TabPager` back for the swipe alone; the pager then collected keyboard fixes (#5996, #6123). Removing it is proven on the thread's numbered grid (`docs/design/thread-scroll-acceptance.md`) before anything is built on it: if the system `TabView` brings a jump back, keep the plain container without its gesture and slide.
- "Smooth Chat and Composer Interactions" is changing the same bars. Read its state and take its merged work before I01.
- Settling is tested with reads answering in reverse, a late double, words typed A, B, A, a cancelled read, a read that fails and one that never ends.
- Would expose a wrong result: a hidden person's mail in the results; a row that moves while reading; "Nothing found" before recordings answered; the field at another height on one tab.
- `search_phone` is on a strict path: independent plan review before the build, independent code review before landing.
