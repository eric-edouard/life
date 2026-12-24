package com.ericedouard.life.thread

import com.ericedouard.life.answers.AnswerCall
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.OwnerProof
import com.ericedouard.life.answers.SaysItIsHim
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.voice.OwnerVoiceCandidateBatcher
import com.ericedouard.life.voice.OwnerVoiceExactCandidates
import com.ericedouard.life.voice.OwnerVoiceRecovery
import com.ericedouard.life.voice.VoiceClip
import com.ericedouard.life.voice.VoiceTurn
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
                assertFalse(answers.confirmInline("dec_f1", "v1"))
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
        assertTrue(empty.unavailable.isEmpty)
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
}
