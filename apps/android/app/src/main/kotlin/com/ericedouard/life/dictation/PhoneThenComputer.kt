package com.ericedouard.life.dictation

import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.net.SocketTimeoutException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

/** What the phone made of a recording in one language. */
sealed interface PhoneHearing {
    /** `confidence` is null when this phone's recognizer gives none. */
    data class Words(val text: String, val isUnsure: Boolean, val confidence: Float? = null) : PhoneHearing
    data object NoWords : PhoneHearing
    data object ModelMissing : PhoneHearing
    data object Unsupported : PhoneHearing
    data object Failed : PhoneHearing
}

/** The computer was still at it, or asleep, when the wait ended: nothing says it is out of reach. */
class ComputerOutOfTime : IOException("no answer in time")

/** What each side made of the last recording, in the fixed words of `dictation_failure`: never what was said. */
data class DictationTrace(
    val phone: String = "unknown",
    val computer: String = "not_asked",
    val languages: List<String> = emptyList(),
    val missing: List<String> = emptyList(),
)

/**
 * One dictation's words (iOS `AppleThenHost`): the phone in its first language, and when those words are doubtful the
 * paired computer and the phone's other languages at once, the first good words winning. A language whose model is
 * missing has it fetched for the next try.
 */
class PhoneThenComputer(
    private val languages: () -> List<String>,
    private val hear: suspend (pcm: ByteArray, language: String) -> PhoneHearing,
    private val fetchModel: (String) -> Unit,
    private val computerWaitMs: Long = 90_000L,
    private val doubtfulWaitMs: Long = 15_000L,
    /** How long the phone may take in one language when a computer can take over, a tenth of the recording if longer. */
    private val phoneWaitMs: Long = 25_000L,
    /** How long it has to itself after he stops, or that tenth, before the computer is asked next to it. */
    private val phoneAloneMs: Long = 4_000L,
    /** The same once the computer already hears him. */
    private val phoneAloneWhileHeardMs: Long = 1_000L,
    /** The wait for a computer that answered nothing while he spoke, likely asleep: then his recording is saved. */
    private val silentComputerWaitMs: Long = 30_000L,
) {
    @Volatile var trace = DictationTrace()
        private set

    private sealed interface Help {
        data class Computer(val written: Dictation.Written?, val error: Throwable?) : Help
        data class Phone(val written: Dictation.Written?) : Help
    }

    /** `pcm` is null when the phone holds no whole recording; `computer` when none is paired. */
    suspend fun words(
        pcm: ByteArray?, hasComputerAnswered: Boolean = false, computer: (suspend () -> Dictation.Written)?,
    ): Dictation.Written = coroutineScope {
        // Asked once, however many wait for it.
        val answer = computer?.let {
            async(start = CoroutineStart.LAZY) {
                asked(it, if (hasComputerAnswered) computerWaitMs else minOf(computerWaitMs, silentComputerWaitMs))
            }
        }
        try {
            val aloneMs = if (hasComputerAnswered) phoneAloneWhileHeardMs else maxOf(phoneAloneMs, (pcm?.size ?: 0) / 320L)
            words(pcm, answer, aloneMs)
        } finally {
            coroutineContext.cancelChildren()
        }
    }

    private suspend fun words(pcm: ByteArray?, computer: Deferred<Help.Computer>?, aloneMs: Long): Dictation.Written {
        trace = DictationTrace(computer = if (computer == null) "not_paired" else "not_asked")
        val spoken = languages()
        var doubtful: PhoneHearing.Words? = null

        suspend fun hearIn(language: String): Dictation.Written? {
            if (pcm == null) return null
            // Its recognizer can hang without ever answering. 16 kHz, 16 bits: 32 bytes a millisecond.
            val heard = if (computer == null) hear(pcm, language)
                else withTimeoutOrNull(maxOf(phoneWaitMs, pcm.size / 320L)) { hear(pcm, language) } ?: PhoneHearing.Failed
            val code = language.substringBefore('-').lowercase()
            when (heard) {
                is PhoneHearing.Words -> {
                    trace = trace.copy(phone = "doubtful", languages = trace.languages + code)
                    if (!heard.isUnsure) return Dictation.Written(heard.text)
                    if (doubtful == null || (heard.confidence ?: 0f) > (doubtful?.confidence ?: 0f)) doubtful = heard
                }
                PhoneHearing.NoWords -> note("no_words", languages = trace.languages + code)
                PhoneHearing.ModelMissing -> {
                    note("model_missing", missing = trace.missing + code)
                    fetchModel(language)
                }
                PhoneHearing.Unsupported -> note("unsupported")
                PhoneHearing.Failed -> note("failed")
            }
            return null
        }

        spoken.firstOrNull()?.let { first ->
            firstOf(computer.takeIf { pcm != null }, aloneMs) { hearIn(first) }?.let {
                trace = if (it.isFromHost) trace.copy(computer = "heard") else trace.copy(phone = "sure")
                return it
            }
        }
        var error: Throwable? = null
        var unsureComputer: Dictation.Written? = null
        val good = coroutineScope {
            val helps = Channel<Help>(Channel.UNLIMITED)
            if (computer != null) launch {
                val help = if (doubtful == null) computer.await() else withTimeoutOrNull(doubtfulWaitMs) { computer.await() }
                helps.send(help ?: Help.Computer(null, ComputerOutOfTime()))
            }
            launch { helps.send(Help.Phone(spoken.drop(1).firstNotNullOfOrNull { hearIn(it) })) }
            var found: Dictation.Written? = null
            var isPhoneDone = false
            repeat(if (computer == null) 1 else 2) {
                if (found != null) return@repeat
                // Doubtful words in hand wait for the computer no longer than they would have had they come at once.
                val help = if (isPhoneDone && doubtful != null) withTimeoutOrNull(doubtfulWaitMs) { helps.receive() }
                    ?: Help.Computer(null, ComputerOutOfTime())
                else helps.receive()
                when (help) {
                    is Help.Computer -> {
                        error = help.error
                        trace = trace.copy(computer = help.error?.let(::causeOf) ?: if (help.written == null) "no_words" else "heard")
                        val written = help.written
                        if (written != null) {
                            if (!written.isUnsure) found = written else unsureComputer = written
                        }
                    }
                    is Help.Phone -> {
                        found = help.written
                        isPhoneDone = true
                    }
                }
            }
            coroutineContext.cancelChildren()
            found
        }
        if (good != null) return good
        val failure = error
        val best = doubtful
        // Very low confidence while a language is missing: likely that language's sound-alikes, never his words.
        val isSoundAlike = trace.missing.isNotEmpty() && (best?.confidence ?: 1f) < SOUND_ALIKE
        val phoneFallback = best?.takeUnless { isSoundAlike }?.let { Dictation.Written(it.text, isUnsure = true) }
        val computerFallback = unsureComputer
        val isMildPhone = (best?.confidence ?: 1f) >= SOUND_ALIKE
        if (phoneFallback != null && computerFallback != null) {
            return if (!isMildPhone || wordCount(computerFallback.text) > wordCount(phoneFallback.text)) {
                computerFallback
            } else {
                phoneFallback
            }
        }
        if (computerFallback != null) return computerFallback
        if (phoneFallback != null) return phoneFallback
        // The computer only stood in for the phone's missing model: that is what he waits for, and what the line says.
        if (trace.missing.isNotEmpty() && trace.computer in PASSING) throw LocalDictationError.ModelUnavailable
        if (failure != null) throw DictationHostFailure(failure)
        if (computer == null || isSoundAlike) {
            if (trace.missing.isNotEmpty()) throw LocalDictationError.ModelUnavailable
            if (trace.phone != "no_words") throw LocalDictationError.TranscriptionFailed
        }
        return Dictation.Written("")
    }

    /** The phone's sure words, or good ones of the computer's once the phone has had its time alone; null for neither. */
    private suspend fun firstOf(
        computer: Deferred<Help.Computer>?, aloneMs: Long, phone: suspend () -> Dictation.Written?,
    ): Dictation.Written? {
        if (computer == null) return phone()
        return coroutineScope {
            val first = Channel<Dictation.Written?>(Channel.UNLIMITED)
            launch { first.send(phone()) }
            launch {
                delay(aloneMs)
                computer.await().written?.takeUnless { it.isUnsure }?.let { first.send(it) }
            }
            first.receive().also { coroutineContext.cancelChildren() }
        }
    }

    private fun note(
        phone: String, languages: List<String> = trace.languages, missing: List<String> = trace.missing,
    ) {
        // Doubtful words say more than another language's failure, and a missing model more than no words.
        val kept = trace.phone == "doubtful" || (trace.phone == "model_missing" && phone != "doubtful")
        trace = trace.copy(phone = if (kept) trace.phone else phone, languages = languages, missing = missing)
    }

    private suspend fun asked(computer: suspend () -> Dictation.Written, waitMs: Long): Help.Computer = try {
        Help.Computer(withTimeout(waitMs) { computer() }.takeIf { it.text.isNotBlank() }, null)
    } catch (_: TimeoutCancellationException) {
        Help.Computer(null, ComputerOutOfTime())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Help.Computer(null, e)
    }

    private companion object {
        const val SOUND_ALIKE = 0.5f
        val PASSING = setOf("timed_out", "unreachable", "not_ready")

        fun wordCount(text: String): Int = text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }

        fun causeOf(error: Throwable): String = when (error) {
            is LifeError.NotPaired -> "not_paired"
            is ComputerOutOfTime, is SocketTimeoutException -> "timed_out"
            is DictationServerError -> when {
                error.code == "identity_busy" -> "not_ready"
                error.code == "transcription_off" -> "off"
                error.status < 500 -> "refused"
                else -> "failed"
            }
            is IOException -> "unreachable"
            else -> "failed"
        }
    }
}
