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

`voice.heyLifeCheck`, in Privacy (where he asked for it):

- `wake` (default): the ask goes once the voice that said "Hey Life" is his.
- `everything`: today's rule, unchanged. Any word not surely his or surely someone else's refuses.

In `wake`:

1. The request starts at the first greeting with Life's name whose voice is his (`ownerTurnOf`, same thresholds). Someone
   else's "Hey Life" is passed over, before the comparison and after it. No greeting of his: refused, as now. A bystander
   alone still never triggers Life.
2. The greeting's voice is the longest clean stretch (`cleanClipRange`, so a friend's laugh over part of it doesn't lose
   it) of its own turn; when that is under 1.5 s, of a later turn of the same speaker label. Never an earlier turn: what
   he said before a friend's "Hey Life" proves nothing about it. None: refused (`short_greeting`).
3. After it, words are kept unless their speaker is clearly someone else (`isClearlyNotOwner` on that speaker's longest
   clean stretch, one sample a speaker). Unsure, short or unplaced words stay in. Each clean turn under the greeting's own
   label is compared, so his own request counts as confirmed; the others cost one comparison a speaker, whatever the
   number of turns.
4. When any kept word is not in a turn confirmed as his, the answer says so (`isPartlyUnconfirmed`). His phone passes it with
   the ask, and it does two things. Code holds a message that ask wants sent for his own Send (`sendHoldOf`, beside the
   request he turned away from). The prompt says the fact: some of these words may have been said by someone near him,
   and theirs give no authority.
5. Thai or another language the local model can't hear refuses, judged on every kept turn.

No memory of an earlier confirmation: comparing one sample is cheap, and remembering a greeting by its instant could let
a friend's "Hey Life" a second away pass as his.

Same in both: quiet ranges, a restarted pendant and the 12 s wait. A follow-up has no "Hey Life" of its own, so each of
its turns is still checked; else any talk near him after an ask would become one.

On the phone, lost audio refuses once it adds up to more than 200 ms in the whole request, in both modes: less than
the "don't" the rule guards against. The stretch before the wake is cut only at a gap over 200 ms, so a small one no
longer clips "Hey".

## What this gives up

A friend whose voice the computer is unsure of can add words to a request he started. They reach Life marked as
possibly not his, and can never make a message go without his Send. `ask-before-send` and the one-chat rule are
unchanged. `SECURITY.md` says it.

## Proof

- Regression cases on `heyLifeOwnerTextOf`'s wake path: his greeting then an unsure turn (kept), a clear stranger (cut),
  a stranger's greeting alone (refused), a stranger's greeting then his (starts at his), a short greeting with and
  without a longer turn of the same speaker, Thai (refused); the same inputs under `everything` give today's answers.
- His own talk, then a friend's short "Hey Life" under the same label: refused. A friend's laugh over part of his greeting:
  goes. His request with an unsure voice asking to send: the card waits for his Send; with none, it goes as today.
- Kit: one 83 ms gap passes, 200 ms passes, 220 ms refuses, four of 180 ms refuse; 83 ms before the wake keeps "Hey".
- Live: `bun run events hey_life` before and after, `auto_sent` against `auto_send_skipped` and `askedMs`.
