# Recording privacy: what both phones build

The picked mockup is [index.html](index.html); how it works is [the plan](../../plans/2026-12-28-recording-privacy.md), D1, D11, D13 to D15. The words below are
the same on both phones. Only the owner's phone changes these choices; the Mac app shows what it shows for every pendant setting, "Open Life on your phone".

## 1. Settings › Pendant › Recording privacy

Row under "Speech to text": "Recording privacy", second line `<voices>, <kept>`: "Everyone, audio and words", "My conversations, words only". "Unknown" while either setting is `isUnavailable`.

The page, on the pieces the "Speech to text" page uses (example picture, choice control):

- "Whose voices are kept?" (`voice.keptVoices`): "Everyone" · "My conversations".
- "What is kept?" (`voice.keptAudio`): "Audio and words" · "Words only".
- Example: two conversations, "Lunch with Nadia" (You, Nadia, Someone) and "People talking near you" (Someone). Under "My conversations" the second one goes and says "Deleted". Under "Words only" the sound waves go.
- One line under it: "Everything the pendant hears." or "Any conversation you take part in.", then "Audio stays, so you can listen again." or "Audio is deleted once the words are clear. You can’t listen again."
- A choice that keeps less is picked, then saved by a button, as on "Speech to text": "Use this setting", with above it "Counts for new recordings. Earlier ones stay." Going back to keeping more saves at once.
- `read_settings`' `myConversationsNeeds`: `local_speech` disables "My conversations" and says "Your computer can’t tell voices apart, so Life can’t know which conversations are yours."; `owner_voice` makes a tap on it
  open the page that teaches Life his voice, saying "Life needs to know your voice first." Absent: say nothing.
- Words only, under the note: "Save a copy still includes the last day’s audio this phone holds." Where the phone has no "Save a copy", leave it out.
- A refusal shows its words, as elsewhere.

## 2. Settings › Pendant › New voices

Row under "Recording privacy", only while "My conversations" is chosen: "New voices", second line "None waiting", "1 waiting" or "3 waiting".

- The page lists what `GET /new-voices` gives: when ("Today 15:20"), and "Deleted tomorrow at 15:20" from `deletedAt`. `isUnheard`: "Life couldn’t check these voices yet." with the same line.
- Opening one asks for its clip: "Who is this?", the quoted words (none when `words` is null), a play button, "Keep" and "Delete now". Under them: "Until then, Life doesn’t use what they said."
- "Keep" sends the whole conversation to Life. "Delete now" asks "Delete now?" with "This can’t be undone." first. After either, the line goes. A 404 means it waits no more: the line goes too, without an error.
- Empty: "None waiting. Voices from conversations without you show here for 24 hours."
- The clip and words stay in memory while the page is open: never on disk, in a cache, a log, search or what an agent reads.
- The pendant's health card says "Life couldn’t check some voices for a day." when the oldest `isUnheard` ended over 24 hours ago; it opens this page.

Routes, all through the phone's own voice connection, as `/naming-queue` goes; shapes in `apps/voice-server/openapi.json`: `GET /new-voices`, `GET /new-voices/{id}/clip`, `POST /new-voices/{id}/keep`, `DELETE /new-voices/{id}`.

## 3. Onboarding

One page right after the owner's voice is taught, only when it was and `myConversationsNeeds` is `nothing`, and no choice differs from the defaults: "Whose voices should Life keep?", the same example, "Everyone" and
"My conversations" with the second chosen, a switch "Keep the audio" that is on. "Continue" saves both settings in one change. Skipping, or a computer that can't, saves nothing. A finished onboarding is never opened again for it.

## 4. Playback

- A recording kept as words only has no audio (`GET /transcripts/{jobId}/audio` answers 404): the player says "Audio not kept", with no retry.
- Saving a choice that keeps less empties the phone's playback cache.

## While everything is kept

The owner's own setup, and it must not change: the only new thing on screen is the "Recording privacy" row and its page. No request to `/new-voices`, no onboarding page on an existing install, nothing deleted from the phone.
