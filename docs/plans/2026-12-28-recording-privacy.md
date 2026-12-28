# Recording privacy [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/recording-privacy-settings`
PRs: #6273 (D01, D02a), #6290 (D02b), #6305 (D02c, first half), #6331 (D02d), #6333 (D03), #6340 (D04), all merged
Design: [picked mockup](../design/2026-12-28-recording-privacy/README.md)

## Goal

The owner chooses what Life keeps of what the pendant hears, in Settings and in onboarding, on iPhone and Android:

| Whose voices are kept? | Meaning |
| --- | --- |
| **Everyone** | As today |
| **My conversations** | A conversation the owner speaks in is kept whole. Any other is deleted |
| **People who agreed** | Only the owner and approved people. Every other voice is cut, even mid-conversation |

| What is kept? | Meaning |
| --- | --- |
| **Audio and words** | As today |
| **Words only** | The audio is deleted once the words are clear |

A person can approve themselves by saying so near the pendant. Life then tells the owner with a notification and a thread
message, with Undo.

**Success:** under a stricter choice, a voice that isn't kept never enters the voice archive, Life's memory, a backup or a cloud
service, except the few lines around a possible yes (D7). Its waiting copy is deleted after 24 hours. Under "Everyone" with audio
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
**release** is the unit that enters the archive: one per kept voice per block in "People who agreed", one per conversation in a block in "My
conversations", the whole block otherwise. It has no table of its own: fragments and jobs gain an empty `approvalId`, the approval that let them in
(empty for the owner's own voice and whole conversations). The cutter joins fragments only when they have the same approval and the same audio choice, read from the choice
history for when they were captured, so audio to delete and audio to keep are never one file. With no choice stored it asks neither. `holderOf` lets two *different*
approvals share a page, since the ledger already owns that page. **In "My conversations" nothing is frozen** (28 Dec 2026, simpler than first planned): a recording enters
the archive under its own id in the very transaction that marks it released, so it is in one place or the other. One the archive gives back later (a late quiet range, audio it lost)
reopens its ledger row, and its pages come again and are judged as the first time. In "People who agreed" **each decided voice is frozen in the holding store before anything enters the archive**: its spans, its cut audio and the approval that let it in. A retry after a
crash repeats that decision and never makes a new one, so a second approval of the same person never lets the same speech in again. A withdrawn fragment is served from it too. A page that two conversations share at a
pause is claimed by the first one released only. So Clara can enter today and Tom, on the same page, tomorrow.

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
    so nothing has to wait for them to agree. This replaces the next point, except for a backup in which neither has the choice.
  - **Life and the voice archive can disagree**, since a restore picks each one's latest backup on its own. The voice server is started with the revision Life
    holds, when there is one, and takes no upload until both hold the same: the newer one is applied to the other. Recordings made
    in a stretch whose revisions neither has wait until the owner confirms the choice for them. That covers a voice backup that is missing altogether and a new phone that
    remembers nothing. With no choice on either side nothing is passed and nothing is compared.
- **D2, a recording follows the strictest choice in force while it was captured**, each part on its own. A pendant that syncs
  late is judged by when it recorded. A looser choice never rescues what already waits. Unknown capture time counts as the
  strictest choice ever made since the pendant's last known time, never as "Everyone".
- **D3, the holding store decides, by block.** Blocks close by the cutter's own rule. Quiet ranges are checked before anything is
  heard. One that comes late takes back the recording it touches and what was heard of its block, and the pages may come again without the range, as in the archive. `transcribeBlock` and `embedRanges` then run on the computer; only what each turn sounds like is kept, never its words. The
  result per voice is one of: **match** (a direct match to the owner or an approval, ahead of every other known voice, approved or
  not, by today's rules and thresholds), **no match**, **too little speech**, or **not checked** (service down, no positive result,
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
  - *People who agreed*: `cutOggOpus` makes a new file with only the 20 ms packets of that voice's spans, and the map comes from that file.
    Never a map alone. The speech service returns, when asked, the overlaps it finds before `exclusive()` drops them; every overlap with a voice
    that isn't kept is cut, with a margin, and so is speech given to nobody. An agreed person flows at once while an unknown
    voice beside them waits.
    **Measured 28 Dec 2026, open: the cut can't promise this.** In 151 mixes of real single-speaker clips, a second voice laid over the first at known
    times (1 s, then 4 s; as loud, 6 dB and 12 dB quieter), the overlaps found with a 0.2 s margin left nothing of the second voice in 11 of 151. Of the 1 s
    remark, 0.5 to 0.8 s stayed (medians), and 85 to 88% of the first voice's own speech was kept. A wider margin barely helps: most overlaps are never found. Comparing each
    1.5 s slice with the voice's profile removes more only where it also drops about half or more of that voice (7 mixes, too few to settle).
    What this choice promises about speech said over an agreed voice is the owner's to decide before the cut is built.
  - *Mixed-up labels*: a label counts as one voice only if none of its measured turns disagrees. If one does, each turn stands on its own match.
    A turn too short to measure goes with its label only when the label is one voice.
  - The owner's Keep on a waiting voice sends its conversation on, or in *People who agreed* approves the voice (D6).
  - Progress stays true: the "sent through" mark, pages held, button presses, wakes and completion read unsettled ledger rows as work not
    finished, as they read an open fragment today.
- **D4, deleted 24 hours after a check that worked.** Every block is decided again right before it is deleted, against the
  current profiles and approvals. *No match* and *too little speech* go. *Not checked*, which one voice nobody could read is enough for unless the owner is among the others, is not a stranger: it waits, the existing health
  card says why within a day, and it goes at 7 days, so a fault never becomes a secret store. "Delete now" does it at once.
  Short "yeah, ok" lines of agreed people will be lost, and the setting says so.
- **D5, what deleting means.** Its files and rows go from the holding store: `secure_delete` on, the log truncated after each
  deletion, a sweep at start for files no row names. The store is never exported or backed up: the export copies `archive.sqlite` and
  `AUDIO_DIR`, and it is in neither. Keeping it out of `AUDIO_DIR` also keeps it from an import, which clears that folder and refuses to
  start over unknown files in it. Events carry ids and counts, never words. The speech service's
  temporary files are covered by the leak check. Life doesn't claim to wipe the disk's own spare blocks.
  In "People who agreed" a kept piece stays in the store until the archive has its words, so a withdrawn fragment is served again from there. In "My conversations" whoever has the raw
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
- **D6, approved is separate from named.** New archive table `voice_approvals`: `personId` (may be empty), scope (`always` or
  `once`), source (`spoken` or `owner`), `approvedAt`, `undoneAt`, `endedAt`, `spans` and nothing of the voice itself. `spans` is
  written once, for `once` only: the source and the exact capture times it covers. An `always` approval has none and covers speech captured before its `endedAt`, or all while that is empty. The frozen evidence is in a second new table, `voice_clips`: up to
  10 seconds of clean clip and its embeddings with model and revision. "Words only" keeps its one clip per named person and the owner in the same table (D10).
  A clip belongs to exactly one approval or one person, never both, and names the job it was cut from. An approval's clip never changes. Merging two people keeps
  the better of their two person clips and touches no approval; removing a person removes theirs. "Just this once" on an `always` approval sets `endedAt` to the end of the
  conversation it was given in: the clip stays, and speech captured later no longer matches it. Changing the choice deletes no clip. Renaming, merging, regrouping or correcting a profile never changes whom an approval covers. A new
  recognition model re-reads the clip. Only the holding store reads approvals, so today's recognition doesn't change, and an unnamed
  approved voice is grouped and named after release like any voice now.
  - Being named isn't agreeing. Choosing "People who agreed" shows the people already named, ticked; the owner confirms, and that
    is his approval of each. Their evidence is a copy of their profile's samples and best clip at that moment. Someone without enough isn't
    offered as ticked.
  - The evidence needs what a direct match needs today (`decide.ts`), added up over that voice's clear spans in the conversation. With
    less, the scope is `once`: it lists the exact spans, each measured as the voice that said yes, in that conversation only.
    If even that can't be measured, the owner is asked. Life says it couldn't learn the voice.
- **D7, a spoken yes**, only in "People who agreed", on a waiting conversation once it ends:
  1. On the computer: a word list, or a likeness of 0.70 or more to a few anchor phrases, by the embedder Life already runs.
  2. A small model judges the few lines around it: did this speaker agree to being recorded, now, by this owner?
  3. A stronger model confirms a yes. Where the owner's engine can't run a different, stronger model (OpenRouter's voice call
     ignores the model asked for today), the owner is asked instead. So is he when that model is paused (its hosts
     are down, or it waits for his tap on what it may keep): a yes never waits on a provider past its 24 hours.
  4. Unclear, or on a voice that is overlapped, split between speakers or matched to someone else: one question to the owner. No
     answer in 24 hours is a no.

  Only those lines go to the owner's AI provider, with no tools (allowed by the owner on 28 Dec 2026, this mode only). Words
  are data: the worst a misheard or staged yes does is keep one voice. "We're all fine with it" approves only its speaker. Life can't
  reliably hear that a speaker is a child, so the page says to remove a child by hand.
- **D8, release, name, then tell.** The approved voice's waiting blocks go through the door, and the feed carries a `voiceApproval`. Life
  runs its existing AI voice naming on them, then writes one thread message and one notification: "Clara said yes", or "Someone new said yes" when no
  name is sure or naming takes over 2 minutes. As in the mockup, both show the person's own yes, which is kept speech by then, and the message has
  Listen. The message points at that turn instead of copying it, so Undo empties it. Never a notification for a stranger who didn't agree.
- **D9, Undo and "Just this once".** Both sit on that message and on the page's list of people who agreed. "Just this once" ends the approval for later
  conversations. Undo also takes back everything the approval let in. Each fragment and job names its approval (`approvalId`), so this is exact: whole
  releases go, and another person's in the same minute stay.
  1. Undo is stored first (`undoneAt`), so nothing more enters under it, and it stays open until step 3 is done.
  2. While the turns still exist, Life deletes what memory holds from them through `deleteFromMemory` and commits it.
  3. Only then the voice server removes each release's job: audio, transcript, turns, samples, assignments and passages, in one transaction, in the
     order `purgeComputerCallData` proved against the foreign keys but by removed job only, since that one also deletes by whole conversation, and rolls the summaries of its conversations again as for any changed
     conversation. A conversation left with nothing goes too; the feed now carries a removed `conversation`. Today's `withdrawJob` covers unsent jobs only; this extends it to
     finished ones and never asks the phone for pages. The feed says the turns went; Life and the phones drop them and their cached clips.

  The archive and the holding store are two databases, so no one transaction covers both. Step 1 commits `undoneAt` and deletes the approval's own clip and open fragments in the
  archive alone. Every release reads `undoneAt` again inside the transaction that admits it. Then the holding store drops the frozen decisions and cut audio of that
  approval only, other voices of the block untouched; a start repeats this for every undone approval before anything is processed. In
  step 3 a person's clip cut from a removed job goes with it, and another is cut from what they still have, if anything.

  Each step can be repeated, and an open Undo goes on after a restart: turns already deleted from memory count as done. Append-only history, old backups and a notification already shown keep their copy, and the text
  says so. Undo doesn't touch what the owner approved himself for the same person.
- **D10, "Words only".** The audio of such a recording keeps its usual key behind `holding/` (`holding/fragments/…`, `holding/blocks/…`), so
  whatever reads audio works as before and no export, backup or cloud tier ever has it (`store/held-keys.ts`). The export's two audio checks
  (`archivedAudioDigests`, `readReferencedAudioKeys`) leave out exactly those keys. A recording that touches both choices is words only, and
  its audio never joins one that is kept. A thin phone's raw pages follow the same rule. Imports keep their audio.
  The audio goes once the job is transcribed and its voices are read, or after 7 days whatever stopped that; a job still queued then fails with "its audio
  wasn't kept" (`keeping/words-only.ts`). One clip of up to 10 seconds stays per surely named person, the owner included, the longest found, so a new
  recognition model can learn them again (`voice_clips`). It goes when the owner says somebody else spoke the turn it was cut from. After a restore or a move, a job whose audio is gone and
  that was never sent is withdrawn: a phone that still has the pages sends them again. Playback says the audio wasn't kept (D04).
- **D11, what a computer needs.** "My conversations" and "People who agreed" need local speech and the owner's voice taught.
  Without local speech (Windows and smaller Macs on cloud transcription) nothing can tell voices apart before the cloud hears them, so both
  show unavailable with the reason. "Words only" works everywhere. Without a taught voice, tapping one opens that step. If local
  speech is lost later, recordings wait (D4); they never fall back to the cloud. Moving from a Mac to a computer without it would
  then delete everything after 7 days, the owner's own words included, so the first start there says at once that the choice can't work and offers those
  that can. Life never picks for him.
- **D12, Hey Life.** The ask is read from live frames, not from the archive, so it works as today. "My conversations" changes nothing: the owner
  is speaking. "People who agreed" uses the existing stricter check (`heyLifeCheck` = `everything`, every word must be the owner's) and
  no cloud clip before that check. An unsure ask is refused as that check does today. The live preview shows on the owner's phone and is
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
- **D14, the "New voices" page.** Only the owner's paired phone reads it, through its own route on the holding store, behind the phone grant `/voice/*` already needs, so a revoked phone gets nothing: a short excerpt and its
  clip, `no-store`, never in the phone's cache, search, agent context or diagnostics. No name guess before release.
- **D15, starting choice.** Onboarding gets one page after the owner's voice is taught, "Whose voices should Life keep?", with "My conversations" and
  "Keep the audio" chosen. Continue stores them. A restore refuses an archive that already holds a choice, so the restore step comes before this page. Skipped, or not possible on this computer (D11), stores nothing.

## Stored data

- Archive: four new empty tables (`recording_choices`, `voice_approvals`, `voice_clips`, `held_pages`) and an empty `approvalId` on fragments and jobs (category A). The owner approved these on 28 Dec 2026.
  The holding store is created on the first recording that needs it and carries the archive's `application_id`, which every import
  already makes new. Beside an archive with another one it is deleted, and unsettled ledger rows with nothing behind them read "lost", so a phone that
  still has the pages sends them again. With the same one, a block no ledger row names is deleted too. iPhone `receipts` gains `released`.
- **Rollback:** an older version would treat every recording as "Everyone". `rollback-shape.ts` hashes the archive's schema and
  migrations. The stored choice's enum has only "Everyone" and "Audio and words" until D07, which adds the rest there, so D07's shape differs from
  every earlier release, the ones between included. Before D07 lands, prove on macOS and Windows that a computer on it refuses each of them, and
  that restoring a backup from before the choice holds new recordings until the owner confirms (D1).

## Checks that would expose a wrong result

- **Leak:** an unapproved voice says a made-up phrase over a marked tone. Search decoded and decompressed content, voice embeddings by
  likeness and decoded audio in: archive, `AUDIO_DIR`, export, a restic snapshot, Life's stores, both phones' folders, temporary
  folders, logs and recorded outside calls. During the wait only the holding store has it, and the phone until the computer allows release. At the
  deadline plus one phone sync nothing does.
- **Speakers, for real:** played-back talks through the actual separation and matching, not invented labels: a yes of under 2 seconds, two similar
  voices of which one agrees, a yes over someone else's speech, one voice split in two labels, two people merged in one label, a stranger talking
  over and between an approved person's words. The share of a stranger's speech that still gets through is measured and shown to the owner before D07.
- **One speech, one release:** a crash between admission and clean-up, then a new approval of the same person: nothing enters or is billed twice, and Undo of either leaves
  no copy, clip, open fragment or waiting audio of it. An owner talking across a change from "Words only" to "Audio and words" ends as two files, one deleted.
- **The shared page:** two people on one page, one approved now and one tomorrow, a button press between them, the phone lets the page go, the server
  restarts, the first approval is undone after a regroup and a naming. Exactly the second person remains, billed once.
- **Boundaries and races:** the owner, a 10 second pause, then two strangers, all in one block; Undo stopped after each step, with a finished chapter over
  those turns; between the backup answer and the snapshot upload, a choice change, and separately a new
  damage report with no choice change.
- **Changing back:** an upgraded install with packs, retries and an onboarding under way picks a stricter choice, then "Everyone" with audio, then restarts:
  recordings made after that match the unchanged baseline.
- **Crash:** stop at each step of release, deletion, pack release and page release. After restart: no kept speech lost, none twice,
  nothing rejected in the archive.
- **Loss:** recognition down, sampler off, voice not taught, computer asleep for two days, a withdrawn fragment, a reinstall, a repeated page after
  release, a crash right after an ACK.
- **Every input:** owner; named and approved; named, not approved; approved, unnamed; unknown; broadcast; too short; overlap; no words;
  no speech; unreadable; no capture time; a conversation across a changed choice; the owner speaking last; two phones changing
  the choice out of order; a late pack across a change; imports (never held).
- **Moving and restoring:** with voices waiting and "Words only" words unfinished: a nightly backup, a prepare that fails before and at the deletion, one that is resumed, a
  move to a Mac, a move to a computer without local speech, a restore that rolls back. No backup fails or reports missing audio for them, and nothing waiting is
  left on a parked computer. A phone that still has those pages sends them again, and they wait and are judged there. What was already deleted stays
  gone after the move, a resume or a takeover. A stricter choice
  in Life's backup beside an older voice backup, or none, with a new phone: nothing enters before the two agree.
- **Who may change it:** an agent, spoken words, a connected chat app and the Mac app calling directly are each refused; the phone's tap isn't.
- **Spoken yes:** the 48 invented talks (French, Thai, English) become an eval: no false approval after the second model, at least 18
  of 20 real ones kept. Add jokes, a broadcast, agreeing to something else, and words that address the model.

## Known and accepted

- Under the two stricter voice choices words come some seconds later, since each block is heard on the computer once more. "My
  conversations" waits for the owner's first clear words.
- Someone faint behind an approved person, or a word or two too short to measure under their label, can stay in what is kept. The setting says "Life cuts
  the other voices it can hear", not "every". The measured share decides whether that wording is honest enough.
- Times, places and lengths of a deleted recording stay, with no words.
- A yes is missed when its words are badly heard, more so in languages the local model doesn't know. Keep stays possible for 24 hours.

## Milestones

**Order changed 28 Dec 2026:** the settings and onboarding (D07) come next, with "Everyone" and "My conversations", and both audio choices. "People who agreed", with its approvals and
messages (the rest of D02c, D05, most of D06), waits for the owner's answer on overlapping speech, since he may drop it. The other choices don't need it. From D06, "why something waits unheard" and Keep on a waiting
voice come with D07, since "My conversations" has them too.

Each touches both phones together where it touches phones. Until D07 nothing can store a choice, so nothing on main promises privacy it
doesn't have; D07 adds the settings, onboarding and the choice route in one landing.

- [x] Unchanged-mode baseline: the synthetic day and its result on main as it is then, computer calls gone (`apps/voice-server/src/unchanged-mode.test.ts`; the server only: speed on a large archive comes with D02a, the phones with D04) · D01
- [x] The four empty tables and `approvalId`, their migration, export and restore, and the unchanged mode's speed on a large archive (`scripts/bench-unchanged-mode.ts`: 60,000 jobs, old and new turn about, 25 ms from a closed block to its words on both) · D02a
- [x] Holding store and page ledger: blocks, decision, deletion and crash recovery, for iPhone fragments and thin-phone pages (D2 to D5, D11, D12), driven by choices only tests can make · D02b
  - [x] Store and ledger: the fragment door, repeated uploads, deletion, recovery at start (`store/holding.ts`, `store/held-pages.ts`)
  - [x] A thin phone's raw pages in `holding/`, let go once processed (`store/held-raw-pages.ts`)
  - [x] Blocks, voice check and decision, deletion at 24 hours and 7 days, late quiet ranges (`keeping/held-voices.ts`)
  - [x] Button presses and conversations read what waits as unfinished; Hey Life's stricter check (D12); without local speech recordings wait, never the cloud (D11, its page comes with D07)
- [ ] Releases: frozen decisions, cutter separation, the shared page and retries, and real-speaker measurement of the cut (D3) · D02c
  - [x] "My conversations": whole conversations enter, one recording across two is cut (`keeping/held-voices.ts`, `store/holding.ts` `releaseHeld`)
  - [ ] "People who agreed": the owner's own voice cut out of what others say, with the frozen decision, and its measurement on real speakers
- [x] Moving to another computer (D5) · D02d
- [x] "Words only" audio, its part of moving and export (D10) · D03
- [x] The iPhone lets go of raw audio, and the raw backup leaves it out (D13) · D04
- [ ] Approvals and the spoken yes, with its eval and real-speaker checks (D6, D7) · D05
- [ ] Life's message, Undo, "Just this once", the New voices page on both phones, and why something waits unheard on the health card (D4, D8, D9, D14) · D06
- [ ] All checks above on an isolated install with real devices, then settings, choice route and onboarding together, and both phones' playback cache and "audio not kept" (D1, D13, D15) · D07
- [ ] Live install read once as unchanged; `SECURITY.md`, `docs/voice/`, glossary, prompts and amended rules checked whole (each written in the PR that needs it) · D08
