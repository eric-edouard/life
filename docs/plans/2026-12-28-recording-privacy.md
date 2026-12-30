# Recording privacy [DONE]

Created: 2026-12-28
Updated: 2026-12-30
Branch: landed
PRs: #6273 (D01, D02a), #6290 (D02b), #6305 (D02c, first half), #6331 (D02d), #6333 (D03), #6340 (D04), #6348 (D05), #6358 (D06, D07), all merged
Design: [picked mockup](../design/2026-12-28-recording-privacy/README.md)

## Goal

The owner chooses what Life keeps of what the pendant hears, in Settings and in onboarding, on iPhone and Android:

| Whose voices are kept? | Meaning |
| --- | --- |
| **Everyone** | As today |
| **My conversations** | A conversation the owner speaks in is kept whole. Any other is deleted |

| What is kept? | Meaning |
| --- | --- |
| **Audio and words** | As today |
| **Words only** | The audio is deleted once the words are clear |

**Dropped by the owner, 28 Dec 2026:** a third choice that kept only people who had said yes, with its spoken yes, message and Undo. Cutting one voice out of
a recording can't be promised: in 151 mixes of real speakers, 11 came out clean. Its tables and columns are gone too.

**Success:** under a stricter choice, a voice that isn't kept never enters the voice archive, Life's memory, a backup or a cloud
service. Its waiting copy is deleted after 24 hours. Under "Everyone" with audio
nothing changes.

Out of scope: a second Mac's photos and screen words (it never carries pendant sound), "Remember the screen", voice notes people send,
recordings made before the choice, a spoken withdrawal, purging old backups.

"**Unchanged mode**" below means recordings made under "Everyone" with "Audio and words", which is also what no stored choice means.
Choosing exactly that when it is already in force stores nothing.

## The shape: a waiting room before the archive

Today every stretch of pendant speech enters the archive through one door, `storeFragment` (`cut/cutter.ts`), called by
the iPhone's upload route and by the thin phone's page processor. Raw pages enter by `storePages`, raw packs by `keepRaw`.

Under any other choice, those doors put the audio in a **holding store** instead: its own small database (`holding.sqlite`)
and folder (`holding/`), both beside `archive.sqlite` and outside `AUDIO_DIR`. There Life transcribes on the computer and compares voices. What is kept then goes through the
normal door as if it had just arrived, so cloud transcription, grouping, matching, naming, memory and backups run exactly as
they do now, on kept audio only. What isn't kept is deleted there and never existed anywhere else.

The first version of this plan let waiting voices into the archive, hid them from every reader and erased them later. Review
found that unsafe: backups, replaced transcripts, turn indexes, write-ahead logs and forgotten readers each leaked or broke.

**Two records make it safe.** A **page ledger** in the archive (`held_pages`: source, page range, received, settled, outcome; no
content) says for good which pages the holding store took, so a repeated upload is answered from it even after the audio is gone. A
**release** is the unit that enters the archive: one conversation's part of a recording in "My conversations", the whole block otherwise. It has no table of its own. The cutter joins fragments only when they have the same audio choice, read from the choice
history for when they were captured, so audio to delete and audio to keep are never one file. With no choice stored it asks neither. **Nothing is frozen** (28 Dec 2026, simpler than first planned): a recording enters
the archive under its own id in the very transaction that marks it released, so it is in one place or the other. One the archive gives back later (a late quiet range, audio it lost)
reopens its ledger row, and its pages come again and are judged as the first time.

## Hard requirement: unchanged mode is unchanged

The owner uses it and wants no change at all. An existing install, or no stored choice, is in it. No update moves it and
nobody is sent back through onboarding. In it the holding store isn't created, and each door makes one check of a cached value.
Each line has a test that fails the landing:

| Must not change | Proof |
| --- | --- |
| Stored data, feed, deletions, backups | A synthetic day (two known people, a stranger, a talk without the owner, a wake, quiet ranges, an import, late and out-of-order uploads, thin-phone pages) runs through the base revision and the branch: same archive rows, `GET /changes` pages, audio files and export, apart from random ids and clock times |
| What leaves the computer | Same day under `local`, `hybrid` and `mai`, with recognition off, and with a failed cloud send: same calls, same content, same order |
| Speed and background work | Same day on a large synthetic archive: same scheduled runs, and upload to words within the noise of repeated base runs |
| Matching, grouping, naming, Hey Life | No line of their code or thresholds changes in this mode; existing suites pass unedited |
| Phone storage, playback, raw backup | iPhone packs, receipts, snapshots and uploads identical over the same page stream, playback offline included; Android `Outbox` the same |
| Notifications, messages, onboarding | None is created; a finished onboarding stays finished |

After landing, read the live install once: no choice stored, no holding store, the last hour processed as usual.

## Decisions

- **D1, one history of choices.** New append-only archive table `recording_choices` (`revision`, `at`, `voices`, `audio`). Life's
  settings are `voice.keptVoices` and `voice.keptAudio`. Each change carries a new revision and its time; the voice server refuses
  one that isn't newer than its last, so a late retry never undoes a newer choice. Until it confirms, the setting shows "not applied yet". The phone
  keeps the newest confirmed revision and sends it with each sync. A computer that knows less, as after restoring an old backup,
  holds new recordings and shows the choice for the owner to confirm. Only a tap on the owner's paired phone changes these. `change_setting`
  also takes agents and spoken words today, so both keys are `typed` and refused unless `isHisPhone` with no `said`: `isOwnersApp` would let the Mac app in. The
  Mac app shows them where it shows every pendant setting now: "Open Life on your phone".
  - **Simpler, 28 Dec 2026 (building):** Life hands the voice server its whole choice (`PUT /recording-choice`), not only a revision, and again at each start before any upload is taken. The newer of the two wins on both sides,
    so nothing has to wait for them to agree. This replaces the next point and the phone's own copy of the revision; a backup in which neither has the choice is under "Stored data".
    - The voice server's is the one the settings show; Life keeps a copy (`voice.recordingChoice`), written after the voice server took it, and starts the voice server with it (`LIFE_RECORDING_CHOICE`).
      While the voice server doesn't answer, a tap is refused and the setting reads "Unknown", so there is no "not applied yet".
    - `GET /recording-choice` also says what the computer lacks for "My conversations" (`myConversationsNeeds`: `nothing`, `local_speech`, `owner_voice`), and `read_settings` passes it on (D11).
  - **Life and the voice archive can disagree**, since a restore picks each one's latest backup on its own. The voice server is started with the revision Life
    holds, when there is one, and takes no upload until both hold the same: the newer one is applied to the other. Recordings made
    in a stretch whose revisions neither has wait until the owner confirms the choice for them. That covers a voice backup that is missing altogether and a new phone that
    remembers nothing. With no choice on either side nothing is passed and nothing is compared.
- **D2, a recording follows the strictest choice in force while it was captured**, each part on its own. A pendant that syncs
  late is judged by when it recorded. A looser choice never rescues what already waits. Unknown capture time counts as the
  strictest choice ever made since the pendant's last known time, never as "Everyone".
  - Known limit: a choice is stamped by the computer's clock. While that clock is wrong, what was recorded near a choice can be judged by the one before or after it. A stricter
    choice counts at once when the clock is set back; one made while it ran ahead and replaced by "Everyone" since no longer covers what still comes late from then. Nothing says how wrong
    the clock was, and holding on to the old choice would delete recordings after the owner chose to keep everything.
- **D3, the holding store decides, by block.** Blocks close by the cutter's own rule. Quiet ranges are checked before anything is
  heard. One that comes late takes back the recording it touches and what was heard of its block, and the pages may come again without the range, as in the archive. `transcribeBlock` and `embedRanges` then run on the computer; only what each turn sounds like is kept, never its words. The
  result per voice is one of: **match** (a direct match to the owner, ahead of every other known voice, by today's rules and thresholds), **no match**, **too little speech**, or **not checked** (service down, no positive result,
  owner's voice not taught, audio unreadable). Nearby guesses never count.
  - *Everyone* with *Words only*: no wait and no voice check; straight to the door.
  - *My conversations*: conversations are the archive's own, which it already groups from the source's timeline, pauses included;
    a held word always lies inside speech that timeline has, so held words would add nothing. One match to the owner sends the whole conversation on, and later blocks of it as they come. A block
    wholly inside it goes byte for byte. One that spans a boundary, such as a 10 second pause of the pendant, is first cut there with `cutOggOpus`,
    so the owner's words before a pause never let in strangers after it. This is decided for each recording, not each block, and one that spans a boundary (0.9% of 39,806 real ones) waits
    until the conversations on both sides are decided, then is cut once: up to 24 hours late, 7 days when part of it can't be heard. Nothing is heard or enters before the source is grouped that far (a phone sends speech before its timeline), and the whole decision is
    taken again in the transaction that lets it in, so nothing that came meanwhile is missed. A turn across a boundary is measured on each side. The holding store remembers when the owner was heard (times only), so what comes later of that conversation follows, and a split parts it rightly.
    A quiet range that comes late takes back what it covers of that memory too. What was recorded wholly under "Everyone" isn't heard here: at a change
    of choice mid-conversation, the owner speaks once more after it. In a recording that was going on at the change, the owner's words before it count: it is their conversation.
  - *Mixed-up labels*: a label counts as one voice only if none of its measured turns disagrees. If one does, each turn stands on its own match.
    A turn too short to measure goes with its label only when the label is one voice.
  - The owner's Keep on a waiting voice sends its conversation on.
  - Progress stays true: the "sent through" mark, pages held, button presses, wakes and completion read unsettled ledger rows as work not
    finished, as they read an open fragment today.
- **D4, deleted 24 hours after a check that worked.** Every block is decided again right before it is deleted, against the
  current profiles. *No match* and *too little speech* go. *Not checked*, which one voice nobody could read is enough for unless the owner is among the others, is not a stranger: it waits, the existing health
  card says why within a day, and it goes at 7 days, so a fault never becomes a secret store. "Delete now" does it at once.
- **D5, what deleting means.** Its files and rows go from the holding store: `secure_delete` on, the log truncated after each
  deletion, a sweep at start for files no row names. The store is never exported or backed up: the export copies `archive.sqlite` and
  `AUDIO_DIR`, and it is in neither. Keeping it out of `AUDIO_DIR` also keeps it from an import, which clears that folder and refuses to
  start over unknown files in it. Events carry ids and counts, never words. The speech service's
  temporary files are covered by the leak check. Life doesn't claim to wipe the disk's own spare blocks.
  Whoever has the raw
  pages sends them again, so a phone may let them go only once the archive has the words (D13), as `holding/` pages already do.
  A computer that dies loses what was waiting.
  - **Every deletion settles the ledger first**, then removes the bytes. A restart finishes what the ledger already calls deleted before any upload is
    accepted, so a crash between the two never reads as "lost" and never asks a phone to send it again.
  - **Moving to another computer** stops every service, so nothing would delete what waits on the old one. "Prepare to move" deletes the whole
    holding store there as its last step, once the backups are saved and the computer is parked (`eraseHeldRecordings`, `host/backups/move.ts`), so a move that fails before it loses none. A deletion that fails undoes
    the parking and stops the move with its reason; a crash in that very moment leaves them on the parked computer. The archive in the backup still waits for those recordings, so wherever Life starts next, the new computer or a resumed
    old one, its start counts them as lost and takes them again from any phone that still has them, to be judged as the first time. What a phone had
    let go is lost, as when a computer dies; so is who was heard in a conversation the move cut in two. With no holding store this step does nothing, and the screen stays as it is.
    (Changed 28 Dec 2026. Before: a last check, a pause on uploads under a lease and a count on the screen. That lost the owner's own words
    not yet heard, and needed far more to go right.)
- **D6 to D9** belonged to the dropped choice (see Goal).
- **D10, "Words only".** The audio of such a recording keeps its usual key behind `holding/` (`holding/fragments/…`, `holding/blocks/…`), so
  whatever reads audio works as before and no export, backup or cloud tier ever has it (`store/held-keys.ts`). The export's two audio checks
  (`archivedAudioDigests`, `readReferencedAudioKeys`) leave out exactly those keys. A recording that touches both choices is words only, and
  its audio never joins one that is kept. A thin phone's raw pages follow the same rule. Imports keep their audio.
  The audio goes once the job is transcribed and its voices are read, or after 7 days whatever stopped that; a job still queued then fails with "its audio
  wasn't kept" (`keeping/words-only.ts`). One clip of up to 10 seconds stays per surely named person, the owner included, the longest found, so a new
  recognition model can learn them again (`voice_clips`). It goes when the owner says somebody else spoke the turn it was cut from. After a restore or a move, a job whose audio is gone and
  that was never sent is withdrawn: a phone that still has the pages sends them again. Playback says the audio wasn't kept (D04).
- **D11, what a computer needs.** "My conversations" needs local speech and the owner's voice taught.
  Without local speech (Windows and smaller Macs on cloud transcription) nothing can tell voices apart before the cloud hears them, so it
  shows unavailable with the reason. "Words only" works everywhere. Without a taught voice, tapping it opens that step. If local
  speech is lost later, recordings wait (D4); they never fall back to the cloud. Moving from a Mac to a computer without it would
  then delete everything after 7 days, the owner's own words included, so the first start there says at once that the choice can't work and offers those
  that can. Life never picks for him.
- **D12, Hey Life.** The ask is read from live frames, not from the archive, so it works as today. "My conversations" changes nothing: the owner
  is speaking. The live preview shows on the owner's phone and is
  never stored. Wake retraining only reads the archive.
- **D13, phones carry, the computer keeps.** The iPhone lets go of raw audio captured under a stricter choice, as the thin Android phone does with all of
  it already (`Uploader+Release.swift`, `SourceStore+Release.swift`).
  - **Whose word:** the computer's, never the phone's own idea of the choice. `GET /backup/{sourceId}` names the stretches of time in which a stricter choice was
    in force (`keptLess`), and nothing at all while everything is kept, so the phone does then exactly what it always did.
  - **Letting go:** a page of such a time goes a day after it came, once its speech was sent (it is below the upload cursor). The day is there so a computer
    that breaks before the words are written can still get them again. Its bytes are overwritten in its pack, playback files made from it are
    deleted, and a sealed pack left empty goes. The receipt stays with its hash, marked `released`, so the ACK run reads as before and a page sent again by
    the pendant is a known one. If the computer asks for it again, it is passed over. A page the clock is anchored by stays until the next anchor: it times those after it.
    Bytes kept as evidence of a damaged page go after 7 days, also when recorded up to 7 days after the choice ended. All of it holds for a pendant replaced since, whose pages go after 7 days even unsent: nothing sends them any more.
    Known limits:
    - Speech that can't be sent (the computer refuses it, or the phone can't render it, three times) is passed over by the upload and never tried again, whatever is chosen. Its pages go after
      the day too: waiting longer would save nothing.
    - "Save a copy" on the phone copies what is there at that moment, the last day's audio included. The owner makes that file himself; the setting says so (D07). A restored copy lets go of it again, once the pendant has sent something new when the copy is older than what the computer has.
    - Switching to a restored library sets the one it replaces aside and never deletes it, on purpose: a bad restore must lose nothing. It keeps the last day's audio it had.
    - When the phone's storage fails in the middle of saving a page and the page is saved again, the first try's bytes stay in the pack.
  - **Raw backup:** a pack waits while such a page is still in it, then goes without it. The daily snapshot carries no evidence bytes from those times.
    No check at the upload is needed: only packs sealed before the round looked go, and what is in one was captured before the answer the round began with.
  - **Playback** already comes from the computer on both phones (`/transcripts/{jobId}/audio`), kept in their cache under the job's id. D07 empties that cache when a choice is made, and says "audio not kept".
  - (Before 28 Dec the plan had the computer name page ranges, packs rewritten hourly, and each upload checked against a choice's revision. The phone knows what it sent
    and when it was captured, so none of that was needed.)
  - **Thin phone pages** go to `holding/`. A stamp says when a page began at the earliest, and a slow clock puts it later, so at the door
    every choice from its stamp on applies: an upload is split, and only pages surely under "Everyone" go to `pages/`. An object is done when every page in it is processed
    and nothing over the pieces it is in may still be taken back. Only then is each page's place final: those of an "Everyone" time, placed by the saved
    pieces as the cut placed them, move to `pages/`, and the object goes. While `pages/` can't be written the whole object waits for it. One that can't be read as it came is tried again for 7 days, then goes, and holds back nothing else. A page whose bytes are gone or don't match its hash counts as lost. A pendant's time is known to about a second, and one missing page moves the next, so a choice also counts for what was captured up to 2 seconds from it.
    A file no read works on for an hour counts as lost
    too. When no pass of a source goes through for an hour, whatever the fault, its held pages go at 7 days. A file
    in `holding/` that no row names is deleted, tried every 10 minutes until none is left, whatever is chosen now.
    Known limit: when a pendant's clock stands still and pages before a switch to a stricter choice are missing or come more than two minutes late, speech
    after the switch can be placed before it, by as much as those pages lasted. Nothing says how long they were, and guessing would change where everyone's
    audio is placed, unchanged mode included. Pages lost before that (a restored archive) are
    passed over, go back to `holding/` if they come again, whatever time is then said of them, and are cut once their whole piece is there; a part waits 7 days for the rest. Silent pages go as soon as they are processed, unreadable or unplaced ones after 7 days. A repeated or
    regrouped upload is checked against the stored page hashes, not the deleted object, so new pages in the same batch still land.
  - The ACK rule is untouched. "Never wipe the archive" gains named exceptions: released packs, processed `holding/` objects, "Words only" audio.
- **D14, the "New voices" page.** One line per waiting conversation in which a voice was heard and none is known as the owner's, with the day it goes. Only the owner's paired phone reads it, through the voice
  server's phone grant: `GET /new-voices`, `GET /new-voices/{id}/clip`, `POST /new-voices/{id}/keep`, `DELETE /new-voices/{id}`. No name guess.
  - The clip is at most 10 seconds of its longest voice, with the words in it. They are read on the computer when the owner opens one, and stored nowhere: the holding store still has no word of anybody. `no-store`; the phone
    keeps neither in its cache, search, agent context or diagnostics.
  - **Keep** counts as the owner having spoken there: the whole conversation enters, what comes later of it too. **Delete now** takes what was heard of that conversation; what comes later of it is heard as any other, so the owner's own words still keep theirs.
  - One nobody could check shows after an hour, marked so, with its 7 days. The phone's health card reads the same list.
- **D15, starting choice.** Onboarding gets one page after the owner's voice is taught, "Whose voices should Life keep?", with "My conversations" and
  "Keep the audio" chosen. Continue stores them. A restore refuses an archive that already holds a choice, so the restore step comes before this page. Skipped, or not possible on this computer (D11), stores nothing.

## Stored data

- Archive: `recording_choices`, `voice_clips` (one clip per named person, "Words only") and `held_pages`. The owner approved them on 28 Dec 2026. `voice_approvals` and `approvalId`, never written, are dropped by a migration.
  The holding store is created on the first recording that needs it and carries the archive's `application_id`, which every import
  already makes new. Beside an archive with another one it is deleted, and unsettled ledger rows with nothing behind them read "lost", so a phone that
  still has the pages sends them again. With the same one, a block no ledger row names is deleted too. iPhone `receipts` gains `released`.
- **Rollback:** an older version would treat every recording as "Everyone". `rollback-shape.ts` hashes the archive's schema and
  migrations and Life's settings schema, which holds the choice since D07, so D07's shape differs from every earlier release (checked against 1.4.0, 1.5.0 and main on
  28 Dec 2026). Both hosts refuse to go back over a changed shape (`Observation.swift` and `UpdateSessionTests.swift`, `recover-update.ps1` and `windows-recovery.test.ts`).
- **Restoring from before the choice:** when neither backup has it, the restored computer keeps everything, as it did on that day, and the setting shows it. The owner chooses again.
  Holding every recording until then would put a wait on each restore for a backup at most a day old.

## Checks that would expose a wrong result

- **Leak:** a stranger says a made-up phrase over a marked tone. Search decoded and decompressed content, voice embeddings by
  likeness and decoded audio in: archive, `AUDIO_DIR`, export, a restic snapshot, Life's stores, both phones' folders, temporary
  folders, logs and recorded outside calls. During the wait only the holding store has it, and the phone until the computer allows release. At the
  deadline plus one phone sync nothing does.
- **Speakers, for real:** played-back talks through the actual separation and matching, not invented labels: the owner saying little, two similar
  voices of which one is the owner's, one voice split in two labels, two people merged in one label.
- **One speech, one release:** a crash between admission and clean-up: nothing enters or is billed twice. An owner talking across a change from "Words only" to "Audio and words" ends as two files, one deleted.
- **Boundaries and races:** the owner, a 10 second pause, then two strangers, all in one block; between the backup answer and the snapshot upload, a choice change, and separately a new
  damage report with no choice change.
- **Changing back:** an upgraded install with packs, retries and an onboarding under way picks a stricter choice, then "Everyone" with audio, then restarts:
  recordings made after that match the unchanged baseline.
- **Crash:** stop at each step of release, deletion, pack release and page release. After restart: no kept speech lost, none twice,
  nothing rejected in the archive.
- **Loss:** recognition down, sampler off, voice not taught, computer asleep for two days, a withdrawn fragment, a reinstall, a repeated page after
  release, a crash right after an ACK.
- **Every input:** owner; named; unnamed; unknown; broadcast; too short; overlap; no words;
  no speech; unreadable; no capture time; a conversation across a changed choice; the owner speaking last; two phones changing
  the choice out of order; a late pack across a change; imports (never held).
- **Moving and restoring:** with voices waiting and "Words only" words unfinished: a nightly backup, a prepare that fails before and at the deletion, one that is resumed, a
  move to a Mac, a move to a computer without local speech, a restore that rolls back. No backup fails or reports missing audio for them, and nothing waiting is
  left on a parked computer. A phone that still has those pages sends them again, and they wait and are judged there. What was already deleted stays
  gone after the move, a resume or a takeover. A stricter choice
  in Life's backup beside an older voice backup, or none, with a new phone: nothing enters before the two agree.
- **Who may change it:** an agent, spoken words, a connected chat app and the Mac app calling directly are each refused; the phone's tap isn't.

## Known and accepted

- Under "My conversations" words come some seconds later, since each block is heard on the computer once more. "My
  conversations" waits for the owner's first clear words.
- Times, places and lengths of a deleted recording stay, with no words.

## Milestones

Each touches both phones together where it touches phones. Until D07 nothing can store a choice, so nothing on main promises privacy it
doesn't have; D07 adds the settings, onboarding and the choice route in one landing.

- [x] Unchanged-mode baseline: the synthetic day and its result on main as it is then, computer calls gone (`apps/voice-server/src/unchanged-mode.test.ts`; the server only: speed on a large archive comes with D02a, the phones with D04) · D01
- [x] The empty tables, their migration, export and restore, and the unchanged mode's speed on a large archive (`scripts/bench-unchanged-mode.ts`: 60,000 jobs, old and new turn about, 25 ms from a closed block to its words on both) · D02a
- [x] Holding store and page ledger: blocks, decision, deletion and crash recovery, for iPhone fragments and thin-phone pages (D2 to D5, D11, D12), driven by choices only tests can make · D02b
  - [x] Store and ledger: the fragment door, repeated uploads, deletion, recovery at start (`store/holding.ts`, `store/held-pages.ts`)
  - [x] A thin phone's raw pages in `holding/`, let go once processed (`store/held-raw-pages.ts`)
  - [x] Blocks, voice check and decision, deletion at 24 hours and 7 days, late quiet ranges (`keeping/held-voices.ts`)
  - [x] Button presses and conversations read what waits as unfinished; Hey Life's stricter check (D12); without local speech recordings wait, never the cloud (D11, its page comes with D07)
- [x] Releases (D3) · D02c
  - [x] "My conversations": whole conversations enter, one recording across two is cut (`keeping/held-voices.ts`, `store/holding.ts` `releaseHeld`)
- [x] Moving to another computer (D5) · D02d
- [x] "Words only" audio, its part of moving and export (D10) · D03
- [x] The iPhone lets go of raw audio, and the raw backup leaves it out (D13) · D04
- [x] The dropped choice removed: tables, code, plan and design · D05
- [x] The New voices page on both phones, and why something waits unheard on the health card (D4, D14) · D06
- [x] Settings, choice route and onboarding together, and both phones' playback cache and "audio not kept" (D1, D13, D15) · D07
  - Checked on an isolated install with made-up recordings, the iPhone app in a simulator and Android's pictures in an emulator. Not tried: a real pendant with a choice made, Android against a real computer, a Windows computer
- [x] Live install read once as unchanged; `SECURITY.md`, `docs/voice/`, glossary, prompts and amended rules checked whole (each written in the PR that needs it) · D08
  - Read on 30 Dec 2026, on 1.7.9: the three tables empty, no holding store, no stored choice. Every recording since that update completed with its audio, and no older recording's audio file is missing. The same read on 1.6.0 on 29 Dec found the same
