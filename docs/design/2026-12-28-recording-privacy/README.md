# Recording privacy

Picked by the owner on 28 Dec 2026, with the starting choices below. Not built. Open [index.html](index.html); made-up data
only. How it works: [the plan](../../plans/2026-12-28-recording-privacy.md).

## Hard requirement (the owner, 28 Dec 2026)

He uses full passthrough ("Everyone", audio and words). None of this may change his current experience.

- An existing install, or one with no stored choice, is "Everyone" with audio. No migration or update moves it.
- In that mode the new code does nothing: no hold, no deletion, no search for a spoken yes, no approval notification or
  thread message, no extra AI call, no added delay.
- Transcription (cloud choices included), voice naming, "Who's this?", playback, Hey Life and backups stay as they are.
- He is never sent back through onboarding for it. The only visible addition is the setting itself.
- The plan names the test for each line above, comparing this mode before and after. A failure blocks landing.

## Starting choices

- Unknown voices wait 24 hours; unclear audio 7 days; one short clip kept per approved person in "Words only".
- New installs start on "My conversations" with audio.

## Settled

- The pendant only: computer call recording is gone from Life (28 Dec 2026).
- On the phone only. The Mac app shows "Open Life on your phone" for these pages, as for every pendant setting; the message with Undo shows
  in its thread too.
- "Prepare to move" looks as today. Recordings still waiting are deleted from the old computer, and a phone that still has them sends them to the new one.
- "Remember the screen" stays as it is: words only, never pictures.
- The few lines around a possible yes may go to the AI provider before the person agreed, in the approval mode only (the
  owner, 28 Dec 2026). Nothing else of a held recording leaves the computer.
- No withdrawals for now (the owner, 28 Dec 2026): no spoken "stop", no purge of backups. A refusal is just not a yes, so the
  recording goes after its 24 hours. The owner's own Undo of an approval stays.
- Approved is separate from named: the strictest mode is "People who agreed". A spoken yes only matters there.

- Waiting is only a label for the person: matching, grouping and AI naming run on their voice as soon as it is approved, not before.
- The setting says "Life cuts the other voices it can hear", not "every". The measured share is shown to the owner before release.
- Without local transcription (Windows, smaller Macs), the two stricter voice choices show unavailable, with the reason. After a
  move to such a computer, Life says so at once and offers the choices that work.

## Tested, 28 Dec 2026

On his parked archive, read-only, on his word: 195,641 pendant lines over 79 days (French, Thai, English). Counts only.

- **Spotting, on the computer:** a word list, or a likeness of 0.70 or more by the search model Life already runs. Together about
  20 stretches a day with someone else in them, 9.5 with an unknown voice. All 45 invented talks about recording were caught,
  but the same author wrote the talks and the word list. A sample of 120 of the 8,553 lines just under the line held no new
  yes: weak proof that nothing is missed.
- **Judging, small model:** of 751 real stretches with an unknown voice, 5 were called a yes: 3 clear, 1 plausible, 1 wrong
  (agreeing to film clips). On 48 invented talks, 1 then 2 false approvals: sarcasm in French, and a broadcast.
- **A stronger model checks each yes:** it refused all 3 false ones, twice out of twice, and kept all 20 invented and 4 real
  ones. It runs only on a yes, so a few times a month. An approval needs both.
- **Learning the voice is the weak spot:** the two unknown people whose yes held up had 1.5 and 7 seconds of clear speech in
  that recording piece; matching wants 8. The held conversation's other pieces must add up, or the yes holds for that
  conversation only.

Not tested: whether the yes is tied to the right voice when speakers are mixed up, and transcription errors in other languages.
