package com.ericedouard.life.dictation

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.withTimeoutOrNull

/** What the phone's recognizer wrote, and how sure it is (0 to 1; null when it doesn't say). */
data class Heard(val text: String, val confidence: Float? = null)

/** The paired computer's ear: `pairing` is the only one whose recordings it may hear. */
class ComputerEar(val pairing: DictationPairing, val words: suspend (Recording) -> String)

/**
 * Dictation on the phone with the paired computer behind it, the iPhone's `AppleThenHost`: the recording goes once to his own
 * computer, only when the phone could not hear it: it failed, heard nothing in a second or more, or doubts its words
 * (spoken in another language than the phone's). With no computer the phone's own result or error stands.
 */
class PhoneThenComputer(
    private val phone: suspend (Recording) -> Heard,
    private val computer: ComputerEar?,
    /** Under the field's own bound (`Dictation`), so a slow computer is said to be one. */
    private val waits: Duration = 90.seconds,
    /** How long doubtful words wait for better ones. */
    private val doubtfulWaits: Duration = 15.seconds,
) {
    suspend fun words(recording: Recording): String {
        // One made while paired with another computer is the phone's alone.
        val ear = computer?.takeIf { it.pairing == recording.pairing }
        val heard = try {
            phone(recording)
        } catch (e: PhoneSpeechError) {
            if (ear == null || recording.pcm.isEmpty()) throw e
            return ask(ear, recording, e)
        }
        if (ear == null) return heard.text
        if (heard.text.isBlank()) return if (recording.pcm.size < ONE_SECOND) heard.text else ask(ear, recording, null)
        if (heard.confidence == null || heard.confidence >= DOUBTFUL_BELOW) return heard.text
        return try {
            withTimeoutOrNull(doubtfulWaits) { ear.words(recording) }?.ifBlank { null } ?: heard.text
        } catch (_: ComputerSpeechError) {
            heard.text
        }
    }

    private suspend fun ask(ear: ComputerEar, recording: Recording, phoneError: PhoneSpeechError?): String = try {
        withTimeoutOrNull(waits) { ear.words(recording) } ?: throw ComputerSpeechError.NotReached()
    } catch (e: ComputerSpeechError) {
        // A computer with no speech service of its own says less than the phone's error does.
        throw if (phoneError != null && e.isBusy) phoneError else ComputerAskedError(e)
    }

    private companion object {
        /** In the wrong language a recognizer writes sound-alikes at 0.2 to 0.45, and clear speech above 0.9: measured on
         * the iPhone's.
         * shortcut: not measured on Android's, move it once a real phone shows its scores. */
        const val DOUBTFUL_BELOW = 0.5f
        /** An accidental tap asks nothing: one second of 16 kHz 16-bit sound. */
        const val ONE_SECOND = 32_000
    }
}
