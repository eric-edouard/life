package com.ericedouard.life.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Order T6d — Owner voice confirmation & clips sheet (C36, C66, #5494):
 * exact #5494 refusal message, OwnerVoiceClipSession transitions (confirm/added/refused/failure-skip/not-me/skip),
 * max-8 cap, server-verified exemplar total, ReadAlongSource conversion (job-relative, clip-relative, untimed),
 * day formatting, and voicePairingId isolation.
 */
class OwnerVoiceClipsSheetTest {
    private val jobA = "11111111-1111-4111-8111-111111111111"

    private fun clip(
        turnIndex: Int,
        start: Double = 10.0,
        end: Double = 13.0,
        day: String? = "2026-12-25",
        words: List<VoiceClip.Word> = listOf(
            VoiceClip.Word("Hey", 10.0, 10.5),
            VoiceClip.Word("Life", 10.6, 11.2),
        ),
    ) = VoiceClip(jobId = jobA, turnIndex = turnIndex, start = start, end = end, day = day, words = words)

    @Test fun refusalMessageMatches5494() {
        assertEquals(
            "Life didn’t recognize your voice. Say “Hey Life” to try again.",
            OwnerVoiceRecovery.REFUSAL_MESSAGE,
        )
    }

    @Test fun sessionCapsAtEightFiltersUnplayableAndSkipsQuietlyOnRefusalOrFailure() {
        val invalid = VoiceClip(jobId = "not-a-uuid", turnIndex = 0, start = 0.0, end = 2.0, words = listOf(VoiceClip.Word("Hi")))
        val nonCanonical = VoiceClip(jobId = "1-1-1-1-1", turnIndex = 0, start = 0.0, end = 2.0, words = listOf(VoiceClip.Word("Hi")))
        val emptyWords = clip(turnIndex = 99, words = emptyList())
        assertFalse(invalid.isPlayableWithWords)
        assertFalse(nonCanonical.isPlayableWithWords)
        assertNull(nonCanonical.toReadAlongSource())
        assertFalse(emptyWords.isPlayableWithWords)
        val valid = (0 until 10).map { clip(turnIndex = it) }
        val session = OwnerVoiceClipSession.of(listOf(invalid, nonCanonical, emptyWords) + valid, initialExemplars = 1)
        assertEquals(OwnerVoiceClipSession.MAX_CLIPS, session.clips.size)
        assertTrue(session.clips.all { it.toReadAlongSource() != null })
        assertEquals("Clip 1 of 8", session.progressLabel)
        assertEquals(OwnerVoiceClipSession.Phase.Clip, session.phase)

        // Confirm clip 0 -> added clears totalExemplars until final GET /owner-voice.
        val (confirming0, picked0) = session.beginConfirm()!!
        assertEquals(0, picked0.turnIndex)
        val afterAdded = confirming0.finishConfirm(added = true)
        assertEquals(1, afterAdded.index)
        assertEquals(1, afterAdded.confirmedCount)
        assertNull(afterAdded.totalExemplars)

        // Confirm clip 1 -> refused skips silently without counting.
        val afterRefused = afterAdded.beginConfirm()!!.first.finishConfirm(added = false)
        assertEquals(2, afterRefused.index)
        assertEquals(1, afterRefused.confirmedCount)

        // Confirm clip 2 -> failure skips silently without counting.
        val afterFailure = afterRefused.beginConfirm()!!.first.skipAfterFailure()
        assertEquals(3, afterFailure.index)
        assertEquals(1, afterFailure.confirmedCount)

        // Not me & Skip write nothing and advance.
        val afterNotMe = afterFailure.markNotMe()
        assertEquals(4, afterNotMe.index)
        val afterSkip = afterNotMe.skip()
        assertEquals(5, afterSkip.index)
        assertEquals("Clip 6 of 8", afterSkip.progressLabel)
    }

    @Test fun sessionEndStageUsesServerVerifiedExemplarCount() {
        val single = OwnerVoiceClipSession.of(listOf(clip(0)), initialExemplars = 0)
        val finishing = single.beginConfirm()!!.first.finishConfirm(added = true)
        assertEquals(OwnerVoiceClipSession.Phase.Finishing, finishing.phase)
        assertNull(finishing.totalExemplars)

        // Final status below 3 stays "Needs more clips".
        val stillLearning = finishing.applyFinalStatus(OwnerVoiceStatus(OwnerVoiceStatus.State.Needed, exemplars = 2))
        assertEquals(OwnerVoiceClipSession.Phase.Finished, stillLearning.phase)
        assertTrue(stillLearning.isStillLearning)
        assertEquals("Needs more clips", stillLearning.endHeadline)
        assertEquals("Confirm a few more when prompted.", stillLearning.endDetail)

        // Final status >= 3 shows "Voice updated".
        val ready = finishing.applyFinalStatus(OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, exemplars = 3))
        assertTrue(ready.isReady)
        assertEquals("Voice updated", ready.endHeadline)
        assertEquals("Try saying “Hey Life”.", ready.endDetail)

        // Null final status fails safe to Needs more clips without fabricating a total.
        val unknown = finishing.applyFinalStatus(null)
        assertNull(unknown.totalExemplars)
        assertFalse(unknown.isReady)
    }

    @Test fun readAlongSourceHandlesJobRelativeClipRelativeAndUntimedWords() {
        val jobRel = clip(
            turnIndex = 0,
            start = 10.0,
            end = 13.0,
            words = listOf(VoiceClip.Word("Hello", 10.5, 11.0), VoiceClip.Word("world", 11.2, 11.8)),
        ).toReadAlongSource()
        assertNotNull(jobRel)
        assertEquals("Hello world", jobRel!!.text)
        assertEquals(listOf(listOf(500L, 1000L, 5L), listOf(1200L, 1800L, 6L)), jobRel.words)
        assertEquals(ReadAlongSource.Audio.Clip(jobA, 10.0, 13.0), jobRel.audio)

        val clipRel = clip(
            turnIndex = 1,
            start = 10.0,
            end = 13.0,
            words = listOf(VoiceClip.Word("Hello", 0.2, 0.7), VoiceClip.Word("world", 0.9, 1.5)),
        ).toReadAlongSource()
        assertNotNull(clipRel)
        assertEquals(listOf(listOf(200L, 700L, 5L), listOf(900L, 1500L, 6L)), clipRel!!.words)

        val untimed = clip(
            turnIndex = 2,
            words = listOf(VoiceClip.Word("Hello"), VoiceClip.Word("world")),
        ).toReadAlongSource()
        assertNotNull(untimed)
        assertEquals("Hello world", untimed!!.text)
        assertNull(untimed.words)
    }

    @Test fun formatClipDayAndVoicePairingIsolation() {
        assertEquals("25 Dec", formatClipDay("2026-12-25"))
        assertEquals("not-a-date", formatClipDay(" not-a-date "))
        assertEquals("", formatClipDay(null))

        assertTrue(isSameVoicePairing("vp-1", "vp-1"))
        assertFalse(isSameVoicePairing("vp-1", "vp-2"))
        assertFalse(isSameVoicePairing("vp-1", null))
    }
}
