# Maps: smooth opening, and the other mechanisms [IMPLEMENTING]

Created: 2026-12-23
Branch: t3/maps-motion-and-more
Follows: 2026-12-23-floorplan-how-it-works.md

**After a compaction: read this file, `git log`, `git status` and the task list. Continue at the first unchecked step.**

## What the owner asked (23 Dec, by voice)

- "This is really great", but pressing a card is glitchy and "not as snappy as the normal one". An in-between is fine: Floorplan's motion, adapted to our style.
- Make sure everything is on main.
- "Let's make it perfect and find out all of the other areas": other mechanisms that deserve a page like Hey Life.

## Design

- Motion: the layout is computed before anything moves. The finished drawing then moves as one layer: it grows toward the pressed card and fades, and the new page settles in. About 300 ms in all, no freeze over 50 ms. Selecting a card moves no title.
- Pages: only mechanisms with real mechanics that no page explains yet. Traced in the code, same rules as before (public repo, literal words, "the owner").

## Steps

- [x] 1. Motion fixed and measured on all three maps, and seen in Safari's engine
- [x] 2. Missing mechanisms scouted and chosen (ten pages; left out: how detection learns, because no install can run its training)
- [x] 3. New pages traced, built and looked at as pictures
- [ ] 4. Independent review: true, clear, safe to publish
- [ ] 5. Landed on main, published, checked live
