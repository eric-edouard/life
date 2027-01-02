package com.ericedouard.life.dictation

import com.ericedouard.life.connector.HeldReports
import java.net.ConnectException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
        Dictation.Problem.forFailure(runCatching { speech.words(pcm, computer = computer) }.exceptionOrNull()!!, pcm)

    @Test fun sureWordsNeverLeaveThePhone() = runBlocking {
        assertEquals(Dictation.Written("Bonjour"), phone("fr-FR" to french).words(pcm) { error("never asked") })
    }

    @Test fun anUnsureComputerNeverReplacesFullerPhoneWordsOrPreemptsOtherLanguage() = runBlocking {
        val fuller = PhoneHearing.Words("First sentence and second sentence here", isUnsure = true, confidence = 0.65f)
        val kept = phone("en-US" to fuller).words(pcm) {
            Dictation.Written("second sentence", isUnsure = true, isFromHost = true)
        }
        assertEquals(Dictation.Written(fuller.text, isUnsure = true), kept)

        val arriving = PhoneThenComputer(
            languages = { listOf("en-US", "fr-FR") },
            hear = { _, language ->
                if (language == "en-US") PhoneHearing.Words("bone jaw", isUnsure = true, confidence = 0.3f)
                else { delay(40L); french }
            },
            fetchModel = {},
        )
        assertEquals(
            Dictation.Written("Bonjour"),
            arriving.words(pcm) { Dictation.Written("garbled", isUnsure = true, isFromHost = true) },
        )
    }

    @Test fun aKeyboardsLanguageWritesItWithoutTheComputer() = runBlocking {
        val english = PhoneHearing.Words("bone jaw", isUnsure = true, confidence = 0.3f)
        for (computer in listOf(null, away, suspend { awaitCancellation() })) {
            assertEquals(Dictation.Written("Bonjour"), phone("en-US" to english, "fr-FR" to french).words(pcm, computer = computer))
        }
    }

    @Test fun lateDoubtfulWordsWaitNoLongerThanQuickOnes() = runBlocking {
        val unsure = PhoneHearing.Words("Bonjur", isUnsure = true, confidence = 0.6f)
        val speech = PhoneThenComputer(
            languages = { listOf("en-US", "fr-FR") },
            hear = { _, language -> if (language == "en-US") PhoneHearing.NoWords else unsure },
            fetchModel = { }, doubtfulWaitMs = 30L,
        )
        val written = withTimeout(5_000) { speech.words(pcm) { awaitCancellation() } }
        assertEquals(Dictation.Written("Bonjur", isUnsure = true), written)
    }

    @Test fun aPhoneThatNeverAnswersHandsOverToTheComputer() = runBlocking {
        val speech = PhoneThenComputer(
            languages = { listOf("fr-FR") }, hear = { _, _ -> awaitCancellation() }, fetchModel = {}, phoneWaitMs = 30L,
        )
        val said = Dictation.Written("Bonjour", isFromHost = true)
        assertEquals(said, withTimeout(5_000L) { speech.words(pcm) { said } })
        assertEquals("failed" to "heard", speech.trace.phone to speech.trace.computer)
    }

    /** Slow, not failed: the computer is asked next to it, once, and its good words come first. */
    @Test fun aSlowPhoneHasTheComputerNextToIt() = runBlocking {
        var asked = 0
        val said = Dictation.Written("Bonjour", isFromHost = true)
        fun slow(hear: suspend () -> PhoneHearing, silentWaitMs: Long = 30_000L) = PhoneThenComputer(
            languages = { listOf("fr-FR") }, hear = { _, _ -> hear() }, fetchModel = {},
            phoneAloneMs = 30L, silentComputerWaitMs = silentWaitMs,
        )
        assertEquals(said, withTimeout(5_000L) { slow({ awaitCancellation() }).words(pcm) { asked++; said } })
        assertEquals(1, asked)
        // Already hearing him, it is asked sooner.
        val heard = PhoneThenComputer(languages = { listOf("fr-FR") }, hear = { _, _ -> awaitCancellation() }, fetchModel = {})
        assertEquals(said, withTimeout(3_000L) { heard.words(pcm, hasComputerAnswered = true) { said } })
        // The phone ends with nothing while the computer is at it: the same answer, never a second call.
        val late = slow({ delay(60L); PhoneHearing.Failed })
        assertEquals(said, withTimeout(5_000L) { late.words(pcm) { asked++; delay(200L); said } })
        assertEquals(2, asked)
        // Asleep: given up on soon, unless it answered while he spoke.
        val asleep = slow({ PhoneHearing.Failed }, silentWaitMs = 30L)
        assertEquals(Dictation.Problem.HostNotReady(pcm), withTimeout(5_000L) { problem(asleep) { awaitCancellation() } })
        assertEquals(said, asleep.words(pcm, hasComputerAnswered = true) { delay(100L); said })
    }

    @Test fun wordsTwoHearingsAgreeOnNeverChange() {
        fun shown(vararg heard: String) = StablePreview().also { heard.forEach(it::ingest) }.shown
        assertEquals("Please bring the", shown("Please bring the."))
        assertEquals("Please bring the blue notebook from", shown("Please bring the.", "Please bring the blue note", "Please bring the blue notebook from"))
        assertEquals(
            "Please bring the blue notebook from the",
            shown("Please bring the blue notebook", "Please bring the blue notebook from", "Please bring the green notebook from the"),
        )
        assertEquals("คุณ สบาย ดี", shown("คุณ สบาย", "คุณ สบาย ดี"))
        for (short in listOf("please bring", "please bring the", "please")) {
            assertEquals("please bring the blue notebook", shown("please bring the blue", "please bring the blue notebook", short))
        }
    }

    @Test fun aMissingModelIsFetchedAndTheRecordingKept() = runBlocking {
        val speech = phone("fr-FR" to PhoneHearing.ModelMissing)
        assertEquals(Dictation.Problem.LocalUnavailable(pcm), problem(speech, null))
        assertEquals("the line says what the phone lacks", Dictation.Problem.LocalUnavailable(pcm), problem(speech, away))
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
        assertEquals(Dictation.Problem.LocalUnavailable(pcm), problem(heard(0.3f), away))
        assertEquals(Dictation.Problem.LocalUnavailable(pcm), problem(heard(0.3f), null))
        // A recognizer that gives no confidence proves nothing: its words land, marked.
        assertEquals(Dictation.Written("bone jaw", isUnsure = true), heard(null).words(pcm, computer = away))
    }

    @Test fun eachComputerFailureSaysItsOwn() = runBlocking {
        fun refused(code: String) = suspend { throw DictationServerError(503, code, "no") }
        val speech = phone("fr-FR" to PhoneHearing.Failed, waitMs = 30L)
        assertEquals(Dictation.Problem.HostNotReady(pcm), problem(speech, refused("identity_busy")))
        assertEquals("not_ready", speech.trace.computer)
        assertEquals(Dictation.Problem.HostOff(pcm), problem(speech, refused("transcription_off")))
        assertEquals(Dictation.Problem.NotReached(pcm), problem(speech, away))
        assertEquals("a slow computer is not one out of reach", Dictation.Problem.HostNotReady(pcm), problem(speech) { awaitCancellation() })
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

    @Test fun lifeStopsTryingAndSaysHowItEnded() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var asked = 0
            var away: () -> Dictation.Written = { throw DictationHostFailure(ConnectException("away")) }
            val settled = mutableListOf<Dictation.Settled>()
            val dictation = Dictation(
                scope = scope,
                begin = { DictationRun(level = { 0.2f }, finish = { pcm }) },
                transcribe = { asked++; away() },
                isPermissionRefused = { false },
                sampleEveryMs = Long.MAX_VALUE,
                retryWaitMs = { 1L },
            )
            dictation.settled = { settled += it }
            suspend fun ends() = withTimeout(5_000L) { while (settled.size < 2) delay(5L) }
            dictation.start()
            dictation.pause()
            ends()
            assertEquals(1 + Dictation.OWN_TRIES, asked)
            assertEquals(Dictation.Problem.NotWrittenRetry(pcm), dictation.state.value.problem)
            assertEquals(listOf(Dictation.Settled.Failed, Dictation.Settled.RetryFailed), settled)

            // A try that ends in a failure that doesn't pass is reported too.
            settled.clear()
            dictation.start()
            dictation.pause()
            away = { throw DictationHostFailure(DictationServerError(503, "transcription_off", "off")) }
            ends()
            assertEquals(Dictation.Problem.HostOff(pcm), dictation.state.value.problem)
            assertEquals(listOf(Dictation.Settled.Failed, Dictation.Settled.RetryFailed), settled)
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
        var now = 0L
        val held = HeldReports({ kept }, { now }) { kept = it }
        held.add((1..25).map { "r$it" })
        val sent = mutableListOf<String>()
        held.send({ if (it == "r8") null else 204.also { _ -> sent += it } }, { true })
        assertEquals(listOf("r6", "r7"), sent)
        sent.clear()
        held.clear()
        // Refused by an older computer: kept for its update, offered hourly, dropped after a week.
        held.add(listOf("""{"at":0}"""))
        held.send({ 400 }, { true })
        held.send({ error("too soon") }, { true })
        now = 3_600_000L
        held.send({ sent += it; 400 }, { true })
        assertEquals(listOf("""{"at":0}"""), sent)
        now = 8 * 86_400_000L
        held.send({ 400 }, { true })
        assertNull(kept)
        // Sharing turned off and on again starts afresh, and a computer that only failed is asked again.
        held.clear()
        held.add(listOf("r26"))
        sent.clear()
        held.send({ 500 }, { true })
        held.send({ 204.also { _ -> sent += it } }, { true })
        assertEquals(listOf("r26"), sent)
        held.add(listOf("late"))
        held.send({ error("never sent") }, { false })
        assertNull(kept)
    }
}
