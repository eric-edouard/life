package com.ericedouard.life.dictation

import com.ericedouard.life.settings.phone.HeldReports
import java.net.ConnectException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's words with his paired computer behind them, and what happens when neither has any. */
class PhoneThenComputerTest {
    private val pcm = ByteArray(32_000)
    private val fetched = mutableListOf<String>()
    private val away: suspend () -> Dictation.Written = { throw ConnectException("away") }
    private val french = PhoneHearing.Words("Bonjour", isUnsure = false, confidence = 0.95f)

    private fun phone(vararg heard: Pair<String, PhoneHearing>, waitMs: Long = 90_000L) = PhoneThenComputer(
        languages = { heard.map { it.first } },
        hear = { _, language -> heard.toMap().getValue(language) },
        fetchModel = { fetched += it },
        computerWaitMs = waitMs, doubtfulWaitMs = waitMs,
    )

    private suspend fun problem(speech: PhoneThenComputer, computer: (suspend () -> Dictation.Written)?) =
        Dictation.Problem.forFailure(runCatching { speech.words(pcm, computer) }.exceptionOrNull()!!, pcm)

    @Test fun sureWordsNeverLeaveThePhone() = runBlocking {
        assertEquals(Dictation.Written("Bonjour"), phone("fr-FR" to french).words(pcm) { error("never asked") })
    }

    @Test fun aKeyboardsLanguageWritesItWithoutTheComputer() = runBlocking {
        val english = PhoneHearing.Words("bone jaw", isUnsure = true, confidence = 0.3f)
        for (computer in listOf(null, away, suspend { awaitCancellation() })) {
            assertEquals(Dictation.Written("Bonjour"), phone("en-US" to english, "fr-FR" to french).words(pcm, computer))
        }
    }

    @Test fun aMissingModelIsFetchedAndTheRecordingKept() = runBlocking {
        val speech = phone("fr-FR" to PhoneHearing.ModelMissing)
        assertEquals(Dictation.Problem.LocalUnavailable(pcm), problem(speech, null))
        assertEquals(Dictation.Problem.NotReached(pcm), problem(speech, away))
        assertEquals(listOf("fr-FR", "fr-FR"), fetched)
        assertEquals(DictationTrace("model_missing", "unreachable", emptyList(), listOf("fr")), speech.trace)
        val said = Dictation.Written("Bonjour", isFromHost = true)
        assertEquals(said, speech.words(pcm) { said })
    }

    @Test fun soundAlikesOfAMissingLanguageNeverLand() = runBlocking {
        fun heard(confidence: Float?) = phone(
            "en-US" to PhoneHearing.Words("bone jaw", isUnsure = true, confidence = confidence),
            "fr-FR" to PhoneHearing.ModelMissing,
        )
        assertEquals(Dictation.Problem.NotReached(pcm), problem(heard(0.3f), away))
        assertEquals(Dictation.Problem.LocalUnavailable(pcm), problem(heard(0.3f), null))
        // A recognizer that gives no confidence proves nothing: its words land, marked.
        assertEquals(Dictation.Written("bone jaw", isUnsure = true), heard(null).words(pcm, away))
    }

    @Test fun eachComputerFailureSaysItsOwn() = runBlocking {
        fun refused(code: String) = suspend { throw DictationServerError(503, code, "no") }
        val speech = phone("fr-FR" to PhoneHearing.Failed, waitMs = 30L)
        assertEquals(Dictation.Problem.HostNotReady(pcm), problem(speech, refused("identity_busy")))
        assertEquals("not_ready", speech.trace.computer)
        assertEquals(Dictation.Problem.HostOff(pcm), problem(speech, refused("transcription_off")))
        assertEquals(Dictation.Problem.NotReached(pcm), problem(speech) { awaitCancellation() })
        assertEquals("timed_out", speech.trace.computer)
        assertEquals("", speech.words(pcm) { Dictation.Written(" ") }.text)
    }

    @Test fun lifeKeepsTryingAndNeverSendsByItself() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var asked = 0
            val settled = mutableListOf<Dictation.Settled>()
            val dictation = Dictation(
                scope = scope,
                begin = { DictationRun(level = { 0.2f }, finish = { pcm }) },
                transcribe = {
                    if (++asked < 3) throw DictationHostFailure(ConnectException("away"))
                    Dictation.Written("Bonjour", isFromHost = true)
                },
                isPermissionRefused = { false },
                sampleEveryMs = Long.MAX_VALUE,
                retryWaitMs = { 10L },
            )
            dictation.settled = { settled += it }
            dictation.start()
            dictation.send("thread")
            assertEquals(Dictation.Problem.NotReached(pcm), dictation.state.value.problem)
            delay(300L)
            val landed = dictation.state.value.landed!!
            assertEquals("Bonjour", landed.words)
            assertFalse(landed.sends)
            assertNull(dictation.state.value.problem)
            assertEquals(listOf(Dictation.Settled.Failed, Dictation.Settled.RecoveredByItself), settled)

            asked = -100
            dictation.start()
            dictation.pause()
            dictation.cancel()
            val before = asked
            delay(60L)
            assertEquals(before, asked)
        } finally {
            scope.cancel()
        }
    }

    @Test fun keyboardLanguagesComeAfterThePhonesFirstThree() {
        assertEquals(
            listOf("en-US", "de-DE", "it-IT", "fr-FR"),
            OnDeviceSpeech.spokenLanguages(listOf("en-US", "en-GB", "de-DE", "it-IT", "es-ES"), listOf("", "en-US", "fr-FR")),
        )
    }

    @Test fun heldReportsWaitForTheComputerAndGoWithConsent() = runBlocking {
        var kept: String? = null
        val held = HeldReports({ kept }, { kept = it })
        held.add((1..25).map { "r$it" })
        val sent = mutableListOf<String>()
        held.send({ if (it == "r8") null else 204.also { _ -> sent += it } }, { true })
        assertEquals(listOf("r6", "r7"), sent)
        sent.clear()
        // Refused by an older computer: dropped, never sent for ever.
        held.send({ sent += it; 400 }, { true })
        assertEquals((8..25).map { "r$it" }, sent)
        assertTrue(kept == null)
        held.add(listOf("late"))
        held.send({ error("never sent") }, { false })
        assertNull(kept)
    }
}
