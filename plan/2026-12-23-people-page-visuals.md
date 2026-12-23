# Visuals on people and organization pages

Status: 2026-12-23. The owner said yes to the look, the prompt `person-visual.v1` and the build, and asked for a richer page
(next section). The pipeline passed independent review; a recheck of the richer input
found four gaps, resolved in "The input" below.

> **Scope of the first PR (23 Dec 2026).** The owner is rethinking the page (freer, more context per person, perhaps a
> stronger model and an update instead of a redraw). The PR holds only what survives that: the one input function, the
> cache, the pass with its checks, serving to his phone, the counted facts and the wire. Its prompt is a placeholder and
> **no job calls the pass**. Three differences from the text below: a drawing whose texts changed loses its file on the
> next full pass (not only when nothing is shown), a drawing with a script is refused (its output can't be checked), and
> the prompt has no recheck cases yet.

## What the owner asked for on 23 Dec

- **A glance on the first screen, more and more on scroll, extensive at the end.**
- **People are round, organizations a rounded square, everywhere in the app.** `Face` alone decides, from the party's kind.
- **Ways to reach them high up, right under the name**, newest used first.
- **More personal:** where they live, age, since when you know each other, the relationship.

The page, top to bottom:

| Part | Drawn by | From |
|---|---|---|
| Face, name, what they are to him | app | directory |
| Home, age or birthday, known since | app | directory, Contacts; "since" is the first message counted by code |
| Ways to reach them, newest used first | app | `reach`; an organization shows its people here |
| What needs him | app | open cards, matters |
| Where things stand, one line; the next date | model | situation |
| Lately, promises, their life now | model | situation |
| Years together: days written per year | app | exchange counts |
| Years together: a few chapters | model | the story part |
| Numbers, details, How Life handles this | app | exchange counts, directory |

Found while drawing real pages:

- **Most organizations have no text.** Their situation needs episodes naming them, which few have. Draw an organization
  from its own situation and the situations of its `projects` (`project-situations.ts`), under the same hiding rules.
- **Instagram and LINE are missing from `reach`** even when they are the most used: no link opens the chat. Open the
  chat in Life's own Messaging tab there.
- **"Known since" comes from code, never from the story:** one story starts two years before the first counted message.
- **The first line stays discreet:** the phone may be seen by others, so intimate details come lower down.
- A home known only from the text may be said by the drawing, never put in the app's own facts line.

## Goal

Opening someone, or an organization, the owner sees where things stand in five seconds. Today that is a block of text
(`SituationView`, up to several screens). Life draws it instead, as it already does for matters and cards.

## Decisions

1. **The text stays the truth.** The situation step keeps writing cited text; assistants and search keep reading it. The
   visual is a drawing of that text, made by a second, fast call, and holds nothing the text doesn't.
   Rejected: the situation step writing HTML itself. A failed drawing would then cost the text, every prompt change
   would rebuild every page with the main model, and search and assistants would read markup.
2. **Redrawn when the text changes, never by the clock and never on opening.** One supervised job in the watcher, beside
   `watch.card-visuals`, looks every 5 minutes and at host start and draws only pages whose shown text changed. A page
   with nothing new costs nothing. Not in the night process: its retry count would reset at each run, its calls go one
   at a time and hold up the steps after it, and a hidden source, a merge or a rename starts no situation step.
3. **One freshness rule, which is also the privacy rule.** The key is a digest of the prompt, the name, the kind (person
   or organization) and the parts the page shows now. One function gives those parts to the page, to the pass, and to
   the check before writing: it reads only the cited episodes, then applies hidden sources and the people check.
   A deletion that reached the situation hides the whole situation until it is rebuilt, and the drawing goes with it.
   A drawing is never less strict than the text, and no stricter: a part citing only the page can still mention a
   hidden source, as the text can.
4. **Only the middle of the page changes.** Face, name, open cards, matters, details, ways to reach them and "How Life
   handles this" stay native: they are live, a drawing is not. The drawing never repeats them.
5. **Short pages stay text.** The model answers `visual: null` when two or three sentences say it better.
6. **The owner's own page is left out.** It is written for assistants and is long.
7. **Dates are absolute.** No "tomorrow", "in 3 days", "today" or "next": a drawing can be days old.

## Build

- `memory/pages/person-visuals.ts`: cache in `LIFE_STATE_DIR/visuals/people/<id>.json`, same shape as
  `visuals/{asks,matters}`, and the pass (2 at a time, two tries per key at least 5 minutes apart, 3 minute timeout).
  Share only the cache file reading and writing and the ref filter with the ask and matter passes; each keeps its loop.
  No input shown, no call. Cited episodes come from
  `readEpisodesByIds`, never `readStandingEpisodes`, which holds no people and would fail the people check.
- The watcher job: `unlessOverReserve`, skipped on a measured copy. The host injects `findRef` and the add-ons' live refs.
- **Checked before it is kept:** `unsupportedNumbersOf` on the drawing's visible words, title and fallback against the
  shown parts. A number the text doesn't hold counts as a failed try. Shown parts are read again after the call: a
  changed key is not written.
- **Served only to the owner's phone:** in `openFetched`, for `person:<id>/now`, after `personNowOf` has fitted its
  lists, so a drawing takes none of their room. Agents, the main session and the command line keep getting the text.
  Links are checked again when served, and the key is computed from the very parts being sent.
- **The input: one function, built by the host** and given to the pass, the check before writing and `openFetched`,
  since `memory/pages` may not import `personal/` or the matters. The key is computed from it. Name, kind, and three
  labelled inputs: `situation` (the shown parts), `story` (`readStoryText`) and, for an organization, `projects`
  (`[{ name, parts }]`, each from `readMatterRowsNow({ project }).project.situation`, already filtered for deletions and
  hidden sources). A history file it can't read skips that person, never the pass.
- **Who is drawn:** everyone with a situation, and directory organizations with a visible project part. A file goes only
  when its subject has no shown input at all, so an organization with project text alone is drawn once, not each pass.
- **App facts:** `{ firstAt, daysByYear }` from `readExchangeCounts()`, attached in `openFetched` beside the visual, for
  the phone only, after the lists are fitted. Nothing when nothing was counted. Shown as "first message", since that is
  what it is. Home and age are already in `details`.
- `prompts/person-visual.v1.md`: an organization's own are only the things the text ties to it by name; anything else
  from a shared project goes under the project's name or is left out. Never say since when they know each other (the app
  does). The first line is discreet: nothing intimate, medical or about money troubles, which come lower down. Same HTML contract as `matter-visual.v1`.
  Organizations lead with what is going on with them (paid, due, promised), people with what is going on in their life
  and between them and the owner. A year only when the text has one. With its catalog entry, `versions.json`, `derived.md`, glossary and activity words.
- `ProfileView`: `RichVisualView` in place of `SituationView` when a visual came, the text otherwise and on failure.
  An open page keeps the first of the two it showed, so nothing moves under a thumb, except that a drawing the
  refreshed read no longer has is removed.
- Android shows no situation yet: tell its thread the field exists.

## Proof

- Through `fetch`: the phone gets the visual, an agent doesn't, and the page's lists are identical with and without it.
- Unchanged text asks nothing; changed text redraws; the pass's key is the page's key with a hidden source and with an
  add-on on; a deletion or a newly hidden cited episode stops the drawing at once; one during the call stops the
  write; a number not in the text is refused; two failures leave the text; the owner's page is never drawn.
  The deletion case also goes in `personal/deletion-hides-derived.test.ts`.
- Quality: draw one person and one organization from real data, on the host only, and compare every date, amount and
  name with the text before drawing the rest. If the fast model gets a fact wrong, use the main model.
- Then the real screens on a simulator, iPhone and Duo, and the live phones.

- Project text: hiding a cited step's source, or deleting something it was shown, stops the drawing at once. Story:
  deleting from one of its months, or switching the add-on off, does the same. An organization with project text only is
  drawn once and the second pass asks nothing.
- The real-data check includes an organization on a shared project: whose is each amount?

## Cost

About 11 to 24 pages change a day of 36, so at most that many short calls when each changes once, plus 35 the first time.
Pages that change several times a day are drawn each time. Watch the count the first week. Project text can change every half hour and redraws each
organization that lists it: if the first week is busy, set a minimum gap per page.
