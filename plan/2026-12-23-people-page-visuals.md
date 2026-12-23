# People and organization pages [IMPLEMENTING]

Created: 2026-12-23. Branch: `t3/people-visuals`. PRs: #4973 (header, merged), #4957 (draft, to be reshaped to this plan).
Replaces the earlier version of this file, which drew one visual from the situation alone.

## Goal

The owner opens someone and knows in five seconds where things stand, then keeps scrolling into something that could only
be about that person. He approved this shape on 23 Dec 2026 ("yes it's good, go"):

| Part, top to bottom | Written by | Form |
|---|---|---|
| Face, name, facts line, ways to reach them | app | native, merged in #4973; the facts line is new |
| Now: headline, two sentences, rows (coming, to do, open) | `person-now` call | JSON, native |
| Lately: up to 5 days | `person-now` call | JSON, native |
| One picture | `person-portrait` call | HTML in `RichVisualView`; title and caption native |
| What they are like with him, one real quote | `person-portrait` call | JSON, native |
| Your years, one line each, days counted by code | `person-portrait` call | JSON, native |
| Requests, matters, details, How Life handles this | app | native, as today |

If he needs to find it, it is structured. If he needs to feel it, it is the picture.

## Decisions

1. **Two calls, split by how fast their source moves.**
   - `person-now`: from the situation (and an organization's project situations; not the story), on the owner's normal engine. Runs when
     the shown text changes. This is the pass #4957 already has, returning JSON instead of HTML, with its exact-input
     key unchanged.
   - `person-portrait`: from the closed months, the story, the persona and the instructions below. Runs when one of them
     changes. Every input is a trigger, so a corrected text never lives on in a portrait. The situation is not an input: the present is `person-now`'s.
     The previous portrait is not an input either: it could bring deleted words back.
2. **The portrait runs on Claude Opus, or not at all.** Same prompt, same four real people, one blind call each, 23 Dec:
   the default OpenRouter model made pictures with layout faults or plain lists in most of 8 tries (about $0.01 each);
   Opus made 4 sound ones of 4. The owner said yes to
   using his Claude plan for it on 23 Dec 2026.
   - One setting, `portraitEngine`, unset by default: unset means his main engine, and only when that is Claude. So a
     user who chose another provider sends Claude nothing unless they pick it. Without Claude the page has no portrait.
   - The model is pinned to the `deep` tier past `memoryTier`, which today turns every Claude call into Haiku.
     `memoryTier` itself does not change.
   - `spareQuota(engine)` is asked for the portrait's own engine before each call: `unlessOverReserve` reads the main
     engine only. Signed out (`readEngineCheck(engine).signedIn`: an unread
     quota passes) or over the reserve, the pass stops and counts no failed try. The shared loop holds this for both.
   - The setting also reaches `setting-rows.json`, the engine lists of `settings-view.ts`, the sign-in check in
     `integrations.ts` and `SECURITY.md`.
3. **No preview step, no agent, no scripts.** One tool-less call was enough. Touch in the picture is CSS only.
4. **A portrait hides on any deletion, with no tracking of whose.** It stores when its inputs were read, and is served only when
   `hasDeletedSince(readAt)` is false, the add-ons it used are on, and `refOf(ref)` is still `ref`. A portrait hidden by a deletion is due: its inputs are
   read again, and when they are the same it gets a new `readAt` with no model call, otherwise it is redrawn. It joins
   `personal/deletion-hides-derived.test.ts`, and the `shownKeyOf` rule in `memory.md` names this second way.
   Two limits, the same as the months and personas it reads: hiding a source does not take its words out of them, and a
   chat moved to another person leaves them only once they are rebuilt. A rebuild then triggers the redraw.
5. **The text stays the truth.** Agents, search and the command line keep the situation text. Only the owner's phone gets these.
6. **Defaults, and his word.** The prompts hold the defaults. His standing instructions override them, for everyone or
   for one person. The portrait reads, and is triggered by, only the lines that are words alone and the `sensitive`
   ones: an alert or a budget redraws nothing. A new `sensitive` line hides at once the person it is about (everyone for `all`),
   that person read through `refOf`. A words-only line redraws everyone, since its scope is free text.
7. **Private moments:** never on the first screen. In Lately they are covered until he taps them (his answer, 23 Dec 2026); the
   model marks them (`isPrivate`).
8. **Not drawn:** his own page; someone with no situation and no project text. No portrait when there are no months.

## Code guarantees

- A quote is one the months already hold with `writer: "them"`, verbatim, or it is dropped (a persona's quotes don't say who wrote them). Numbers of three digits or more
  are in the source (`unsupportedNumbersOf`), or the try fails;
  the date fields are left out of that check. Dates parse and are not in the future for Lately.
- The picture passes the existing visual contract: no script, no outside address, size cap. Also no `<use>`: a reused shape
  lost its colours in the one faulty try. Dates are absolute.
- Nothing is written when he deleted something during the call (`refuseIfDeletedSince`) or an input changed meanwhile.
- A failed or missing part falls back alone: no `now` shows the situation text, no portrait shows nothing.
- An open page never moves under his thumb: a newer result shows at the next opening, a hidden one goes at once.

## Build, in order

1. #4957: the `person-now` pass returns JSON (headline, text, rows, lately); wire type; Swift decode.
2. `person-portrait`: the pass in `memory/pages/` with an injected reader (it shares step 1's cache file and loop); months,
   story and persona come through `personal/personal-add-ons.ts`, composed in `host/matters/`; the engine setting; the
   prompt `person-portrait.v1`, tried on the four people without the situation: as good or better (6 tries, 1 fault).
3. `ProfileView`: native sections and the picture; the facts line (home, age or birthday, first message).
4. The watcher job, beside `watch.card-visuals`, `unlessOverReserve`. Draw 4 pages live, check, then the rest.

Known data fault: #4938 (some early chats credited to the wrong person). The portrait skips months before that person's
first counted message until it is fixed.

## Proof

- Both passes: unchanged input asks nothing; a situation change redoes `now` and not the portrait; a new month redoes the
  portrait; a deletion or an add-on switched off hides the portrait before any redraw; a deletion during the call stops
  the write; after a deletion elsewhere the portrait is hidden, then back with no model call;
  an alert instruction redraws nothing; the owner's own quote is never given as theirs; an invented number fails the try.
- The portrait resolves to Opus with `memoryTier` unset. A Claude plan over its reserve stops portraits while OpenRouter
  is the main engine, and leaves no failed try behind.
- Through `fetch`: the phone gets the parts, an agent gets the text, and the other lists are identical either way.
- The four real pages against their sources, then the real screens on iPhone and Duo.

## Cost

`person-now`: about a cent a call or less, 11 to 24 people a day. `person-portrait`: 23,000 to 111,000 tokens in and 5,000 to
7,000 out per person, 36 people the first time, then mostly weekly (the persona's rhythm).

## Milestones

- [ ] Now and Lately · P01
- [ ] Portrait and picture · P02
- [ ] The page in the app · P03
- [ ] Live for everyone · P04
