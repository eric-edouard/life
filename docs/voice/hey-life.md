# Hey Life: where each part is

One "Hey Life" ask, from the wake to Life's answer. Start here before changing any of it.

| Part | Job | Code |
| --- | --- | --- |
| Wake | hears "Hey Life" on the Pendant's live pages, on the phone | `apps/ios/Life/Pendant/Phone/HeyLifeDetector.swift` |
| Run | where his request ends, the cut there, the voice check, the send by itself | `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift` |
| Voice | which live frames are speech: the voice check's word (Silero), never loudness | Kit `HeyLife/HeyLifeVoice.swift` |
| Speech end | the rule: 1.2 s with no voice ends it; both numbers live here | Kit `Glance/HeyLife/HeyLifeSpeechEnd.swift` |
| Live audio | the audio kept in memory, without his quiet ranges, shared by every spoken ask | Kit `AudioPipeline/SpokenAsk/SpokenAskLiveAudio.swift` |
| Live words | his words as he speaks | Kit `AudioPipeline/HeyLife/HeyLifeLiveWords.swift` |
| Request end, read | whether the wake is a request (and its last line), a spoken cancel, or no request, by his provider's fastest model | `apps/server/src/host/status/hey-life-request-end.ts` |
| Request end, weighed | what his phone asks, and when two answers close the ask | Kit `HeyLife/HeyLifeRequestEnd.swift` |
| Ask state | the one place that says what an ask is doing; every surface draws it | Kit `LifeThreadState/Thread/SpokenAsk/SpokenAsks.swift` |
| Outside Life | leads Life's Live Activity, else a notification | Kit `Glance/SpokenAsk/HeyLifeOutside.swift` (the rules), `apps/ios/Life/LiveActivity/HeyLifeLiveActivity.swift` (carries them out on `LifeActivityHost`) |
| Voice check | which words are his, for the send by itself | `apps/voice-server/src/naming/hey-life/hey-life-verified.ts` |
| Recording | the slower way, when the phone sent nothing | `apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words.ts` |
| Entry | one ask, one entry in the thread | `apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts` |

- The run decides and orders. It draws nothing, knows no thread and makes no request: `LifeApp` hands it those as
  closures (`HeyLifeRun.Needs`). A new rule about when to stop listening or send goes there, with a test.
- The ask state is changed only through `SpokenAsks`. The run reads it again after every wait.
- `HeyLifeVoice` alone decides what is speech, for the end, the listening again after it and the log. A loud room neither
  holds a request open nor opens it again; anyone's voice does, a television's too. The meter still moves with the sound.
  When Silero can't load, loudness decides and the phone logs `hey_life.voice_failed`.
- A bystander alone never triggers Life: with no "Hey Life" confirmed in his voice, the phone sends nothing and the
  recording decides. Under `voice.heyLifeCheck` = `wake` (the default, 25 Dec 2026), once his voice on "Hey Life" is
  confirmed, clearly non-owner speakers after it are cut while unsure, short or unplaced words stay in marked
  `isPartlyUnconfirmed` so outgoing messages wait for his Send. Under `everything` (and for follow-ups), any unsure or
  short turn refuses the whole send.
- Only the final phone check can recover an opening greeting heard with “like”, “light” or “lice” in place of “Life”.
  The greeting must start in the first second, both words must belong to one unambiguous turn, and that turn itself
  must pass the owner check. In either mode the question runs with `isPartlyUnconfirmed` so messages need a tap.
  Passive recordings and continuations gain no new trigger.
- When the final live check hears no "Hey Life" in his words, the wake was a false alarm: both phones close the ask at
  once. While he still talks, two checks in a row must say so; one alone is sometimes wrong. The recording is still read,
  so a real request missed here is asked late, never lost.
  Other unsuccessful checks say “Waiting for the recording…” while the recording can still answer. An upload or a late
  transcription update cannot overwrite the verdict. Speaking again starts a fresh check.
  On both phones words on screen wait for the recording 30 seconds past his last word, then say why and wait for his
  tap on Send, as they do at once when Life ends the wake without running it. The recording still starts the request
  if it arrives later. A wake with no words shows Life's reason as soon as it has one, or expires three minutes after
  its join window closes.
- A follow-up is his speech after a wake whose words already went. It names that wake as `wakeStart` and its own start
  as `speechStart`. Life matches a first send by its wake, and a follow-up only by its own start and span, so one never
  passes for the other. A cancelled wake refuses its follow-ups too.
- After his words went, the thread's working line says "Still listening" exactly while a follow-up is taken
  (`LifeThread.isStillListening`, read from the ask itself, no timer of its own). It goes with that window, and at once on
  ×, Stop, a close, a new "Hey Life", a lost pendant or Hey Life switched off; a dictation, a live conversation on this phone, sound this phone plays out loud or a paused pendant hides it.
  The Live Activity never says it: iOS can suspend the app and draw the end late.
- × while his phone shows no request sent yet cancels the whole wake (every joined wake in the ask, persisted and retried until the computer acknowledges it), so the recording never follows up on it even when a diarized turn starts just before the phone's `wakeStart`. A "Hey Life" he was still saying at the × is a new wake and is asked. Once it shows one, sent by him or from the
  recording, × drops only the rest: what he said from the end of that request to the ×. The request keeps running and
  keeps its answer. The computer keeps a mark for that span alone, so neither a late follow-up nor a recording asks those
  words; a recording's other turns are still asked.
  Turns count by when they start: one that starts within 1 s before the dropped part is held with it, and one that starts
  earlier is asked whole, dropped words and all.
- Two rules end an ask, side by side. Quiet cuts it, and he may speak on: that is a follow-up. Two readings of the request
  end in a row, from two previews, that name the same line with words after it **close** it at that line's end; two
  `"cancelled"` readings in a row end it calmly as a spoken cancel without sending it (and mark every joined wake on the
  computer with `cancelReason: "spoken_cancelled"`). Initial wake-word asks on both the live and batch paths also run the
  same instant-tier check before a main-session turn, surfacing a calm quiet thread note (`kind = "wake_dismissed"`) when
  cancelled in speech or heard with no request. No answer, null, a late one or no network closes or cancels nothing
  (fail-open). A follow-up is never read this way: Life gets it whole and is told it may hold words for someone near him
  (`ASIDE`), so nothing he said is dropped before Life judges it.
- A line's borders are where earlier previews' audio ended, so a line heard twice is the same stretch of time even when its
  words were corrected.
- Nothing said after a close is Life's: no follow-up, no live words, nothing from the recording. That includes a condition
  or a "don't" said right after it, which stays in the recording only. A new "Hey Life" opens its own ask.
- So a message a closed request asks to send waits on its card for his Send, or for a new "Hey Life, send it". So does
  a message asked by a partly unconfirmed request (`isPartlyUnconfirmed`). One with an exact greeting that ended on quiet with all kept words
  confirmed his sends at once, and anything that isn't a message to someone goes at once either way. Code decides, from
  the marks on that ask (`isRequestClosed`, `requestSendHoldOf`): his phone's (`ask_life` `closed`,
  `isPartlyUnconfirmed`), or the recording's.
- A recording keeps one close for all its "Hey Life", so any close in it holds every ask heard only from it: one tap each.
  An ask his phone sent goes by its own mark and its own wake.
- When it can't tell, the message waits: the ask can't be found, Life's voice store can't be read, or `said` quotes words
  that two different asks share and either closed. The same request said again counts by the newest.
- A mark that lands once the send has started changes nothing. His tap on Send in a closed request's bubble leaves the
  message on its card too: that tap sends his words to Life, not the message.
- `closed` travels with the speech end: the phone's ask, the marked job, `hey_life_ask`, the feed, Life's voice store. Test
  that mark, never `windowClosed`: that one is also true when the listening time runs out.
- Sound lost inside a request refuses the send by itself once real losses above single-packet jitter add up to more
  than 200 ms across the request (in both modes). Before the wake, pre-roll is cut only at a gap over 200 ms (or a
  pendant restart), so small gaps no longer clip "Hey". A live page is placed where its first packet plays, as the
  timeline places it, never where the page opened: a recording's first page often opens a second before its audio. Between
  pages whose indexes follow each other, the pendant's uptime says whether sound is missing (`lostMillis`), since a clock
  set moves only their stamps. A missing index is measured by both, and a restart refuses (`pendant_restarted`).
- An accepted wake loads the voice check's models at once, on the paired computer, while he still talks
  (`warmVoiceCheck`; `hey_life.warmed` says how long it took): idle ones would else load inside the 12 s his phone waits.
- The voice check judges the packets up to the cut only (1 s more after quiet). The model never says whose words they are.
- The request starts at the first greeting with Life's own name ("ey Life" counts) whose voice is his (`core/wake-words.ts`,
  `anchoredWakesOf`). "Hey Life" said again is part of it.
- Under `voice.heyLifeCheck` = `wake` (default), the greeting's voice is the longest clean >=1.5 s stretch of its own
  turn (`cleanClipRange`), or a later turn of the same speaker label (never an earlier turn). After it, clearly non-owner
  speakers are cut (one sample a speaker), while unsure, short or unplaced words stay in and set `isPartlyUnconfirmed`.
  Under `everything` (and for follow-ups), the voice check judges every word from the first greeting anyone said, or
  from 1 s into the audio: a word not surely his or surely someone else's refuses the whole request, and so do his own
  words before his greeting.
- An ask listens 120 s at most from its first wake's start, on the phone and on the voice server.
- Each wake ends once: the phone logs `hey_life.ended` with why (`bun run events hey_life.ended`), instants and codes only.
  `hey_life.turn_end` says where and when his speech ended, by what (`quiet`, `pages_stopped`, `over` for a close, `limit`
  for the listening time), and whether he spoke on within 15 s of a quiet: the first end, or the one for good after it.
- Test the run with `swift test --package-path apps/ios/Kit --filter HeyLifeTests`: it needs no simulator.
