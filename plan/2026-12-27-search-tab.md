# Search as the third tab [DRAFTING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/search-tab-build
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

1. **By kind, in the order kinds are found** (the owner's pick of C, and the builder's order for it): Matters, People (organizations too), Projects, Settings from the phone; Asked Life, On your screen (`fast`); Mail, Notes, Photos (`memory`); Said aloud (`deep`). Three rows a kind, "All N" beside a heading that holds more, a chip per kind found. A late kind lands under what is shown, never above. "Ask Life" and "Search your chats" come once everything has answered. If a tier answers before an earlier one, it waits for it, 1.5 s at most; an earlier tier later than that joins at the end.
2. **One row.** The mark says who or what, a small badge where it came from, the title names it, the line under it is the proof with his words in full ink. A result by meaning alone has none in ink, and no label.
3. **Names are on the phone.** The tab reads matters and projects once as it opens, versioned, as people already are, so they match at 0 ms and with the computer away.
4. **Chats stay in Messaging.** No chat or message shows here. The last row carries his words over to Messaging's own search.
5. **A tap on Search shows the tab, keyboard down,** so the field doesn't move as he changes tab. A second tap, or a tap on the field, brings the keyboard. His words and results stay until he clears them.
6. **Matching starts at a word's beginning,** accents and case aside, on the server and both phones. Thai and Chinese keep matching anywhere.
7. **Opened last and Searched last** are kept on the phone only, cleared by Clear, and go with the pairing.
8. **Later, not now:** payments, calendar, places, files and to-dos have their own stores and pages. Ask Life covers them meanwhile.

## Build

- [ ] Server: `search_phone` returns mail, notes and photos as structured hits (`kind`, `ref`, `at`, who, title, snippet) from the rankings `search` uses, never by parsing its prose. New tier `memory` between `fast` and `deep`. Same hidden and deleted filters as `search`, each kind with a refusal test. Runs in the search worker. · S01
- [ ] Voice server: recordings by words answer without waiting for the embedder. Measured on the same 199 searches: 0.4 s at the median when the question's vector took under 0.3 s (43 searches), 4.7 s when it took longer (156), and 82 ran past 4.9 s of the 5 s limit. The wait is the busy embedder, shared with indexing, not the recordings. It gives the embedder 5 s (`QUERY_TIMEOUT_MS`) before falling back to words, and `searchVoice` gives up after the same 5 s, so the fallback never arrives. The embedder's share must end well inside the caller's, proven with an embedder that never answers. Its `/search` also refuses under 3 characters, which the phone shows as "unavailable". · S02
- [ ] iOS: `AppTab.search` with its own path. Remove `TabPager`, `swipesBetweenTabs`, `SearchPresentation.origin`, `closeSearch`, `CompactSearchZoomSource`, `compactSearchCenter`, the rail's Search button and the "chat over Life's search" exception. One `TabView` everywhere. · I01
- [ ] iOS: the tab as picked, on the same composer glass. · I02
- [ ] Android: the same tab, `HorizontalPager` gone. · A01
- [ ] Docs, gates and picks: supersede the 25 Dec sideways swipe, `global-search` and "two tabs"; the `design-decisions`, `thread-covers` and `SR1SearchTests` cases. · D01

S01 and S02 land alone. I01, I02 and A01 land together.

## Risks and checks

- The native `TabView` ran until #5941 brought `TabPager` back for the swipe alone; the pager then collected keyboard fixes (#5996, #6123). Removing it is proven on the thread's numbered grid (`docs/design/thread-scroll-acceptance.md`) before anything is built on it: if the system `TabView` brings a jump back, keep the plain container without its gesture and slide.
- "Smooth Chat and Composer Interactions" is changing the same bars. Read its state and take its merged work before I01.
- To verify: which page a project opens. No phone has one; the first try is the page a note opens in, fed by `read_area_page_by_area_or_project`.
- Would expose a wrong result: a hidden person's mail in the results; a row that moves while reading; "Nothing found" before recordings answered; the field at another height on one tab.
- `search_phone` is on a strict path: independent plan review before the build, independent code review before landing.
