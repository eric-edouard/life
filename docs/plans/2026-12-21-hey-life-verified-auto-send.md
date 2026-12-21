# Hey Life hands-free: only his verified words go by themselves (21 Dec 2026)

The owner approved hands-free live words on 21 Dec 2026: at his speech end, the live words go as his ask, with no tap.
The live words (`POST /dictation/hey-life`) are a plain transcription of everything since the wake, with no
diarization and no speaker check. The spoken path acts only on his verified voice (`hear-wake-words.ts` `spansIn`,
`speakers/decide.ts`). A tap approves exactly the words he sees; an automatic send has no tap. So it goes only on
speech the same rule names as his. Otherwise nothing goes, and the spoken path stays his ask.

## Measured (live identity service, Mac load 6 to 8, synthetic TTS clips, interactive priority)

| Call | Audio | Time |
| --- | --- | --- |
| `/transcribe` (Nemotron turns + Parakeet words) | 6.3 s, one voice | 0.23 to 0.25 s |
| `/transcribe` | 4.9 s, two voices | 0.19 to 0.20 s; split into 2 speaker turns correctly |
| `/embed-ranges` | 1 range | 0.50 to 0.52 s |
| `/embed-ranges` | 2 ranges | 0.78 to 0.86 s |
| `/embed-ranges` | 4 ranges | 1.18 to 1.19 s |
| `/dictate` preview (today's live words) | 6.3 s | 0.11 to 0.49 s |

Estimate from speech end to send: 2 s of quiet (detection), plus about 0.2 s of turns, plus about 0.5 to 1.2 s of
embeddings. That is about 3 to 3.5 s, against about 17 s today. Real asks run longer than these clips; embedding time
grows with the number of turns, so one voice talking (one or two turns) stays near the low end.

## Shape

1. **Voice server: `POST /dictation/hey-life/verified`** (device token, same query and the same holds as the preview:
   `heyLifePreviewHeld`, so Mac dictation and the switches hold it the same way). Steps:
   - interactive `/transcribe` gives speaker turns and words;
   - interactive `/embed-ranges` embeds each turn;
   - each turn is judged by the spoken path's owner rule, extracted from `decisionOf` into one exported pure function
     both paths call (`ownerTurnOf`: nearest the owner at `ownerTurn`, or `ownerShortTurn` with `margin` under
     `shortTurnSeconds`, and not `isMoreLikeStrangers`).

   The route answers `{ text }` (his words) only when an owner profile exists and **every** turn holding words is his.
   That includes the first turn, which holds the greeting. Any other turn, or a turn too short to embed, gives
   `{ verified: false }`: never a partial text. The route logs ids, counts and ms only, never words.
2. **Phone:** at speech end, `HeyLifeLiveWords.lastHearing` (already built, bounded) runs this route instead of the
   preview, bounded at 3 s. It sends only verified words, through `LifeThread.sendHeyLifeWords(ask:speechEnd:)` (already
   built: the tap's path, `wroteAt` = speech end). Unverified, refused, busy or past the bound: nothing goes. The
   preview stays the bubble's words, and his tap stays his approval of what he sees.

**Mixed recording: fall back, never send part of it.** His words alone, with a bystander's cut out, may change the
meaning ("no, book it for four" said by someone else), and his remaining words may lean on what was cut. The spoken
path sees the whole span and its verified turns. Falling back costs only speed.

## What it keeps

- A bystander's "Hey Life" never goes: its first turn is not his.
- No new data leaves the Mac: the identity service is local (`SECURITY.md` unchanged in substance). SECURITY.md and
  `.claude/rules/agent-service.md` gain one line naming this second place his voice is verified.
- One rule for "his": the same thresholds as the spoken path, from one function.
- Never twice: unchanged (`wakeStart` and the span rule bounded at the speech end, already built and tested).

## Tests

- Voice server, route:
  - a bystander's wake turn gives `verified: false`;
  - his turn then another voice gives `verified: false`;
  - his turns only give his words;
  - no owner profile, `identity_busy`, a turn too short to embed, or the Mac's dictation all give no text;
  - `ownerTurnOf` stays equal to `decide`'s per-turn result on existing fixtures.
- Kit: an unverified last hearing sends nothing; a verified one sends at speech end (already covered by the auto-send
  tests, with the hear answer split into verified and unverified).

## Open for review

- Requiring every turn to be his (instead of keeping only his turns) is stricter than the brief allows; chosen for
  meaning, above.
- The thresholds were tuned on whole blocks. On a short ask, one turn of 2 to 6 s falls under `ownerShortTurn` and
  `margin`. That is the same rule the spoken path applies to a short wake turn.

## Built and live (the owner's rulings of 21 Dec 2026: hands-free yes, ship live)

- The route gives `{ text }` or `{ text: null, why }` (`NOT_VERIFIED`). The first worded turn must hold Life's wake by
  its name with words after it (`wakes()`: a misheard "hey live" or a bare greeting is `no_wake`). Each worded turn needs
  a clean sample of at least 1.5 s (`sampleRange`), else `no_clean_sample`. The Mac's dictation is checked again just
  before `/embed-ranges` (`held`). Device token only, never in `READS`, `no-store`.
- The phone: `HeyLifeLiveWords.verifiedWords` (bounded), then `LifeThread.sendHeyLifeWords(_:ask:speechEnd:)` with the
  route's text, never the bubble's. He speaks on meanwhile and nothing goes. `LifeApp.sendVerifiedWords` runs it at
  each speech end, bounded at 4 s; `hey_life.auto_sent` and `hey_life.auto_send_skipped` (seconds and a reason, never
  words) tune it live, beside the server's `hey_life.verified`.
- One span heard across a send keeps each turn's start and words (`turnsSaid`): the turns he said after the send are
  asked as a continuation, for a tap too.

## Measured on his labelled wakes (wake model's split, 21 Dec 2026), for tuning; it gated nothing

A local replay of the judge over the labelled wake turns, on a copy of the voice store. It uses the stored transcripts,
the stored voice samples, and profiles rebuilt without each wake's conversation. It counts only, and nothing of his
was kept.

| Labelled | Turns found | Verified (sent by itself) | Not verified (spoken path) |
| --- | --- | --- | --- |
| his | 44 | 29 | 15: 8 a turn under 1.5 s clean, 3 voice under the bar, 1 misheard wake, 3 no stored sample (a limit of the replay) |
| someone else's | 4 | 0 (no false accept) | 4: 1 voice not his, 2 a turn under 1.5 s clean, 1 no wake |

8 labelled wakes were not found in the copy, and 2 labelled "unknown" were left out. Only 4 wakes are someone
else's, and only 1 of them reached the voice check, so the false-accept count rests on the spoken path's own bar
(`ownerTurnOf`) rather than on this sample.
