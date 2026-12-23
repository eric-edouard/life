package com.ericedouard.life.dictation

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.edit
import com.ericedouard.life.dictation.PhoneSpeechError.Why
import java.io.FileInputStream
import java.io.IOException
import java.util.Locale
import kotlin.concurrent.thread
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Android's on-device recognizer, and never the ordinary one, which may send his voice to its maker. It hears a finished
 * recording, handed over as a pipe. Android lets a recognizer that can't read one open the microphone itself: that is seen
 * within moments, stopped, and one that did it twice isn't used again until its system changes (`OnlyLive`). All on the main thread.
 */
class PhoneRecognizer(private val context: Context, private val prefs: SharedPreferences) {
    /** His language and the recognizer's name for it, once it was found on the phone. */
    private var known: Pair<Locale, String>? = null

    /** Throws `PhoneSpeechError` when this phone can't write his language by itself. Nothing is downloaded. */
    suspend fun check() {
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) throw PhoneSpeechError(Why.NoRecognizer)
        if (isOnlyLive) throw PhoneSpeechError(Why.OnlyLive)
        language()
    }

    private val isOnlyLive get() = OnlyLive.isKnown(prefs.getString(ONLY_LIVE, null), Build.FINGERPRINT)

    suspend fun hear(recording: Recording): Heard {
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) throw PhoneSpeechError(Why.NoRecognizer)
        if (isOnlyLive) throw PhoneSpeechError(Why.OnlyLive)
        if (recording.pcm.isEmpty()) return Heard("")
        val language = language()
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        val microphones = PhoneMicrophone.openNow(context)
        val pipe = try {
            Pipe(recording.pcm)
        } catch (_: IOException) {
            recognizer.destroy()
            throw PhoneSpeechError(Why.Failed)
        }
        val listener = Listener()
        try {
            recognizer.setRecognitionListener(listener)
            recognizer.startListening(
                intent(language).putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe.given)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16_000)
                    // Until the recording's end, through his pauses.
                    .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
                    .putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY),
            )
            return words(listener, pipe, LiveWatch(microphones)).also {
                // It read this one: a microphone seen before was another app's.
                if (pipe.read > 0 && prefs.contains(ONLY_LIVE)) prefs.edit { remove(ONLY_LIVE) }
            }
        } catch (e: PhoneSpeechError) {
            // Its languages may have changed since.
            known = null
            if (e.why != Why.OnlyLive) throw e
            recognizer.cancel()
            recognizer.destroy()
            throw PhoneSpeechError(whoseMicrophone(recording, microphones))
        } finally {
            recognizer.cancel()
            recognizer.destroy()
            pipe.close()
        }
    }

    /** Life let go of the recognizer: a microphone that goes off with it was its own. One that stays on may be another app's. */
    private suspend fun whoseMicrophone(recording: Recording, before: Int): Why {
        val isOff = withTimeoutOrNull(GOES_OFF_MILLIS) {
            while (!PhoneMicrophone.isOpen && PhoneMicrophone.openNow(context) > before) delay(LOOK_EVERY)
        } != null
        if (PhoneMicrophone.isOpen) return Why.Failed
        if (!isOff) return Why.StillListening
        prefs.edit { putString(ONLY_LIVE, OnlyLive.after(prefs.getString(ONLY_LIVE, null), Build.FINGERPRINT, recording.pcm.contentHashCode())) }
        return Why.OnlyLive
    }

    private suspend fun words(listener: Listener, pipe: Pipe, watch: LiveWatch): Heard {
        var movedAt = SystemClock.elapsedRealtime()
        var seen = -1L
        while (true) {
            withTimeoutOrNull(LOOK_EVERY) { listener.done.await() }?.let { heard ->
                // Ended at a pause with most of the recording unread: never half of what he said as if it were all.
                if (!pipe.isReadToTheEnd) throw PhoneSpeechError(Why.Failed)
                return heard
            }
            if (watch.look(pipe.read, PhoneMicrophone.openNow(context), PhoneMicrophone.isOpen)) throw PhoneSpeechError(Why.OnlyLive)
            val moves = pipe.read + listener.heardSince
            val now = SystemClock.elapsedRealtime()
            if (moves != seen) {
                seen = moves
                movedAt = now
            } else if (now - movedAt > SILENT_MILLIS) throw PhoneSpeechError(Why.Silent)
        }
    }

    /** The phone's own language, as its recognizer names it. */
    private suspend fun language(): String {
        val his = context.resources.configuration.locales[0]
        known?.let { (language, name) -> if (language == his) return name }
        val support = withTimeoutOrNull(SUPPORT_MILLIS) { support(his) } ?: return his.toLanguageTag()
        return DictationLanguage.pick(his, support.installedOnDeviceLanguages, support.supportedOnDeviceLanguages + support.pendingOnDeviceLanguages)
            .also { known = his to it }
    }

    /** Null when the recognizer can't say: then only trying tells. */
    private suspend fun support(language: Locale): RecognitionSupport? {
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        try {
            return suspendCancellableCoroutine { waiting ->
                recognizer.checkRecognitionSupport(
                    intent(language.toLanguageTag()), context.mainExecutor,
                    object : RecognitionSupportCallback {
                        override fun onSupportResult(support: RecognitionSupport) {
                            if (waiting.isActive) waiting.resume(support)
                        }

                        override fun onError(error: Int) {
                            if (waiting.isActive) waiting.resume(null)
                        }
                    },
                )
            }
        } finally {
            recognizer.destroy()
        }
    }

    private fun intent(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)

    private companion object {
        /** What `OnlyLive` keeps. */
        const val ONLY_LIVE = "dictationOnlyLive"
        const val LOOK_EVERY = 100L
        const val SILENT_MILLIS = 15_000L
        const val GOES_OFF_MILLIS = 2_000L
        const val SUPPORT_MILLIS = 5_000L
    }
}

/** Which of the recognizer's languages is his. */
internal object DictationLanguage {
    /** `his` or the same language of another country, among those on the phone (`here`). Throws `PhoneSpeechError`: `known` ones
     * could be put there, by him alone. */
    fun pick(his: Locale, here: List<String>, known: List<String>): String {
        fun among(tags: List<String>): String? {
            val same = tags.filter { Locale.forLanguageTag(it).language == his.language }
            return same.firstOrNull { it.equals(his.toLanguageTag(), ignoreCase = true) }
                ?: same.firstOrNull { Locale.forLanguageTag(it).country == his.country } ?: same.firstOrNull()
        }
        // It lists none: some recognizers say nothing of theirs.
        if (here.isEmpty() && known.isEmpty()) return his.toLanguageTag()
        return among(here) ?: throw PhoneSpeechError(if (among(known) != null) Why.LanguageMissing else Why.NoLanguage)
    }
}

/** What the recognizer says, gathered: its segments, or one result. */
private class Listener : RecognitionListener {
    val done = CompletableDeferred<Heard>()
    var heardSince = 0L
        private set
    private val segments = mutableListOf<Heard>()

    override fun onSegmentResults(results: Bundle) {
        heardSince++
        heardIn(results)?.let(segments::add)
    }

    override fun onEndOfSegmentedSession() = finish()

    override fun onResults(results: Bundle?) {
        results?.let(::heardIn)?.let(segments::add)
        finish()
    }

    override fun onError(error: Int) {
        val why = when (error) {
            // Nothing said, or nothing more.
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> return finish()
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> Why.NoLanguage
            SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> Why.LanguageMissing
            else -> Why.Failed
        }
        done.completeExceptionally(PhoneSpeechError(why))
    }

    override fun onPartialResults(partialResults: Bundle?) {
        heardSince++
    }

    override fun onRmsChanged(rmsdB: Float) = Unit
    override fun onReadyForSpeech(params: Bundle?) = Unit
    override fun onBeginningOfSpeech() = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit

    private fun finish() {
        done.complete(Heard.of(segments))
    }

    private fun heardIn(results: Bundle): Heard? {
        val text = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
        // -1 where it doesn't say; some say 0 for the same.
        val confidence = results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)?.firstOrNull()?.takeIf { it > 0 }
        return if (text.isEmpty()) null else Heard(text, confidence)
    }
}

/** The recording as a stream the recognizer reads, and how much of it was. */
private class Pipe(private val pcm: ByteArray) {
    /** The recognizer's end. */
    val given: ParcelFileDescriptor
    /** The same end, kept only to see how much waits unread. */
    private val watched: FileInputStream
    private val into: ParcelFileDescriptor
    @Volatile private var written = 0L
    @Volatile private var isClosed = false

    init {
        val (from, to) = ParcelFileDescriptor.createPipe()
        given = from
        watched = ParcelFileDescriptor.AutoCloseInputStream(from.dup())
        into = to
        thread(name = "dictation-pipe") {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(into).use {
                    for (at in pcm.indices step PIECE) {
                        if (isClosed) break
                        val size = minOf(PIECE, pcm.size - at)
                        it.write(pcm, at, size)
                        written += size
                    }
                }
            } catch (_: IOException) {
                // The recognizer let go of it: what was read says how far it got.
            }
        }
    }

    val read: Long get() = (written - waiting).coerceAtLeast(0)
    val isReadToTheEnd get() = written == pcm.size.toLong() && waiting < HALF_A_SECOND

    private val waiting get() = try {
        watched.available().toLong()
    } catch (_: IOException) {
        0L
    }

    /** Ends the writing too: with both reading ends gone, a write fails. */
    fun close() {
        isClosed = true
        runCatching { watched.close() }
        runCatching { given.close() }
    }

    private companion object {
        const val PIECE = 4_096
        const val HALF_A_SECOND = 16_000
    }
}
