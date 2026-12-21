# Hey Life live state: one state machine, two surfaces (Live Activity + in-app bubble)

Created: 2026-12-21
Status: plan reviewed (Fable, PASS WITH CHANGES, folded in below); state names approved (owner, 21 Dec); full send
Audit: data repo `docs/audits/2026-12-20-entry_a592df7ff98e.md` (F3: bubble cleared by an unrelated entry, 30 s TTL)

## Goal

From "Hey Life" to the answer, he always sees where his ask is, wherever he is: in Life (the bubble) and outside it
(a Live Activity on the Lock Screen, Dynamic Island where the phone has one). Words appear as he speaks when the host can
stream them. Tapping "Life answered you" opens the answer.

## Facts found (main @ 48a05a5764)

- Wake: the phone detects "Hey Life" on live pendant audio (<1 s, Omi live, #4053/#4082) and posts a wake mark.
- The ask itself still comes from the host's batch path: pages upload, the voice server cuts, transcribes, attributes
  the speaker; Life's watcher hears the wake. Measured 20 Dec evening: **11 to 19 s** from end of speech to the turn
  reaching Life, +~2 s to the thread entry (67 s once, for a 53 s monologue). Better than the 85 s of the audit.
- Priority exists: a wake-marked job's clip claims an `interactive` slot (`transcribe/jobs.ts`), and composer
  dictation holds off background `/transcribe` work (`withDictationPriority`, `speech-service.ts`).
- Streaming exists for the composer only: `/dictate` with `X-Preview: 1` on Mac Parakeet Ultra (#4143).
- A Hey Life transcriber choice already exists: `heyLifeTranscriber: local | mai` (`core/settings.ts`). The composer has its
  own `phone.dictation: apple | host | remote`.
- In-app bubble: `LifeThread.pendingSpokenWake`, 30 s TTL, cleared by any qualifying new entry (audit F3 still open),
  plus `SpokenListeningToast` away from the thread.
- No ActivityKit yet; the widget extension target exists (`apps/ios/project.yml`).

## Decisions (mine, tell me if wrong)

1. **No new preference.** The authoritative ask text stays the host's (`heyLifeTranscriber`), because only the host
   attributes the speaker, and owner attribution is what gates a wake (#4104). The live words are a preview only,
   always from the host's Parakeet stream (local, free, already prioritized). Apple on-device would need the pendant's
   Opus decoded on the phone and gives no attribution; MAI doesn't stream cheaply. Host unreachable: no words, the
   state still shows. Apple fallback only if he misses words off-network.
2. **Streaming reuses `/dictate` + `X-Preview`.** After a wake the phone posts the Opus frames since the wake to the
   host each ~1 s (same as the composer). The final ask still arrives the normal way; preview words are replaced by it.
3. **One state machine in Kit, both surfaces render it.** A pure reducer `HeyLifeAsk` (LifeThreadState) owns the
   states; one exhaustive `HeyLifePresentation` maps state → title, subline, glyph, motion. The bubble and the Live
   Activity both draw only from it, so a new or changed state fails to compile until both surfaces handle it.
   Snapshot tests per state, replay tests per event order.
4. **Server rules travel as values, not copies.** The continuation window (15 s) and settle signals come to the phone
   in the wake receipt / ask entry, so "You can keep talking" is true exactly when Life would join more speech.

## States (names approved by the owner, 21 Dec 2026)

| State | Enters on | Shows | "You can keep talking." |
|---|---|---|---|
| Listening | wake mark, until the continuation window closes | live words (or "Listening to your request…"), live level; level goes quiet while the window drains | yes |
| Transcribing… | window closed, ask not yet in Life (host writes the words down and checks the voice is his; no model judgment) | words so far, writing motion | no |
| Life is answering | ask entry exists, no answer | progress steps from the entry | yes while a follow-up would join |
| Life answered you | answer on the entry | first line of the answer; tap opens it | no |
| Ended | no answer will come of this wake | the reason in plain words + its one fix action (table below); tap opens it | no |

Rules: a state ends only on its own wake's events (fixes F3); no timer may claim "Listening"; every wake ends in
"Life answered you" or an Ended reason, never a silent disappearance. A slow step is an annotation on the current
state ("Taking longer than usual: your Mac is busy"), not an end.

## Ended reasons (shown in the bubble AND on the Lock Screen; owner, 21 Dec: "show anyways, human readable, extensive")

Source: a read of every detectable failure on the path (phone → voice server → watcher → intake → agent run). Codes are
a closed enum `HeyLifeEnd` in LifeWire; each maps to one line and at most one action in `HeyLifePresentation`. Lines
follow the copy rules: say what happened and what to do, no apology, no dashes.

Known to the phone today:

| Code | Line | Action | Signal |
|---|---|---|---|
| `pendantDropped` | Your pendant disconnected while you were talking. Life will hear it once it syncs. | Open pendant | `ConnectionState` during Listening |
| `liveLost` | Live listening stopped. Life will hear it once your pendant syncs. | | `failOmiLive` during Listening |
| `offline` | You're offline. Life will hear this when you're back. | | `isOffline` |
| `macNotAnswering` | Your Mac isn't answering. Life will hear this when it's back. | | `isOutOfReach` |
| `macBehind` | Your computer hasn’t caught up with your words yet. Life will hear this once it does. | | `blockedBy = mac_away` |
| `uploadFailed` | This phone couldn't send your words. It will try again. | | `uploads.lastError` |
| `transcriptionOff` | Transcription is off, so Life can't hear requests. | Turn on | `transcription_off` |
| `notSure` | Life wasn't sure you were talking to it. Say it again. | | entry error (NOT_SURE) |
| `tooOld` | This was from earlier. Say it again if you still want it. | | entry error (TOO_OLD) |
| `couldNotStart` | Life couldn't start on this. Say it again in a moment. | | entry error |
| `couldNotFinish` | Life couldn't finish that. | Continue | entry error + `canContinue` |
| `restarted` | Your Mac restarted before Life finished. | Continue | CUT_BY_RESTART |
| `stillAnswering` | Life is still answering your last request. | | entry error |
| `stopped` | You stopped this. | | STOPPED |
| `aiNotReady` | Life's AI account isn't ready. Sign in again on your Mac. | | `blockOf` / not-ready why |
| `press*` | the existing press lines (bystander, timing, no fresh speech, transcript unavailable) | | entry error |

Silent today, need a new signal (phase 1b, server):

| Code | Line | Action | Gap closed |
|---|---|---|---|
| `notYou` | That didn't sound like you, so Life didn't act on it. | | `who = other` drops in `wakeOf` |
| `voiceUnknown` | Life doesn't know your voice yet. | Set up voice | owner voice not enrolled |
| `noRequest` | Life heard "Hey Life" but no request after it. | | wake with no ask (bare greeting, misheard drop) |
| `wordsFailed` | Your words couldn't be written down. Say it again. | | transcription job failed / gave up under a wake |
| `hearingDown` | Life can't read recordings right now. It keeps trying. | | `readHearingOutage` unused today |
| `aiLimit` | Your AI account hit its limit. | | provider quota, today only in logs |
| `modelUnavailable` | The model Life uses isn't available right now. | | SelectionRefused reason lost |
| `noNews` | Life hasn't heard back from your Mac about this. | | phone-side bound (~3 min with no event for the wake) |

Server shape for 1b: Life records one **wake outcome** per wake mark (answered → entry id, or ended → code), written
by the watcher/intake where today it drops, and pushes `thread.wake` with ids only (wake id, entry id); the phone reads
the code through the connector. Nothing new leaves the Mac beyond ids. Provider reasons (`aiLimit`,
`modelUnavailable`) come from classifying the existing `lastError`/`SelectionRefused` into the enum, never raw text.

## Design (life-design brief first; frontend-design for the point of view)

One memorable thing: **the mark that listens.** A single glyph carries the whole journey and changes form instead of
being replaced: Life's live level bars (the composer's `DictationStream` language) while Listening, the bars settling
into one line that writes left to right while Transcribing, folding into `Glyph(.life)` breathing in `ai` while Life is
answering, a calm `ok` check for Life answered you, `flag` for Ended. Everything around it stays quiet.

- Tokens: `Palette.fg` on pure black / light, `ai`, `ok`, `flag`; SF Pro for words and lines (≤19 pt); no borders, no
  shadows, no gradients, no rings (brand rule: radical simplicity).
- Live words: last two lines only, newest words fade in per word, older lines soften under the top edge; final text
  replaces preview words with a content transition, no jump.
- "You can keep talking.": secondary line under the words; fades as the window closes (no countdown numbers).
- Motion: native springs picked with `apple-motion-feel`; the glyph morph is the one orchestrated moment; text uses
  `contentTransition` cross-fades; Reduce Motion cross-fades everything.
- Bubble: lives where the pending spoken bubble lives today (thread) and as the `SpokenListeningToast` elsewhere
  (OutsideThread's allowed case), both rendering the same view.
- Live Activity: Lock Screen = glyph + state line + words/reason; Island compact = glyph + one word state; minimal =
  glyph; expanded = words. "Life answered you" stays ~5 min then dismisses; Ended stays until seen or 15 min.
- Tap: answered → opens the answer entry; Ended → opens the bubble's thread position or the action's screen.

New visible elements (each needs his yes on the phone before its PR lands, `ui-details-need-his-pick`): morphing
glyph, live words lines, "You can keep talking." line, progress steps in the bubble, answer preview line, Ended
lines with their action pill, the Live Activity (Lock Screen + Island layouts).

## Phases (one PR each, landed on main in order)

0. **Spike (no UI):** prove on the phone that a Live Activity can start while Life runs in the background on BLE.
   ActivityKit allows starts only in the foreground or by push-to-start (iOS 17.2+); push-to-start would carry no words
   (words are updated locally by the running app) and needs a `SECURITY.md` line. Result decides phase 3's start path.
1. **State machine + fix F3** (Kit, no visual change): `HeyLifeAsk` reducer + `HeyLifeEnd` enum + exhaustive
   `HeyLifePresentation`, wake-matched clearing, phone-known Ended codes, `noNews` bound; replay tests incl. the
   audit's +0.068 s case. The current bubble renders from it.
1b. **Wake outcomes (server):** record and push the silent-drop codes above; connector read; tests per code.
2. **Streaming preview:** phone streams post-wake frames to `/dictate` preview; measure first-word latency.
3. **Live Activity:** `ActivityAttributes` + Lock Screen / Island views in the widget extension, rendering
   `HeyLifePresentation`; tap deep-links.
4. **Design pass on both surfaces:** the glyph morph and motion above, built on the phone, shown to him per element.
5. **Latency (separate, measured):** where the 11 to 19 s goes. Option only if worth it: let the host's streamed final
   become the ask once attribution runs on the same audio.

## Regression cases

`hey-life-listening-bubble-cleared` (pending, `Life/pending-audits/entry_a592df7ff98e/`) becomes live in phase 1;
one case per silent-drop code in phase 1b (`notYou`, `noRequest`, `wordsFailed`).

## Review changes (Fable, 21 Dec; these override the sections above where they differ)

1. **Placement:** pure `HeyLifeState`, `HeyLifeEnd`, `HeyLifePresentation` live in a leaf target the widget extension
   links (`Wire` or `Glance`, `project.yml:243-250`); views in `Shared/`; the reducer stays in `LifeThreadState`. The
   activity's `ContentState` is the state value, so exhaustiveness still binds both surfaces.
2. **Wake key:** the thread entry carries the matched wake's `start` instant (server, `hear-wake-words.ts:490` path); the
   phone matches on the `start` it posted. Lands in phase 1 (fixes F3 properly).
3. **Preview must not slow the ask:** `/dictate` in flight holds `embedRanges` (attribution) (`speech-service.ts:318`).
   Stop the preview at the server's marked-job cut (2 s pause, `cutter.ts:61`) or let interactive `embedRanges` through;
   gate phase 2 on end-of-speech → entry measured with preview on vs off.
4. **Live Activity path (rewritten 21 Dec, the owner's pick "A! with some of the best of B"; supersedes the local-only
   spike, which iOS refuses in the background: `Activity.request` throws `visibility`, a Darwin ping wakes no suspended
   app).** The Mac drives the activity through Apple's push service; the phone adds what only it knows while awake.
   - **Start:** the phone registers its push-to-start token (`Activity<HeyLifeActivityAttributes>.pushToStartTokenUpdates`,
     iOS 17.2+) with the voice server like its push token (`PUT /notifications/live-activity-token`). On an accepted wake
     mark (`POST /sources/{id}/wakes`, now with `hasActivity`) the voice server sends push-to-start at once: priority 10,
     an alert ("Hey Life request heard" / "Life is listening…"), `input-push-token: 1` (iOS 18: the system wakes the app
     with the new activity's update token, which it registers under the wake's start), `stale-date`. Nothing waits on
     transcription or Life. With Life in front the phone starts its own first and says `hasActivity: true`: no second.
   - **Every transition pushed at once, priority 10:** transcribing (voice server: the wake's job leaves its join window),
     answering (Life: the entry with this `wakeStart` exists; its ask text; each new grounded step), answered (entry id,
     the answer's first line), ended (entry error line, or a phone-free reason code). Life sends them to the voice server
     (`POST /notifications/live-activity`, `{wakeStart, event, state}`), which holds the tokens and sends directly or
     through the relay. `NSSupportsLiveActivitiesFrequentUpdates` on. Level and live words never pushed (local only, the
     app is awake on Bluetooth then): the budget only ever pays for state changes.
   - **Content (the owner's ruling, 21 Dec: "privacy not an issue, ITS LITTERALLY THEIR PHONE AND DECIDED TO TALK TO
     IT"):** a pushed state carries the ask text once Life has it, the current step, the answer's first line, the reason
     line, entry id and instants; never per word. `HeyLifeState` gains `asked: String?`. Plaintext through the relay and
     Apple; the relay logs and keeps none of it. AGENTS.md's "relay, push … ids only" invariant gets this one narrow
     exception, quoting him; SECURITY.md "What leaves the Mac" names it and how to turn it off (iOS Settings › Life ›
     Live Activities).
   - **Never stuck:** every pushed state has a `stale-date` (`HeyLifeState.staleAt`). Every marked wake ends in an entry
     outcome (#4224's marked-wake ends), so Life pushes its final state; the voice server also ends any started wake with
     no final push within 15 min (`noNews`). Regression check: a marked wake always produces a final pushed state.
   - **One activity:** the phone keys activities by the wake's start: a pushed one for a wake it already shows is ended at
     once (local wins), a local start adopts a pushed one. Woken for any reason, the phone reconciles its activity with
     the thread. The instant local "Life is listening…" notification goes as soon as an activity shows for its wake, if
     the app is awake to do it (push-to-start wakes it); if not, it clears itself 15 min after its last change.
   - **Offline Mac:** no push comes; the local notification and the bubble carry the ask and end with the phone's reason.
   - **Measured:** the phone logs wake → visible (local or pushed) and wake → each state (`hey_life.activity`, ms since
     the wake's start); the voice server logs each send (`apns.sent`, kind `heyLife.activity`, event, phase, ms since
     the wake). Numbers reported after his phone test.
5. **Entry-backed ends show the entry's own line** (+ `canContinue`); `HeyLifeEnd` keeps only phone-local and
   silent-drop codes (drops ~9 codes, no copy in two places).
6. **Silent drops reuse the existing end path:** a marked wake that would drop (`notYou`, `noRequest`, `wordsFailed`)
   ends as an entry with an error and no turn, like `NOT_SURE`/`TOO_OLD` (`spoken-and-told-ask-intake.ts:151-163`),
   pushed as `thread.failed` (ids only). No wake-outcome record, no new push kind, no new read. Never a stranger's
   words in the entry. This adds rows like "That didn't sound like you" to his thread: listed for his yes.
7. **"You can keep talking." source:** the join rule is Life's 15 s gap after his last speech (`hear-wake-words.ts:83`),
   sent over Life's connector (not the voice server); the phone's silence signal is the live level it already has.
8. **Overlapping wakes:** a wake inside the join gap extends the same ask; otherwise a new ask, and the one activity shows
   the newest.
9. **Add phone-known codes:** `wakeRefused` (`postWake` → `accepted: false`: "Hey Life is off on your Mac."),
   `wakeNotSent` (`wake.post_failed`, annotation only: the ask still arrives, slower).
10. `readHearingOutage` already feeds the Mac's status cards (`spoken-health.ts:78`); only the phone path is new.
11. Phase 2 docs: `SECURITY.md:462` adds pendant frames to the paired Mac; Windows host: no live words, state still
    shows (untested on Windows, reported).
12. **Order:** 0 → 1 (+ wake key) → 1b → 3 (Live Activity) → 2 (streaming) → 5. Phase 4's motion folds into the PRs
    that build each surface. Phase 1 and 1b run in parallel (Kit+wire vs server intake).
