# Maps: fill the gaps and add "How it works" [DONE]

Created: 2026-12-23
Branch: t3/maps-how-it-works
Follows: 2026-12-23-floorplan-maps.md

**After a compaction: read this file, then `git log`, `git status` and the task list. Continue at the first unchecked step.**

## What the owner asked (23 Dec, by voice)

- The Product map is "a little bit confusing". Make it clearer.
- Read one month of commits on main. Drop what is outdated or repeated, then find what the maps miss. Every real feature must be findable, at the right depth: not all on the first layer.
- Named examples: published pages; unlocking the Mac from the phone; every layer of transcription; the whole dictation system (on the phone, on the Mac, in the cloud).
- Complex mechanisms get their own page, explained as product AND architecture, as a workflow, easy to see:
  1. Hey Life: detection from the pendant, end of turn, when to stop, continuing to talk, the small fast model that reads intent.
  2. How Life decides what gets done: defaults, mechanisms, what the owner said (the attention layer).
  3. The private connection from the Mac to the phone with iroh: how it works, automatic reconnection, the small relay, no Tailscale.
  4. Security and privacy, as a whole map: private data, people own their things, releases signed by GitHub's build and verifiable, Mac unlock with Face ID and its key replacement.
  5. Dictation and transcription.
  6. Other areas that deserve one: find them in the maps, commits and code.

## Design

- A third map, **How it works**, beside Product and Technical, on the same engine and the same switch. Its front page lists the mechanisms in a few groups. Each opens as its own diagram of steps in order, with labelled lines, and a walkthrough that plays the steps.
- Each step says what happens for the owner, then how the code does it, with its files.
- Boxes on the Product and Technical maps link to the mechanism that explains them, and back.
- Facts come from the code on main; commits show what to look for. The later commit wins. Off by default, Mac only and not yet working are said.
- The repo is public: security pages say only what SECURITY.md or public docs and code already say. Never list an unfixed weakness; report it to the owner.
- Wording: floorplan/NAMING.md. Literal words, no metaphor, "the owner".

## Steps

- [x] 1. Month of commits read; feature list without outdated or repeated entries; gaps in both maps
- [x] 2. Mechanisms chosen; each traced in the code
- [x] 3. Third map built: engine, switch, links between the three maps
- [x] 4. Product map made clearer and gaps filled on both maps
- [x] 5. Every page looked at and corrected as a picture
- [x] 6. Independent Opus review: true, clear, literal, right hierarchy, beautiful. One full round, one recheck; stop if it goes back and forth
- [x] 7. Landed on main, published, checked live; README names the three maps; weekly refresh covers the third

## Log

**Owner, 23 Dec, second message:** judge loops again, "with a real emphasis on user experience": the diagrams should look "beautifully, disgustingly good". "Differentiate the different cards of each part of the diagram to give certain weight or importance to each." "Striking from a visual perspective, right now it still feels like a very technical thing, mostly because there is no visual hierarchy." "Apply to all of the maps."
Answer: three weights (main, normal, minor), an icon per box, a colour per area, a thick main path. Pictures judged by a fresh reviewer.

**Review, 23 Dec:** the truth review found 6 errors, all corrected. The second look at the pictures scored 7.5 to 9 on beauty and hierarchy and found 5 defects, all corrected: on three pages the thick line did not follow the usual path (`aside` in a page file now leaves out steps only some cases need). Phones show each front page as one column.

**Landed and published, 23 Dec** (#4927). A follow-up places each page correctly on the first load.
