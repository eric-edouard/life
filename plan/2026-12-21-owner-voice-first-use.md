# Recognize a new owner's voice from day one [FIX 1 SHIPPING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/owner-voice-first-use-readiness
Baseline: f98568668c (main)
Scope: investigation and plan only. No personal records, audio, devices or credentials were used. Evidence below is code, docs, earlier benches and synthetic tests.

Related: [pilot voice reliability](2026-12-21-pilot-voice-reliability.md) (wake ↔ outcome, Ended reasons, run failures), [Hey Life live state](2026-12-21-hey-life-live-state.md) (state machine, `HeyLifeEnd`, phase 1b wake outcomes), [speaker wake rule](2026-12-20-speaker-wake.md) (40 s hold, no unverified execution), [owner voice setup](2026-12-20-omi-and-owner-voice.md), [voice bench](../docs/voice/research/voice-bench.md), [Speakers](../docs/voice/processing.md#speakers).

## Goal

A new owner, from a fresh install, is recognized on a normal short "Hey Life" request within the first session, can see whether Hey Life is ready without asking a model, and gets one useful recovery when recognition fails. Guest and background speech stay inert and never become the owner's evidence. Life never presents a similarity score as an accuracy.

## Pilot symptoms (anonymized) and stage they belong to

| Symptom | Stage | Status |
| --- | --- | --- |
| "Maybe you" 55%, 57%, 58% on many turns | Speaker attribution (display) | Percent removed in #4271 (landed 21 Dec 08:49): the pilot build predates it. The score is still a likeness, not a probability. |
| Requests missed, later visible in the transcript | Owner verification (gate) vs later attribution | Consistent with the diagnosis below. Not proven for the pilot device. |
| "Life couldn't verify your voice. Say "Hey Life" and repeat the request." | Owner verification | Exact line from `spoken-and-told-ask-intake.ts:171`: an unknown turn still unnamed after the 40 s hold. |
| Some mixed speech in one ask | Request boundaries | Addressed by #4290 (opening excerpt). Not this plan. |
| "The model provider failed to answer. Continue in a moment." on a voice-accuracy question | Execution / provider | `RUN_FAILURE.provider` (`wire/main-session-wire.ts:99`). Independent of recognition. Signed in proves nothing about answers. |
| Voice and pendant marked working | Readiness display | Integration rows check process liveness and phone reports only. Nothing reflects recognition. |

No single cause is proven for every miss. Wake detection, transcription, attribution, verification, execution and the provider are separate stages and stay separate below.

## Diagnosis

### D1. A fresh install verifies the owner against a stricter bar than the one that was measured (proven, synthetic)

`rankPeople` (`apps/voice-server/src/speakers/decide.ts:99`) gives a lone profile a phantom runner-up at `matchThreshold` 0.6, so "a thin profile cannot name a weak match by default". On a fresh install the owner's profile is the only one. Effect, proven with production `decide()` on synthetic vectors (scratch test, 3 cases, 15 assertions, all passing):

| Rule (`recognition.ts`) | Measured bar (owner with other people known) | Fresh install (owner's profile alone) |
| --- | --- | --- |
| Owner turn under 6 s (`ownerShortTurn` 0.5 + `margin` 0.1) | 0.5 | Effectively 0.6: the 0.5 rule is unreachable. A 3 s turn at 0.52 to 0.59 is never his. |
| Owner turn (`ownerTurn`) | 0.6 | 0.6 |
| Whole voice, 8 s or more (`matchThreshold` + `margin`) | 0.6 | 0.7 |
| Short voice, under 8 s (`shortVoiceThreshold` + `shortVoiceMargin`) | 0.5 | 0.8 |

The same 3 s turns at 0.55, 0.57 and 0.58 become the owner's as soon as any second, unrelated profile exists. The observed guesses (55% to 58%) sit exactly in that band. Every threshold was tuned on the developer's history (26 known people, thousands of answered turns), where the runner-up is a real person. The phantom runner is a crude stand-in for impostors, and it protects something real: with no other voices known, a guest who scores 0.6 against the owner would otherwise be named him. So the fix is evidence and a real impostor reference, not a lower bar.

### D2. One enrollment sample, frozen, often from the wrong microphone (proven, code)

- Setup records one English paragraph, 8 to 20 s (`OwnerVoicePage.swift:404`, route `owner-voice.ts:62`), and stores one embedding (`owner_voice`, unique per owner and model, `speakers-and-people.ts:151`).
- Likeness is the mean cosine to the owner's two closest exemplars (`bestExemplars` 2). With one exemplar it is the cosine to one clip: the case the docs say "blurred a phone voice into the room it was learned in".
- Onboarding offers setup on its last screen, often before a pendant is paired, so the iPhone microphone is likely. Daily requests come through the pendant.
- A second save is a no-op once any usable reference exists (`readOwnerEvidence`, `profiles.ts:134`; test "an owner named in earlier conversations already has evidence"). Pairing a pendant brings the invitation back, but saving adds nothing.
- Nothing learns automatically (correct, an invariant). Evidence grows only from the owner's answers. A naming card needs 300 words or 10 exchanges with a recognized owner (`naming-thresholds.ts`), so an unrecognized new owner's short requests generate no "Is this you?" for days.
- The bench measured the effect: people named in 1 or 2 conversations, first guess right 45%; 10 or more, 80% (voice-bench.md). A new owner starts at one.

### D3. Holding then refusing hides the real reason and loses the request (proven, code; pilot cause plausible)

An unknown turn holds the span 40 s (`hearing-queue.ts:7`), then gets an empty-quote low-confidence ask and the line above. A later name never revives it (`hear-wake-words.ts:436`). With a thin profile, a whole-voice match can arrive later as the conversation grows (0.7 bar on 8 s or more), so the transcript later shows "You" on a request Life refused. That matches "missed requests later recovered from a transcript". The refusal offers only "say it again", and the pendant page's "Maybe you" offers only "tell Life in chat", which needs a working model.

### D4. Readiness reports liveness, not recognition or answers (proven, code)

Voice and Pendant rows report process and phone state (`integration-health.ts:277`, `:358`). The Hey Life health cards report delivery deadlines only (`spoken-health.ts`). "Your voice is set up" means one stored embedding. The only live check ("Heard "Hey Life"") proves the phone's wake detector, not the computer's owner decision. No read counts verified against refused wakes, although each refusal is already a ledger ask with `why: "speaker not identified"` and the error category `wake_voice_unverified`.

### D5. Asking a model about voice health fails exactly when the model fails (proven, code)

A provider failure ends the run with one line and no fallback (`main-turn-end.ts:82`). All the facts needed to answer "is my voice working" are local and deterministic, but only reachable through a model turn.

### What stays unknown

The pilot's build, whether other people were named on that install, the enrollment microphone, actual scores at decision time, how many misses were wake detection, transcription or boundaries rather than verification, and the provider's failure cause. Nothing here is a measured accuracy for a new owner. Measuring that is step 1.

## UX flow (prioritized)

Copy follows the life-design rules: what happened and what to do, no apology, no dashes. Every new visible element needs the owner's yes on the phone before its PR lands (`ui-details-need-his-pick`).

### 1. Teach Life your voice (setup, replaces the single paragraph)

Offered after pendant pairing when a pendant exists, else at the end of onboarding, and always from Settings › Your voice. Pendant is the default source; iPhone stays an explicit choice.

| Step | Copy | Rule |
| --- | --- | --- |
| Intro | **Teach Life your voice.** Life only acts on requests in your voice. Two short recordings teach it how you sound on your pendant. | Skip stays. |
| 1 Read | **Read this aloud at your usual pace.** Phrase in the first language picked in onboarding. | 8 to 20 s, one speaker (existing checks). Saved as its own sample. |
| 2 Talk | **Now talk about anything for about ten seconds, the way you'd talk to Life.** | Free speech, any language. Saved as a second sample. Refused if it doesn't sound like step 1 (below). |
| Refusal | **These didn't sound like the same person. Record both again, alone.** | Guard against learning a guest. |
| Saved | **Life has 2 samples of your voice.** Then the check. | Never "set up" until the check passes. |

Each save adds an exemplar instead of being a no-op, up to a small cap per model (proposed 8; oldest setup sample replaced first). A pendant sample after an iPhone sample adds, never replaces. "Start over" removes setup samples only.

### 2. Check it knows you (the real world confidence check)

Runs the real pipeline: pendant, phone wake detection, computer transcription, speaker decision, gate, answer. No special path, so it also proves readiness.

- Prompt: **Say "Hey Life, what time is it?"** (or its translation). Three tries, one at a time.
- Each try shows four rows that tick in order: **Heard "Hey Life"** · **Got your words** · **Recognized your voice** · **Life answered**. A failing row names the stage and its one fix (pendant, computer, voice, AI account), reusing `HeyLifeEnd` codes.
- Result as a count, never a percent: **Life recognized you 3 of 3 times. Hey Life is ready.** or **Life recognized you 1 of 3 times.**
- Below 3 of 3: **Was that you each time?** [**Yes, that was me**] plays each clip first; confirmed single-speaker turns become samples through the existing owner-answer path. Then **Try again**. Stop offering after two rounds and say: **Life is still learning your voice. It gets better each time you confirm a request.**
- If recognition passed but the answer row failed: **Life recognized you. Your AI account didn't answer. Check it on your computer.** No model involved in that line.

### 3. When Life couldn't verify you (recovery in the moment)

The refused entry keeps its line, adds one action: [**That was me**]. It plays the clip, then confirms. Effect: the turn becomes owner evidence (existing route). It never runs the request: the approved rule is no tap to run unverified speech (replaced on 30 Dec 2026: `2026-12-30-confirmed-wake-runs.md`). After the tap: **Thanks. Life will know your voice better next time. Say "Hey Life" again to ask.**

While the owner has fewer than the ready number of samples, the line reads: **Life is still learning your voice, so it didn't act on this. Say "Hey Life" again to ask.**

The pendant page's "Maybe you" rows get the same inline [**That's me**] instead of "tell Life in chat", so correcting needs no model.

### 4. Hey Life readiness (always visible, no model)

One card on Settings › Your voice and the Pendant screen. Headline is the first failing row in chain order; each row has at most one fix.

| Row | Ready line | Not ready line |
| --- | --- | --- |
| Pendant | Listening | Disconnected. Open pendant |
| Instant feedback | On | Off. Turn on |
| Your computer | Writing down your words | Not answering |
| Your voice | Recognized 18 of 19 requests this week | Learning your voice: 2 samples. Check now |
| AI account | Answered 4 minutes ago | Didn't answer at 14:02. Check it on your computer |

Headline: **Hey Life is ready** or **Hey Life needs attention: <row>**. "Recognized N of M" counts the owner's marked wakes that ended verified versus refused for voice. It is a recent count, labeled as such, never "accuracy". The AI row uses the last real answer or provider failure, never sign-in. A provider failure line gets the action **Check status**, which opens this card.

## Engineering plan (in order; each a small PR)

1. **Fresh-install bench, public data only.** Replay production `decide()` and the wake gate on MECT-B2 embeddings of public multi-session speech (French and English, e.g. VoxPopuli; VoxCeleb1 for cross-session English), licenses checked, numbers only kept. Conditions: enrollment 1 read clip vs 2 to 5 exemplars; iPhone-like vs pendant-like channel (Opus 16 kHz, room and noise pools already planned for wake training); test turns 1.5 to 6 s in FR, EN and mixed; impostors same language and gender; overlapped two-speaker turns. Report owner true accept per turn and false owner accept per impostor turn, by condition. This is the missing measurement and decides steps 3 and 5. Lives beside `eval:voices`, never reads personal data.
2. **Setup accepts several samples.** Drop the one-per-model unique on `owner_voice`, add rows up to the cap, keep each as its own exemplar (`evidenceRows` already treats a row as one). Add the same-person guard between setup samples (cosine floor from the bench). Phone: two-step flow, language-matched phrase. Tests: second save adds, cap, pendant after phone, guard refusal, two owners still blocked, model revision change.
3. **Real impostor reference for thin profiles (only if the bench supports it).** Ship a fixed cohort of public impostor centroids for the pinned model, used as runner-ups in `rankPeople` instead of the phantom 0.6 when real people are few. Never anyone's evidence, never a stranger card. Accept only if the bench shows false owner accepts at or below today's phantom rule and higher owner accepts. This changes identity behavior: owner's yes required before landing.
4. **Check and confirm.** Phone check screen over existing wake marks and the live-state wake outcome (phase 1b of the live-state plan, not duplicated here). A read of one wake's verification result (`verified`, `refused_voice`, `held`) by wake id from the ledger ask. "That was me" uses the existing per-turn owner answer; add evidence only for clean single-speaker turns (`sampleRange`).
5. **Readiness card and counts.** One connector and phone read composing existing facts: pendant state, instant feedback, voice integration, setup sample count, verified versus refused owner wakes over 7 days from the ledger, last provider answer and last provider failure from run ends. Ids, counts and times only. Provider failure line gains the Check status action.
6. **Copy.** Refusal lines above in `spoken-and-told-ask-intake.ts` and `HeyLifePresentation`; "Maybe you" row action in `LatestTurnsView.swift`. Update `docs/use/voice.md`, `docs/product.md`, glossary entries for "voice sample" and "Hey Life readiness".

Not in scope: lowering thresholds, replaying refused requests, automatic learning from recognized turns, a new model, new telemetry, any change to sends or permissions, pendant firmware.

## Guards

- Only the owner's explicit confirmation on a clip he can hear, from a single clean speaker turn, adds evidence. Recognized turns, nearby names and guesses never do (existing invariant).
- Setup samples must agree with each other; a confirmed clip far from the current profile while the profile is thin is kept as his answer but not as evidence (floor from the bench).
- Guests stay inert: unknown and other voices never execute; the hold, refusal and empty quote stay.
- Counts are shown as counts over a stated window. No percentage, no "accuracy", no lifetime claim.
- Nothing new leaves the computer. All reads are local.

## Targets

| Measure | Where | Target |
| --- | --- | --- |
| Owner true accept, wake turns 1.5 to 6 s, pendant-like, after the 2-sample setup | Bench | 95% or more (baseline with 1 iPhone sample measured first) |
| False owner accept, same-language impostor turns | Bench | 1% or less, never above today's phantom rule |
| Check passes 3 of 3 on first round | Pilot, local count | Most new owners. Record the round count |
| Owner wakes verified, first 7 days | Readiness count | 19 of 20 or better by day two |
| End of speech to recognized | Pilot logs (existing `spoken.wake`) | Median 20 s or less (today 11 to 19 s) |
| Every marked wake ends visibly | Live-state invariant | 100% |
| Readiness answer with the provider down | Synthetic | Works with no model call |

## Checks before calling it done

- Synthetic: lone profile cases (this file's scratch test promoted into `decide.test.ts`), multi-sample setup, guard refusal, check flow states, "That was me" adding evidence without running the request, readiness with each row failing, provider failure line action.
- Bench numbers for every condition above, before and after.
- Physical: one fresh install with a pendant, two adults talking French and English, three checks, a day of requests. Report what remains unverified.

## Tradeoffs

- More setup time (about 40 s more) for a large expected gain. Skip stays.
- An impostor cohort adds a shipped asset and a behavior change; deferred until measured.
- Not running a confirmed request costs one repeat. Kept because unverified execution was explicitly ruled out.

## Owner decision needed

Allow several setup samples per owner and model (drops the `owner_voice` unique constraint; additive, no existing row changes). Recommended: yes. Step 3, if the bench supports it, needs its own yes.

## Shipped first (owner, 21 Dec: no time to measure, push a fix)

Fix 1, no bench: when the owner's profile is the only one, his turns under 6 s keep the measured 0.5 bar (`decide.ts` `isOwnerAlone`). Long turns, whole voices, other people's lone profiles and the stranger check are unchanged. Accepted risk: on an install that knows no other voice, a guest's short turn scoring 0.5 to 0.6 against the owner can be credited to him, including a guest's own "Hey Life". Naming any other person or a stranger restores the lead rule at once. Server only: reaches users with the next host update, no re-enrollment.

Next without measuring, in order: owners already onboarded (below), several setup samples (step 2), "That was me" on refusals (step 3 of the flow), readiness card (step 4).

## Owners already onboarded: use their history

Two pilot owners already onboarded and use Hey Life with frequent refusals. They must not start over, and the update alone should make things work. Their computers already hold what's needed: stored block audio (never removed), transcripts, Life's ledger of refused wakes with their turn refs (`why: "speaker not identified"`, `marked-wake-ends.ts` `turnRefs`), and the voice server's guesses.

### What happens on update by itself (no action from them)

- #4342 applies at once to every new request if the install knows no voice but theirs.
- Old transcripts are only partly re-matched. The nightly sweep re-matches turns that still have voice samples. Samples of retired jobs that are nobody's evidence are deleted after a day (`expireVoiceSamples`, `store/assignments.ts`). Audio and transcripts stay, so the history is recoverable, but only by re-embedding.
- Refused requests are never replayed (approved rule). Their words stay in the transcript.

### What fixes them: one short confirmation from their own history

The biggest gain for an existing owner is more evidence from their own pendant, in real conditions, across several days. Their history already has it: the requests Life refused. A model can't learn this automatically (only the owner's answers become evidence), but one minute of listening can.

Flow, offered automatically after the update to any owner with fewer than the ready number of voice exemplars and at least 3 candidates:

| Where | Copy |
| --- | --- |
| One Life card, and on Settings › Your voice | **Life missed some of your requests.** Listen to a few short clips so it recognizes you next time. |
| Sheet, per clip (plays automatically) | **Is this you?** [**Me**] [**Not me**] [**Skip**] |
| End | **Life now has 6 samples of your voice from 5 different days.** Then the check: **Say "Hey Life, what time is it?"** |
| Too few confirmed | **Life is still learning your voice. Confirm a request when it asks.** |

Candidates, chosen by code, no model:

1. Turns in their refused or held wake spans from the last 30 days (Life's ledger refs), then their unnamed turns whose nearest voice is the owner's ("Maybe you").
2. Only clean single-speaker turns (`sampleRange`: at least 1.5 s, no overlap). Prefer 3 s or longer so each can count as evidence (`minEvidenceSeconds`).
3. Spread across conversations and days: at most 2 per conversation, so each confirmed conversation adds its own exemplar. That's what `likeness` (two closest exemplars) needs.
4. At most 8 clips, highest likeness to the current profile first, so the first answers are easy.

Each **Me** writes the existing per-turn owner answer, so evidence comes only from the owner's word. **Not me** writes the existing "don't know" answer for that turn alone: no person is created, and the clip becomes a negative reference against false owner matches. Skip writes nothing. After the answers, the existing one-minute sweep re-matches. No request is run again.

### Engineering (one PR per line, after #4342)

1. **Voice server: candidates read.** `GET /owner-voice/candidates` (device token) takes the turn refs Life sends (refused wake spans), adds the owner's "Maybe you" turns, applies the rules above, and returns clip refs playable through the existing `GET /transcripts/{jobId}/audio` ranges. Ids and times only.
2. **Re-embed on confirm.** When a confirmed turn has no stored sample (expired), cut its range with `sampleRange` and embed it through `/embed-ranges` from the stored Ogg before `evidenceFromAnswer`. Today an answer on an expired turn adds no evidence. Test: an expired turn confirmed becomes one exemplar, an overlapping turn is refused, a media/quiet-range block is never cut.
3. **Host: refused-wake refs.** A local read of the ledger's refused and held wake turn refs over 30 days, passed to (1). No words leave the Life side beyond what the voice server already has.
4. **Phone: the sheet and its card.** Shown when `GET /owner-voice` reports thin evidence and (1) returns 3 or more. It reuses the clip player from "Who's this?" and ends with the live check. Every new element needs the owner's pick on the phone.
5. **Pendant sample.** With several setup samples allowed (step 2), invite owners whose only setup sample came from the iPhone to add one from the pendant. Today a second save does nothing.

### How we know it worked, with no access to their data

The readiness card's **Recognized N of M requests this week** is counted locally. The owner can screenshot it, and nothing new leaves the computer. Before and after numbers come from the same count over the week before and after the confirmation.

Guards: only clips the owner heard and confirmed become evidence; recognized turns never do. Mixed or overlapping turns are never offered. Every new read uses only data already on the device and leaves no copy.

## Reshape after independent review (Astra, 21 Dec): the contract builders follow

Review verdict RESHAPE: direction kept, these decisions replace anything above that conflicts.

1. **No confirmation releases a request** (replaced on 30 Dec 2026 for "That was me" in the phone's thread: `2026-12-30-confirmed-wake-runs.md`). A held span can still dispatch if its turn becomes the owner's during the hold. Every confirmation surface (sheet, "That was me", "That's me") refuses turns that ended less than 2 minutes ago and turns in a span without a recorded final outcome, checked on the voice server, not only in the UI. A silent marked-wake end is final: a later owner answer never re-credits it (`spoken-and-told-ask-intake.ts:120`). Tests: correction during the hold, after a refusal, after a silent end.
2. **History refs come from what the ledger really holds.** Ordinary refusals store `span.ref` and conversation-relative turns; only silent marked ends store `turnRefs`. Recover first-turn refs with `parseTurnRef`, deduplicate by wake start, drop continuations and superseded ends. From now on every refusal stores its exact `turnRefs`. A refusal is a candidate, never proof of whose voice it was.
3. **A confirmation either adds evidence or says why not.** One shared voice-server implementation: revalidate (clean single-speaker turn of at least 3 s via `sampleRange`, not media, not a quiet range, audio playable, current model, not already answered), embed from the stored Ogg through `/embed-ranges` when the sample expired, then the existing owner answer and evidence path, then `upkeep.soon()`. A job with no conversation is its own exemplar group. Candidates are ranked by recency and length, not likeness (expired turns have no vector).
4. **"Not me" writes nothing.** It only hides the clip. "Don't know" is a negative reference against everyone and overstates a familiar guest.
5. **Setup:** drop only the named `owner_voice_model` unique index. No eviction, no similarity floor between samples. A retried identical upload adds nothing. Thin profiles (fewer than 3 owner exemplars) get the invitation back with an optional pendant sample. Windows without local speech shows voice setup as unavailable.
6. **No automatic card yet.** The invitation on Settings › Your voice is the entry until recovery is proven.

### Contracts

Voice server:
- `GET /owner-voice` adds `exemplars` (owner exemplar count for the current model).
- `POST /owner-voice` adds a sample when the owner already has one.
- `POST /owner-voice/candidates` body `{ turns: [{ jobId, turnIndex }] }` (missed wake turns from the host) returns at most 8 validated clips `{ jobId, turnIndex, start, end, day }`, at most 2 per conversation, plus the owner's own "Maybe you" turns of the last 30 days.
- `POST /owner-voice/confirm` body `{ jobId, turnIndex }` returns `{ state: "added" | "refused", reason }`.

Host:
- Missed wake turns over 30 days, deduplicated, for the phone: `{ jobId, turnIndex, at }[]`.
- Readiness counts: owner wakes verified and refused for voice over 7 days; last provider answer and last provider failure times. Ids, counts and times only.
- Refused spoken entries carry their turn ref so "That was me" can confirm it.

### Lanes, in landing order

1. Voice server: voice-db, setup, candidates, confirm, OpenAPI.
2. Host: watcher refs, finality of silent ends, ledger reads, connector, readiness counts.
3. iOS teaching: multi-sample setup, thin-profile invitation, the clip sheet, client.
4. iOS recovery and check (after 2 and 3): "That was me", "That's me", readiness card, live check.

Every new visible element is shown to the owner on the phone before its PR lands.

## Milestones

- [x] Diagnose against code, plans, benches and a synthetic test
- [x] Plan UX, copy, engineering, targets
- [x] Independent review (Astra: RESHAPE, folded in above)
- [ ] Bench (step 1)
- [ ] Steps 2, 4, 5, 6; step 3 only on bench evidence and the owner's yes
- [ ] Existing owners: candidates read, re-embed on confirm, refused-wake refs, sheet, pendant sample
- [ ] Physical pilot check
