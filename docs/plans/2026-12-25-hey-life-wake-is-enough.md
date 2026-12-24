# Hey Life: his "Hey Life" is enough

25 Dec 2026. Changes the rule of [the verified send](2026-12-21-hey-life-verified-auto-send.md) on the owner's ruling of today:
once anything in the flow confirms that he said the wake words, that is enough; a setting keeps the stricter check of every word.

## What was wrong

Over four days the fast send went through 3 times and was refused 88 times. A refusal falls back to the recording, which
takes 10 s and more: that is the slow "Confirming". Reading the real asks of the last two days against the log:

- Two of five were refused over an 83 ms and a 43 ms gap between two pendant pages, less than any word lasts.
- The one that went took 3.1 s at the computer, after 1.9 s to notice he had stopped.
- With other people talking, every turn is compared, one after the other, and any unsure or short one refuses the whole ask.

## The rule

`voice.heyLifeCheck`, in Privacy beside Hey Life's other choice:

- `wake` (default): the ask goes once the voice that said "Hey Life" is his.
- `everything`: today's rule, unchanged. Any word not surely his or surely someone else's refuses.

In `wake`:

1. The request starts at the first greeting with Life's name whose voice is his (`ownerTurnOf`, same thresholds). Someone
   else's "Hey Life" is passed over. No greeting of his: refused, as now. A bystander alone still never triggers Life.
2. The greeting's voice is read from its own turn, or, when that is under 1.5 s, from the longest clean turn of the same
   speaker in the same audio (local diarization's label). None: refused (`short_greeting`).
3. After it, words are kept unless their speaker is clearly someone else (`isClearlyNotOwner` on that speaker's longest
   clean turn, one sample a speaker). Unsure, short or unplaced words stay in.
4. Life is told that words may be someone's near him and give no authority: the line a follow-up already carries (`ASIDE`).
5. The greeting is confirmed while he still talks: `prepareVerifiedHeyLife` runs from the first preview that has it, not
   after 10 s, and remembers that greeting's instant (memory only, last few asks). At his speech end a remembered
   greeting (within 1 s, same span) needs no comparison: only the words are heard. A new speaker still is compared.

Same in both: quiet ranges, a language the local model can't hear, a restarted pendant, and the 12 s wait. A follow-up
has no "Hey Life" of its own, so each of its turns is still checked; else any talk near him after an ask would become one.

On the phone a gap up to 200 ms between packets no longer refuses. A longer one may hide a "don't" and still does.

## What this gives up

A friend whose voice the computer is unsure of can add words to a request he started. They reach Life marked as
possibly not his. A card's send rules, `ask-before-send` and the one-chat rule are unchanged. `SECURITY.md` says it.

## Proof

- Regression cases on `heyLifeOwnerTextOf`'s wake path: his greeting then an unsure turn (kept), a clear stranger (cut),
  a stranger's greeting alone (refused), a stranger's greeting then his (starts at his), a short greeting with and
  without a longer turn of the same speaker, Thai (refused); the same inputs under `everything` give today's answers.
- A confirmed greeting is not compared again; a different one is.
- Kit: 83 ms passes, 200 ms passes, 220 ms refuses.
- Live: `bun run events hey_life` before and after, `auto_sent` against `auto_send_skipped` and `askedMs`.
