# Smooth Live voice [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/smooth-live-voice-flow
PRs: #6745

## Goal

A live conversation reads as smoothly as it sounds, never turns the owner's contacts into his words, looks up what it
doesn't know at once, uses the phone's microphone when he is on the phone, and its voice is one tap from being changed.

## What is wrong now

- **Names.** `readLiveVoiceContext` hands up to 100 names to the plugin, which gives them to the transcriber as
  `transcription.prompt` (ChatGPT) or `customVocabulary` (Gemini). On near silence `gpt-4o-mini-transcribe` returns its
  prompt as the transcript: 12 of 12 near-silent synthetic clips with a made-up list, 0 of 12 without. Two such lists
  reached Life as real asks, five were kept as exchanges.
- **Words.** `LiveVoiceBar` swaps between a plain text and a new `ScrollView` (`ViewThatFits`) once words pass the
  height, so it restarts at the top, clips hard there, and replaces the whole text at each update. Android clips the same way.
- **Glass.** Chat text stays legible through the composer while words are drawn over it, and through the unread pill.
- **Hand over.** Live always uses the phone's microphone, but the iPhone keeps taking "Hey Life" and follow-ups from the
  pendant in parallel (Android already holds them), and a talk-live wake the computer took itself starts nothing in an
  open app.

## Decisions

1. **No contact names given, anywhere** (the owner, 30 Dec: "let's not inject the names that's just bad"). `names`
   leaves the plugin contract, both plugins, the host, the docs and `SECURITY.md`. No replacement hint: no biasing prompt at
   all. An installed older plugin gets no `names` and reads that as an empty list.
2. **Unclear names are looked up.** The voice gets a second tool, `look_up_name {name}` -> `host.lookUpName`, answered in
   code from the directory already in memory: at most five names that sound or spell near the one said, exact first.
   No contact list leaves; only matches to a name spoken then. Hidden people are never returned, and an unreadable
   hidden list returns nothing. Allowed only inside an open conversation. `live-voice.v3` says when a name is
   unclear or new, look it up rather than guess or ask for it again; the model judges when, and `ask_life` stays the way
   for every fact. The matching is a new function beside `nearNames`, which is left alone: memory's reading uses it.
   Target: under 50 ms warm on the owner's directory (1,234 people), read once at the start so it is warm.
3. **Words land once.** One view per platform (`LiveWords`): the words already there never redraw; new ones are
   appended and fade in with the ink Life's answers use; only what shows at rest fades, whatever the size of the chunk; the end
   stays in view; past the height the top fades away instead of clipping. A correction by the transcriber keeps the common
   start. When the speaker changes the old words fade out and the new ones come in. Reduce Motion: no travel, no ink.
4. **Glass.** The composer while Live is open, and the unread pill, take a denser tint of the same glass
   (one new token), so what is under them is a colour, not words. The ordinary composer keeps the owner's 0.18.
5. **One microphone for asks.** On the iPhone what the pendant hears while the phone's microphone is actually open for Live
   goes to no "Hey Life" ask or press, by time range (`LiveVoiceHearing`), so words that ended before it opened stay the
   pendant's; Android holds them while it hears, as for a dictation; the pendant still records for memory. It is released as soon as Live ends or fails to open the
   microphone, which is the pendant's fallback. A landed entry that carries `startsLiveVoice`, came from a wake and is under
   60 s old starts Live on a phone whose app is in front, once per entry however it arrived (its own answer, a read, a notification tap); not on the Mac app, which would compete.
   No pocket detection: iOS lets no app open the microphone from the background, so a phone out of the pocket with Life closed
   can only show the notification it shows today.
6. **Gear** left of the microphone, in every Live plugin: opens that plugin's own settings page (`.settingsPage(.plugin(id))`) over the running
   conversation. Playing a voice sample there ends it, and the page says so. A changed voice counts from the next conversation (a provider fixes it at the start); the page says so.

## Plan review (30 Dec 2026)

Verdict "reshape", three blockers, all folded in: the lookup returned hidden people when the hidden list was unreadable; the
pendant was held by "now", dropping words said before Live opened; three triggers could start Live twice.

## Compatibility

Pilot: all clients ship together. `host.lookUpName` is additive. No stored data changes. The rows the bug already wrote
stay (his to delete). The owner's installed plugin is a copy: it is reinstalled from the repo after landing, which may need
his approval; until then names are already gone, because the host stops sending them.

## Checks that would expose a wrong result

- Plugin tests: no `prompt`/`customVocabulary` in the session, even when an old host sends `names`.
- Host: `liveVoice.start` has no names; `lookUpName` refuses outside a conversation, returns exact and misheard names, never a
  hidden person, nothing on an unreadable hidden list, and at most five.
- Real transcriber, synthetic near silence: 0 echoes. Real voice session, synthetic speech with an unknown made-up name: it calls the tool.
- iPhone and Android unit tests: append, correction, big chunk, speaker change; pendant held while Live is open and released on end and on
  failure; landed entry starts once, not when stale, typed, in the background or on the Mac.
- Simulator recording of a 1,200-character owner chunk and a 2,000-character answer: no jump to the top, no clip.

## Milestones

- [x] No names · L01
- [x] Fast lookup · L02
- [x] Hand over · L03
- [x] Live words, glass and gear on iPhone and Mac · L04
- [x] The same on Android · L05
- [ ] Proof, review, landing · L06
