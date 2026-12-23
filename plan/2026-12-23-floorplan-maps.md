# Two linked Floorplan maps: Product and Technical [IN PROGRESS]

Created: 2026-12-23
Branch: t3/review-floorplan-map
Worktree: /Users/ericedouard/.t3/worktrees/life/t3-547837df-5bc2dcd4f294adf7

**After a compaction: read this file, then `git log`, `git status` and the task list. Continue at the first unchecked step.**

## Done means

On main, with an independent Opus reviewer 100% happy with BOTH maps. Zero open findings on:

1. **Conceptual clarity.** Each box is one concept a newcomer understands. Same concept, same name on both maps.
2. **Plain wording.** Labels name the concept. No metaphor, no prose, no slogan.
   The owner's example: "What Life does without you" is wrong, "Proactivity & Autonomy" is right.
3. **Architecture.** No duplicate or overlapping boxes, clear separation of concerns, one home per concept, true connections.
4. **Importance and hierarchy** (owner, 23 Dec). Being a separate module does not make something equally important.
   The host is THE big one. A relay is a satellite. Front-page boxes must be peers in importance to Life;
   small or supporting parts sit one level down, inside what they support. Cards are all drawn the same size,
   so nesting, order and position must carry the importance.

Method: build all, then review all. Fix every finding, then a fresh full review of both maps. Repeat until clear.

## The owner's decisions (23 Dec 2026, "go")

- Two maps from one codebase, joined by a Product / Technical switch that opens the matching place.
- The maps are documentation: tracked in the repo, easy to open from the README, no lint and no tests on them.
- Sonnet 5.6 subagents write file descriptions only (exception to Opus for everything). Opus does structure, tracing and all reviews.
- Token spend approved (estimate 5 to 8M). Publish on GitHub Pages. Land on main.
- Delete the old custom map (`scripts/gen/product-view/`, and what only serves it). Turn on a weekly refresh.

## Rules

- The repo is public. Publish only exported maps: no Health, no local paths, no recent work. Run the privacy scan. Never print secret values.
- Say what the code does today. Every claim must be checkable in the code. Use the glossary's names (`docs/glossary.md`).
- Front page: about 6 to 9 boxes. Tests and build tools stay off the product map and out of the way on the technical one.
- Floorplan cannot lay out an edge that starts at an external box and ends at another external box. Render after every build.
- Floorplan finds only 3 endpoints here: phone to server, voice and tool links are written by hand.
- About 5 agents at a time. No simulators, no local test suites. A stale map never blocks other work.
- Deletion: check what each old file holds and who uses it. OpenSpec journeys and evidence are not part of the old map.

## Steps

- [x] 1. Ground truth: read docs, trace about 8 journeys through the code
- [x] 2. Layout chosen per map by rendering and correcting it (one line of drafts each, not three rival layouts); freeze names in a naming guide
- [x] 3. Technical and product architecture files build and render
- [x] 4. Sonnet pilot batch, checked by Opus against the code; fix the brief
- [x] 5. Remaining description batches, sampled by Opus; bad batches redone
- [x] 6. Switch page linking both maps; exports; README screenshot and link; lint exemptions
- [x] 7. Old map removed; docs and references updated
- [x] 8. Review all (fresh Opus): both maps, all four criteria, plus 20 newcomer questions. Loop until clear
- [ ] 9. PR, landed on main, GitHub Pages live and checked in a browser
- [ ] 10. Weekly refresh scheduled; owner emailed

## Log

- 23 Dec: first draft (`floorplan/architecture.json`, ignored by Git) fails to render because of the T3 to AI models edge. Use it as raw material only.
- Design of the switch: two exported pages, each with an added header switch and a panel link to the matching box on the other map (small script added after export, works from disk too). No iframe.
- Main tracks the sources (architecture files, descriptions, links, build script, screenshot). The built pages (about 9 MB each) go to the `gh-pages` branch, so main stays small.
- Tracer notes: `floorplan/.notes/*.md` (ignored by Git).
- Step 1 done. Findings that shape the maps: Host mixes many concerns, so it is the one dominant box with real parts inside;
  all phone notifications are delivered by the voice server's push code; `needs-owner` + `owner-requests` + `asks` are ONE concept (Owner requests);
  `apps/voice-identity` is the Speech service; pages and situations differ; standing instructions govern everything, not only matters;
  "relay" has three meanings, always qualify it.
- Design chosen. Technical front page: Phone apps, Host, Voice server, Desktop apps, Development + outside services. Host parts: Connectivity
  (relays live here), Sources, Memory, Matters & Commitments, Owner requests, Agents, Messaging, Background jobs, Configuration, Operations, Foundations.
  Product front page: Capture, Memory, Ask Life, Matters & Commitments, Agents, Proactivity & Autonomy, Decisions & Notifications, Messaging, Setup & Operations.
- The product map drops code-import lines (its build strips them) and shows only written concept connections.
- Generator used for the first version: `floorplan/.notes/mk.py`; after that the JSON files are edited by hand.
- Tests are not drawn: they sit beside their code. NAMING.md holds the frozen words. Pilot batch (120 files) passed my check; 18 more batches running with Sonnet 5.6.
- Between boxes the page hides file imports by default (`switch.js`); hand-written connections were compared with the imports in the code.
- The journey guide (`product-map.*`, `product-journeys.mjs`, `product-map.command`) went with the old map: it was broken too, and was a second product map.
- Publishing: `node floorplan/publish.mjs` replaces the gh-pages branch.
- After batches: rebuild, README pictures in `floorplan/images/`, then the independent Opus review loop.


**Owner, 23 Dec 03:12:** "dont fall into judge review rabbit hole though, use judgment and stop and consider finished if reviewer is doing yo-yo". Round 3 is the last full review: fix what is false or unclear, then land. No round 4.

**Owner, 23 Dec 03:20:** "add this to review: layout of diagram must feel natural and good and beautiful". Fifth criterion. Judge every view on both maps by its picture; the layout is automatic, so shape it through connections and grouping.
