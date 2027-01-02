package com.ericedouard.life.thread

import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.answers.AnswerCall
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.answers.OwnerProof
import com.ericedouard.life.answers.SaysItIsHim
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.voicePairingKey
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.voice.OwnerVoiceCandidateBatcher
import com.ericedouard.life.voice.OwnerVoiceExactCandidates
import com.ericedouard.life.voice.OwnerVoiceRecovery
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.VoiceClip
import com.ericedouard.life.voice.VoiceTurn
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Order T2b (A036, C68, A097). */
class SpokenAndInlineFaceIDTest {
    private val jobA = "00000000-0000-4000-8000-000000000099"
    private val jobB = "00000000-0000-4000-8000-000000000100"

    private fun clip(jobId: String = jobA, turnIndex: Int = 1) = VoiceClip(
        jobId = jobId,
        turnIndex = turnIndex,
        start = 1.0,
        end = 4.0,
        day = "2026-12-21",
        words = listOf(VoiceClip.Word("Hey", 1.0, 1.4), VoiceClip.Word("Life", 1.5, 1.9)),
    )

    private class MemoryRecords : AnswerRecords {
        val held = mutableMapOf<String, String>()
        override fun read(name: String): String? = held[name]
        override fun write(name: String, text: String): Boolean {
            held[name] = text
            return true
        }
    }

    /** A097 — `face_id` stream line parses cleanly (including from shared `ask_life.json` fixture) and rejects incomplete lines. */
    @Test fun faceIdLineDecodesRefAndVersionAndRejectsIncomplete() {
        val line = MainSessionLine.parse("""{"kind":"face_id","ref":"dec_000000000001","cardVersion":"0123456789abcdef"}""")
        assertEquals(MainSessionLine.FaceID("dec_000000000001", "0123456789abcdef"), line)
        assertNull(MainSessionLine.parse("""{"kind":"face_id","ref":"dec_000000000001"}"""))
        assertNull(MainSessionLine.parse("""{"kind":"face_id","cardVersion":"v1"}"""))

        val fixture = File("../../../fixtures/wire/life/ask_life.json").readText()
        val events = wireJson.parseToJsonElement(fixture) as JsonArray
        val lines = events.mapNotNull { MainSessionLine.parse(it.toString()) }
        assertTrue(lines.any { it == MainSessionLine.FaceID("dec_000000000001", "0000000000000001") })
    }

    /** A097 — `InlineFaceID` prompts once, never auto-retries on failure, and keeps one instance across replayed lines. */
    @Test fun inlineFaceIdStateMachineAndReplayDeduplication() {
        val check = InlineFaceID("dec_000000000001", "v1")
        assertEquals(InlineFaceID.Phase.Confirming, check.phase)
        assertTrue(check.begin())
        assertFalse("Second draw while running must not re-prompt", check.begin())

        check.ended(isVerified = false)
        assertEquals(InlineFaceID.Phase.NotConfirmed, check.phase)
        assertFalse(check.isPrompting)
        assertFalse("Failure never auto-retries without owner tap", check.begin())

        check.retry()
        assertEquals(InlineFaceID.Phase.Confirming, check.phase)
        assertTrue(check.begin())
        check.ended(isVerified = true)
        assertEquals(InlineFaceID.Phase.Verified, check.phase)
        check.retry()
        assertEquals(InlineFaceID.Phase.Verified, check.phase)
        assertFalse(check.begin())

        val live = LiveAnswer()
        live.draw(MainSessionLine.FaceID("dec_1", "v1"))
        val first = live.faceID!!
        assertTrue(first.begin())
        live.draw(MainSessionLine.FaceID("dec_1", "v1"))
        assertTrue("Replayed line with same ref keeps running check", live.faceID === first && first.isPrompting)
        live.draw(MainSessionLine.FaceID("dec_2", "v2"))
        assertEquals("dec_2", live.faceID?.ref)
    }

    /** Only what he can do something about is said under "Not confirmed", until the next check. */
    @Test fun anInlineCheckKeepsWhyOnlyWhenHeCanActOnIt() {
        val check = InlineFaceID("dec_1", "v1")
        for ((why, isKept) in listOf(OwnerPrompt.noScreenLock to true, OwnerPrompt.failed(7) to true, OwnerPrompt.failed(10) to false, OwnerPrompt.failed(1) to false)) {
            assertTrue(check.begin())
            assertNull(check.refusal)
            check.refused(why)
            check.ended(isVerified = false)
            assertEquals(why.takeIf { isKept }, check.refusal)
            check.retry()
        }
        // Said after its check ended, it is no news of the next.
        check.refused(OwnerPrompt.noScreenLock)
        assertTrue(check.begin())
        assertNull(check.refusal)
    }

    /** A097 — `Answers.confirmInline` sends `ownerVerified: true` strictly on passed check & matching pairing. */
    @OptIn(SaysItIsHim::class)
    @Test fun confirmInlineGuardsCancelFailureAndPairingChange() = runBlocking {
        FakeLife().use { life ->
            val sent = mutableListOf<String>()
            life.answer = { name ->
                if (name == "answer_request_for_owner") {
                    sent += life.bodies.last()
                    File("../../../fixtures/wire/life/answer_request_for_owner_sent.json").readText()
                } else """{"ok":true}"""
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            var currentPairing: String? = creds.held!!.pairingId
            var outcome: OwnerCheck.Outcome = OwnerCheck.Outcome.NotPassed("Cancelled")
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val call = AnswerCall { req, key, target, onProgress ->
                LifeAPI(client, target).call("answer_request_for_owner", req.arguments, key, onProgress = onProgress)
            }
            val unlock = HostUnlock { HostUnlock.Outcome.Cancelled }
            try {
                val answers = Answers(
                    call = call,
                    records = MemoryRecords(),
                    pairing = { currentPairing },
                    scope = scope,
                    check = OwnerCheck { outcome },
                    unlock = unlock,
                    pause = {},
                )

                // Cancelled check sends nothing.
                var heard: OwnerCheck.Outcome.NotPassed? = null
                assertFalse(answers.confirmInline("dec_f1", "v1") { heard = it })
                assertEquals(outcome, heard)
                assertTrue(sent.isEmpty())

                // Pairing changes during prompt: sends nothing.
                val changingAnswers = Answers(
                    call = call,
                    records = MemoryRecords(),
                    pairing = { currentPairing },
                    scope = scope,
                    check = OwnerCheck {
                        currentPairing = "different-pairing"
                        OwnerCheck.Outcome.Passed()
                    },
                    unlock = unlock,
                    pause = {},
                )
                assertFalse(changingAnswers.confirmInline("dec_f2", "v1"))
                assertTrue(sent.isEmpty())

                // Passed check on same pairing sends confirm + ownerVerified: true.
                currentPairing = creds.held!!.pairingId
                outcome = OwnerCheck.Outcome.Passed()
                assertTrue(answers.confirmInline("dec_f3", "v3"))
                assertEquals(1, sent.size)
                assertTrue(sent.single().contains("\"ownerVerified\":true"))
                assertTrue(sent.single().contains("\"confirm\""))
            } finally {
                scope.cancel()
            }
        }
    }

    /** A036 & C68 — Spoken refusal visibility & WireEntry.Spoken.turn decoding. */
    @Test fun spokenRefusalVisibilityAndWireDecoding() {
        assertTrue(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = false, jobId = jobA, turnIndex = 0, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = false, jobId = null, turnIndex = 0, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = false, jobId = "not-a-uuid", turnIndex = 0, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = false, jobId = jobA, turnIndex = -1, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = true, jobId = jobA, turnIndex = 0, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = false, hasAnswer = false, jobId = jobA, turnIndex = 0, isHostSupported = true))
        assertFalse(OwnerVoiceRecovery.canConfirmSpokenRefusal(isFailed = true, hasAnswer = false, jobId = jobA, turnIndex = 0, isHostSupported = false))

        assertTrue(OwnerVoiceRecovery.canConfirmOwnerGuess(isGuess = true, isOwner = true))
        assertFalse(OwnerVoiceRecovery.canConfirmOwnerGuess(isGuess = true, isOwner = false))
        assertFalse(OwnerVoiceRecovery.canConfirmOwnerGuess(isGuess = false, isOwner = true))

        val wire = wireJson.decodeFromString<WireEntry>(
            """{"id":9,"at":"2026-12-21T10:00:00Z","words":"Hey Life","error":"Voice not recognized","spoken":{"opening":"Hey","turn":{"jobId":"$jobA","turnIndex":2}}}""",
        )
        val entry = ThreadEntry.of(wire, "entry-9")
        assertTrue(entry.isSpoken)
        assertEquals(VoiceTurn(jobA, 2), entry.spokenTurn)
    }

    /** Every line Life says or said for a voice: none of them may bring the offer, only its flag. */
    private val voiceLines = listOf(
        "Life didn’t know your voice yet, so it did nothing.", "Life didn’t recognize your voice. Say “Hey Life” to try again.",
        "Life couldn’t check your voice. Say “Hey Life” to try again.",
        "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant on iPhone.",
    )

    private fun refusedVoice(line: String, flag: String): ThreadEntry = ThreadEntry.of(
        wireJson.decodeFromString<WireEntry>("""{"id":5,"at":"2026-01-01T10:00:00Z","words":"Hi","error":"$line","spoken":{"opening":"Hey Life"}$flag}"""), "row",
    )

    @Test fun onlyLifesFlagAndAVoiceKnownMissingOfferRecording() {
        val needed = OwnerVoiceStatus(OwnerVoiceStatus.State.Needed)
        for (line in voiceLines) {
            val flagged = refusedVoice(line, ""","isVoiceUnverified":true""").isVoiceUnverified
            assertTrue(line, OwnerVoiceRecovery.canRecordMissingVoice(flagged, needed))
            assertFalse(line, OwnerVoiceRecovery.canRecordMissingVoice(flagged, needed.copy(takesRecordings = false)))
            assertFalse(line, OwnerVoiceRecovery.canRecordMissingVoice(flagged, null))
            for (state in OwnerVoiceStatus.State.entries - OwnerVoiceStatus.State.Needed) {
                assertFalse("$state", OwnerVoiceRecovery.canRecordMissingVoice(flagged, OwnerVoiceStatus(state)))
            }
            // An older Life, and any other refusal.
            for (flag in listOf("", ""","isVoiceUnverified":false""")) {
                assertFalse(line, OwnerVoiceRecovery.canRecordMissingVoice(refusedVoice(line, flag).isVoiceUnverified, needed))
            }
        }
    }

    @Test fun aStepHereNeverStandsUnderDirectionsToAnotherDevice() {
        for (step in FailedAskAccountStep.entries) assertEquals("$step", step == FailedAskAccountStep.AtComputer, step.words == null)
        fun said(status: OwnerVoiceStatus?, wasMissing: Boolean = false, flagged: Boolean = true) =
            OwnerVoiceRecovery.missingVoiceMessage(flagged, status, wasMissing)
        val (needed, ready) = OwnerVoiceStatus(OwnerVoiceStatus.State.Needed) to OwnerVoiceStatus(OwnerVoiceStatus.State.Ready)
        assertEquals(OwnerVoiceRecovery.RECORD_MESSAGE, said(needed))
        assertEquals(OwnerVoiceRecovery.KNOWN_MESSAGE, said(ready, wasMissing = true))
        // A voice known all along was not recognized: Life's own words stand.
        assertEquals(null, said(ready))
        for (other in listOf(needed.copy(takesRecordings = false), OwnerVoiceStatus(OwnerVoiceStatus.State.Unavailable), null)) assertEquals(null, said(other))
        for (status in listOf(needed, ready)) assertEquals(null, said(status, wasMissing = true, flagged = false))
    }

    @Test fun thatWasMeWaitsForAKnownVoice() {
        for (state in OwnerVoiceStatus.State.entries) {
            assertEquals("$state", state != OwnerVoiceStatus.State.Needed, OwnerVoiceRecovery.canLookForClips(OwnerVoiceStatus(state)))
        }
        assertFalse(OwnerVoiceRecovery.canLookForClips(null))
    }

    private fun failedAsk(action: String = FailureAction.SIGN_IN, more: String = "", words: String = "What is left?"): ThreadEntry = ThreadEntry.of(
        wireJson.decodeFromString<WireEntry>(
            """{"id":5,"at":"2026-01-01T10:00:00Z","words":"$words","error":"Sign in, then ask again.","failureAction":"$action"$more}""",
        ),
        "row",
    )

    @Test fun onlyARefusedSignInWithNoAccountInSignsInHere() {
        for (isLatest in listOf(true, false)) for (wasMissing in listOf(true, false)) {
            fun step(action: String, status: MacStep.Status?) = FailedAskAccountStep.of(failedAsk(action), status, wasMissing, isLatest)
            assertEquals(FailedAskAccountStep.SignInHere, step(FailureAction.SIGN_IN, MacStep.Status.Needed))
            for (other in listOf(MacStep.Status.Broken, MacStep.Status.Waiting, MacStep.Status.Unknown, null)) {
                assertEquals("$other", FailedAskAccountStep.AtComputer, step(FailureAction.SIGN_IN, other))
            }
            // An outage or a safety check that can't run, even with the step needed: signing in here fixes neither.
            for (any in MacStep.Status.entries + null) {
                assertEquals("$any", FailedAskAccountStep.AtComputer, step(FailureAction.AI_ACCOUNTS, any))
            }
        }
    }

    @Test fun aRepairedAskAlwaysKeepsAWorkingButton() {
        fun step(ask: ThreadEntry, wasMissing: Boolean = true, isLatest: Boolean = true) =
            FailedAskAccountStep.of(ask, MacStep.Status.Done, wasMissing, isLatest)
        val spoken = ""","spoken":{"opening":"Hey Life"}"""
        val press = ""","pressId":"press-1""""
        for ((more, again) in listOf("" to ThreadEntry.Again.TryAgain, spoken to ThreadEntry.Again.Edit, press to ThreadEntry.Again.Edit)) {
            val ask = failedAsk(more = more)
            assertEquals(again, ask.again)
            assertEquals(FailedAskAccountStep.Repaired, step(ask))
            assertEquals(FailedAskAccountStep.AtComputer, step(ask, isLatest = false))
            assertEquals(FailedAskAccountStep.AtComputer, step(ask, wasMissing = false))
        }
        for (ask in listOf(failedAsk(more = press, words = ""), failedAsk(more = spoken, words = ""), failedAsk(more = ""","isBlocked":true"""))) {
            assertEquals(null, ask.again)
            assertEquals(FailedAskAccountStep.AtComputer, step(ask))
        }
    }

    /** C68 — `confirmWithSingleRetry` retries transient errors once and hides quietly on 403/404/cancel/refusal. */
    @Test fun confirmWithSingleRetryHandlesTransientRefusalAndCancel() = runBlocking {
        var calls = 0
        assertEquals(
            OwnerVoiceRecovery.ConfirmState.Added,
            OwnerVoiceRecovery.confirmWithSingleRetry {
                calls += 1
                if (calls == 1) throw LifeError.Unreachable
                true
            },
        )
        assertEquals(2, calls)

        calls = 0
        assertEquals(
            OwnerVoiceRecovery.ConfirmState.Hidden,
            OwnerVoiceRecovery.confirmWithSingleRetry {
                calls += 1
                throw LifeError.Failed("not found", status = 404)
            },
        )
        assertEquals("404 must not retry", 1, calls)

        calls = 0
        assertEquals(
            OwnerVoiceRecovery.ConfirmState.Hidden,
            OwnerVoiceRecovery.confirmWithSingleRetry {
                calls += 1
                throw CancellationException("left")
            },
        )
        assertEquals(1, calls)

        calls = 0
        assertEquals(
            "a lost call offers the pill again",
            OwnerVoiceRecovery.ConfirmState.Ready,
            OwnerVoiceRecovery.confirmWithSingleRetry {
                calls += 1
                throw LifeError.Unreachable
            },
        )
        assertEquals(2, calls)

        assertEquals(
            OwnerVoiceRecovery.ConfirmState.Hidden,
            OwnerVoiceRecovery.confirmWithSingleRetry { false },
        )
    }

    /** C68 — `OwnerVoiceExactCandidates.decode` filters non-playable clips and defaults missing `unavailable`. */
    @Test fun exactCandidatesDecodesAndFiltersPlayableClips() {
        val raw = """
            {
              "candidates": [
                {"jobId":"$jobA","turnIndex":1,"start":10.0,"end":13.5,"day":"2026-12-21","words":[{"text":"Hey"},{"text":"Life"}]},
                {"jobId":"$jobB","turnIndex":0,"start":0.0,"end":3.0,"words":[]}
              ],
              "unavailable": [{"jobId":"$jobB","turnIndex":2}]
            }
        """.trimIndent()
        val decoded = OwnerVoiceExactCandidates.decode(raw)
        assertEquals(1, decoded.candidates.size)
        assertEquals(1, decoded.candidates[0].turnIndex)
        assertEquals(listOf(VoiceTurn(jobB, 2)), decoded.unavailable)

        val empty = OwnerVoiceExactCandidates.decode("""{"candidates":[]}""")
        assertTrue(empty.isEmpty)
        assertTrue(empty.unavailable.isEmpty())
    }

    /** C68 — Batcher chunks to 50, max 1 in flight, isolates pairings, caches positives/unavailable, retries omitted, invalidates, bounds LRU. */
    @Test fun candidateBatcherChunksIsolatesCachesAndBoundsLru() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            var clock = 1_000_000L
            val batcher = OwnerVoiceCandidateBatcher(scope = scope, capacity = 3, negativeTtlMillis = 600_000L, nowMillis = { clock })
            val calls = mutableListOf<List<VoiceTurn>>()
            val unavailable = VoiceTurn(jobB, 0)
            val omitted = VoiceTurn(jobB, 3)

            val fetch: suspend (List<VoiceTurn>) -> OwnerVoiceExactCandidates = { turns ->
                calls += turns
                delay(15)
                OwnerVoiceExactCandidates(
                    candidates = if (turns.any { it.jobId == jobA && it.turnIndex == 1 }) listOf(clip(jobA, 1)) else emptyList(),
                    unavailable = if (unavailable in turns) listOf(unavailable) else emptyList(),
                )
            }

            // Dedup + coalescing follow-up.
            batcher.resolve("server-a", listOf(VoiceTurn(jobA, 1), unavailable, VoiceTurn(jobA, 1)), fetch)
            batcher.resolve("server-a", listOf(omitted), fetch)
            batcher.waitForIdle()
            assertEquals(2, calls.size)
            assertEquals(2, calls[0].size)
            assertEquals(listOf(omitted), calls[1])
            assertNotNull(batcher.candidate("server-a", jobA, 1))
            assertTrue(batcher.hasUnavailableResult("server-a", jobB, 0))
            assertFalse(batcher.hasUnavailableResult("server-a", jobB, 3))

            // Pairing isolation.
            assertNull(batcher.candidate("server-b", jobA, 1))

            // Negative TTL expiry.
            clock += 600_001L
            assertFalse(batcher.hasUnavailableResult("server-a", jobB, 0))

            // Invalidate removes cached positive.
            batcher.invalidate("server-a", jobA, 1)
            assertNull(batcher.candidate("server-a", jobA, 1))

            // Chunking > 50 turns & LRU cap.
            val chunkSizes = mutableListOf<Int>()
            val chunkBatcher = OwnerVoiceCandidateBatcher(scope = scope, capacity = 500)
            val sixtyFive = (0 until 65).map { VoiceTurn(jobA, it) }
            chunkBatcher.resolve("server-c", sixtyFive) { turns ->
                chunkSizes += turns.size
                OwnerVoiceExactCandidates(candidates = emptyList(), unavailable = turns)
            }
            chunkBatcher.waitForIdle()
            assertEquals(listOf(50, 15), chunkSizes)
            assertEquals(65, chunkBatcher.cachedCount)
        } finally {
            scope.cancel()
        }
    }

    /** C68 — Voice-only re-pair invalidates cached candidates and aborts confirmation even when connector pairing is unchanged. */
    @Test fun voicePairingRepairInvalidatesCacheAndStopsRetry() = runBlocking {
        val voiceA = voicePairingKey(Pairing("https://voice-a.example", "tok-1", MacLinkAddress("mac-1", "https://relay.example")))
        val voiceATokenRotated = voicePairingKey(Pairing("https://voice-a.example", "tok-2", MacLinkAddress("mac-1", "https://relay.example")))
        val voiceB = voicePairingKey(Pairing("https://voice-b.example", "tok-1", MacLinkAddress("mac-2", "https://relay.example")))
        assertNotEquals("Token rotation on same host must change voice pairing key", voiceA, voiceATokenRotated)
        assertNotEquals("Different voice host/mac must change voice pairing key", voiceA, voiceB)

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val batcher = OwnerVoiceCandidateBatcher(scope = scope)
            batcher.resolve(voiceA, listOf(VoiceTurn(jobA, 1))) {
                OwnerVoiceExactCandidates(candidates = listOf(clip(jobA, 1)))
            }
            batcher.waitForIdle()
            assertNotNull(batcher.candidate(voiceA, jobA, 1))
            // Independent voice re-pair (same connector pairing) cannot read old candidates.
            assertNull(batcher.candidate(voiceATokenRotated, jobA, 1))
            assertNull(batcher.candidate(voiceB, jobA, 1))

            // Clearing on voice-pairing change drops old entries completely.
            batcher.clear()
            assertEquals(0, batcher.cachedCount)
            assertNull(batcher.candidate(voiceA, jobA, 1))

            // Re-pair before first attempt skips calling confirm entirely.
            var activeVoice = voiceATokenRotated
            var attempts = 0
            assertEquals(
                OwnerVoiceRecovery.ConfirmState.Hidden,
                OwnerVoiceRecovery.confirmWithSingleRetry(stillValid = { activeVoice == voiceA }) {
                    attempts += 1
                    true
                },
            )
            assertEquals(0, attempts)

            // Re-pair between transient failure and retry aborts retry without hitting new server.
            activeVoice = voiceA
            attempts = 0
            assertEquals(
                OwnerVoiceRecovery.ConfirmState.Hidden,
                OwnerVoiceRecovery.confirmWithSingleRetry(stillValid = { activeVoice == voiceA }) {
                    attempts += 1
                    activeVoice = voiceB
                    throw LifeError.Unreachable
                },
            )
            assertEquals(1, attempts)
        } finally {
            scope.cancel()
        }
    }

    /** C68 — Cache enforces LRU eviction (refreshing on read) and respects per-pairing failure cooldown. */
    @Test fun candidateBatcherEnforcesLruEvictionAndFailureCooldown() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val clock = AtomicLong(1_000_000L)
            val lru = OwnerVoiceCandidateBatcher(scope = scope, capacity = 2, nowMillis = { clock.get() })
            lru.resolve("voice-a", listOf(VoiceTurn(jobA, 0), VoiceTurn(jobA, 1))) { turns ->
                OwnerVoiceExactCandidates(candidates = turns.map { clip(it.jobId, it.turnIndex) })
            }
            lru.waitForIdle()
            assertEquals(2, lru.cachedCount)

            // Touch turn 0 so turn 1 becomes least recently used.
            assertNotNull(lru.candidate("voice-a", jobA, 0))

            lru.resolve("voice-a", listOf(VoiceTurn(jobA, 2))) { turns ->
                OwnerVoiceExactCandidates(candidates = turns.map { clip(it.jobId, it.turnIndex) })
            }
            lru.waitForIdle()
            assertEquals(2, lru.cachedCount)
            assertNotNull(lru.candidate("voice-a", jobA, 0))
            assertNull("Least recently used turn must be evicted", lru.candidate("voice-a", jobA, 1))
            assertNotNull(lru.candidate("voice-a", jobA, 2))

            // Failure cooldown suppresses immediate retries for the failing pairing, then retries once expired.
            val cooldown = OwnerVoiceCandidateBatcher(
                scope = scope,
                failureCooldownMillis = 60_000L,
                nowMillis = { clock.get() },
            )
            var calls = 0
            val failingThenOk: suspend (List<VoiceTurn>) -> OwnerVoiceExactCandidates = { turns ->
                calls += 1
                if (calls == 1) throw LifeError.Unreachable
                OwnerVoiceExactCandidates(candidates = turns.map { clip(it.jobId, it.turnIndex) })
            }
            cooldown.resolve("voice-a", listOf(VoiceTurn(jobA, 1)), failingThenOk)
            cooldown.waitForIdle()
            assertEquals(1, calls)
            assertNull(cooldown.candidate("voice-a", jobA, 1))

            // Still inside cooldown window: no second request fired.
            clock.addAndGet(30_000L)
            cooldown.resolve("voice-a", listOf(VoiceTurn(jobA, 1)), failingThenOk)
            assertEquals(1, calls)

            // Once cooldown expires, retry runs and caches the candidate.
            clock.addAndGet(30_000L)
            cooldown.resolve("voice-a", listOf(VoiceTurn(jobA, 1)), failingThenOk)
            cooldown.waitForIdle()
            assertEquals(2, calls)
            assertNotNull(cooldown.candidate("voice-a", jobA, 1))
        } finally {
            scope.cancel()
        }
    }

    /** A097 — Coroutine cancellation during an inline biometric prompt resets to `NotConfirmed` and allows explicit retry. */
    @Test fun cancelledInlineFaceIdCheckResetsToNotConfirmedAndAllowsRetry() = runBlocking {
        val live = LiveAnswer()
        live.draw(MainSessionLine.FaceID("dec_cancel", "v1"))
        val check = live.faceID!!
        val entered = CompletableDeferred<Unit>()
        val neverCompletes = CompletableDeferred<Boolean>()

        assertTrue(check.begin())
        val job = launch {
            runBegunInlineFaceIDCheck(live, check) { _, _ ->
                entered.complete(Unit)
                neverCompletes.await()
            }
        }
        entered.await()
        assertTrue(check.isPrompting)
        assertEquals(InlineFaceID.Phase.Confirming, check.phase)

        job.cancel()
        job.join()
        assertFalse("Cancelled check must clear isPrompting", check.isPrompting)
        assertEquals(InlineFaceID.Phase.NotConfirmed, check.phase)
        assertFalse("Cancelled check must not auto-retry without tap", check.begin())

        // Explicit retry runs cleanly on the surviving LiveAnswer.
        check.retry()
        assertTrue(check.begin())
        runBegunInlineFaceIDCheck(live, check) { _, _ -> true }
        assertFalse(check.isPrompting)
        assertEquals(InlineFaceID.Phase.Verified, check.phase)

        // Replacing live.faceID before an older check cancels leaves the newer check untouched.
        live.draw(MainSessionLine.FaceID("dec_new", "v2"))
        val oldCheck = InlineFaceID("dec_old", "v1")
        assertTrue(oldCheck.begin())
        val oldEntered = CompletableDeferred<Unit>()
        val oldJob = launch {
            runBegunInlineFaceIDCheck(live, oldCheck) { _, _ ->
                oldEntered.complete(Unit)
                CompletableDeferred<Boolean>().await()
            }
        }
        oldEntered.await()
        oldJob.cancel()
        oldJob.join()
        assertFalse(oldCheck.isPrompting)
        assertEquals(InlineFaceID.Phase.NotConfirmed, oldCheck.phase)
        assertEquals("dec_new", live.faceID?.ref)
        assertEquals(InlineFaceID.Phase.Confirming, live.faceID?.phase)
    }

    /** #5737 — `waitForIdle()` never spins when an instant fetch completes on another thread before `start()` returns. */
    @Test fun candidateBatcherWaitForIdleNeverHangsUnderMultithreadedScope() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val batcher = OwnerVoiceCandidateBatcher(scope = scope)
            withTimeout(10_000L) {
                repeat(200) { idx ->
                    batcher.resolve("voice-a", listOf(VoiceTurn(jobA, idx))) { turns ->
                        OwnerVoiceExactCandidates(candidates = turns.map { clip(it.jobId, it.turnIndex) })
                    }
                    batcher.waitForIdle()
                    assertNotNull(batcher.candidate("voice-a", jobA, idx))
                }
            }
        } finally {
            scope.cancel()
        }
    }
}
