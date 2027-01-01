package com.ericedouard.life.dictation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Bundle
import android.os.Handler
import android.os.LocaleList
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.inputmethod.InputMethodManager
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

// A cancelled dispatcher handoff can discard the result after the microphone has already opened.
internal suspend fun openDictation(open: suspend () -> DictationRun): DictationRun {
    var pending: DictationRun? = null
    try {
        return withContext(Dispatchers.IO) { open().also { pending = it } }
    } catch (cancelled: CancellationException) {
        withContext(NonCancellable) { runCatching { pending?.finish?.invoke() } }
        throw cancelled
    }
}

/**
 * Captures 16 kHz mono Int16 PCM once through `AudioRecord`, persists it progressively to [DictationRecoveryStore],
 * and encodes to Ogg Opus on `finish()`. Never opens a second microphone.
 */
class DictationCapture(
    private val context: Context,
    private val recoveryStore: DictationRecoveryStore,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** True while the phone microphone is actively capturing dictation audio. */
    val isRecording: Boolean get() = open != null
    @Volatile private var open: AudioRecord? = null

    fun isPermissionRefused(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    suspend fun begin(target: String, onEnded: () -> Unit, keepRecovery: Boolean = true): DictationRun = openDictation {
        if (isPermissionRefused()) throw DictationStartException(DictationStartFailure.Refused)

        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuf <= 0) throw DictationStartException(DictationStartFailure.NotStarted)

        val startedMs = nowMs()
        val startedTick = android.os.SystemClock.elapsedRealtime()
        fun elapsed() = android.os.SystemClock.elapsedRealtime() - startedTick

        val bufferSize = maxOf(minBuf * 2, READ_BYTES * 4)
        val record = openAudioRecord(bufferSize) ?: throw DictationStartException(DictationStartFailure.Busy)
        val started: DictationRecoveryStore.Started?
        val fileOut: FileOutputStream?
        if (keepRecovery) {
            try {
                started = recoveryStore.begin(target = target, createdAtMs = startedMs)
                fileOut = FileOutputStream(started.pcmFile, true)
            } catch (failure: Throwable) {
                record.release()
                throw failure
            }
        } else {
            started = null
            fileOut = null
        }
        val pcmBuffer = ByteArrayOutputStream()
        val latestRms = AtomicReference(0f)
        val running = AtomicBoolean(true)
        val awake = context.getSystemService(android.os.PowerManager::class.java)
            ?.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "life:dictation")
        val reader = Thread({
            val chunk = ByteArray(READ_BYTES)
            try {
                while (running.get()) {
                    if (elapsed() >= MAX_RECORDING_MS) break
                    val read = try {
                        record.read(chunk, 0, chunk.size)
                    } catch (_: IllegalStateException) {
                        break
                    }
                    if (read > 0) {
                        latestRms.set(rmsOf(chunk, read))
                        synchronized(pcmBuffer) { pcmBuffer.write(chunk, 0, read) }
                        if (started != null && fileOut != null) {
                            recoveryStore.writePcm(started.recording.id) { fileOut.write(chunk, 0, read) }
                        }
                    } else if (read < 0) break
                }
            } finally {
                val endedByReader = running.getAndSet(false)
                runCatching { awake?.release() }
                if (started != null && fileOut != null) {
                    recoveryStore.writePcm(started.recording.id) { fileOut.use { it.flush(); it.fd.sync() } }
                }
                if (endedByReader) onEnded()
            }
        }, "life-dictation-pcm")
        val audioManager = context.getSystemService(AudioManager::class.java)
        val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener {}
            .build()
        var focusRequested = false
        try {
            if (audioManager != null) {
                audioManager.requestAudioFocus(focusRequest)
                focusRequested = true
            }
            currentCoroutineContext().ensureActive()
            awake?.acquire(MAX_RECORDING_MS + 15_000L)
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                throw DictationStartException(DictationStartFailure.Busy)
            }
            open = record
            reader.start()
        } catch (e: Throwable) {
            if (open === record) open = null
            running.set(false)
            runCatching { awake?.release() }
            runCatching { fileOut?.close() }
            runCatching { record.release() }
            if (focusRequested) runCatching { audioManager?.abandonAudioFocusRequest(focusRequest) }
            if (started != null && started.pcmFile.length() == 0L) recoveryStore.delete(started.recording.id)
            if (e is DictationStartException) throw e
            throw DictationStartException(DictationStartFailure.NotStarted)
        }

        DictationRun(
            level = { latestRms.get() },
            audioSoFar = {
                val snapshot = synchronized(pcmBuffer) { pcmBuffer.toByteArray() }
                snapshot.takeIf { it.isNotEmpty() }?.let { runCatching { MediaCodecOpusEncoder.encode(it) }.getOrNull() }
            },
            recoveryId = started?.recording?.id,
            finish = {
                withContext(Dispatchers.IO + NonCancellable) {
                    try {
                        // Stop -> join reader -> release so the reader thread never calls read() on a released AudioRecord.
                        running.set(false)
                        // A recording begun meanwhile in another field stays open.
                        if (open === record) open = null
                        runCatching { record.stop() }
                        runCatching { reader.join(1_500L) }
                        if (started != null && reader.isAlive) recoveryStore.markIncomplete(started.recording.id)
                        runCatching { record.release() }
                    } finally {
                        if (focusRequested) runCatching { audioManager?.abandonAudioFocusRequest(focusRequest) }
                    }
                    val pcm = synchronized(pcmBuffer) { pcmBuffer.toByteArray() }
                    if (pcm.isEmpty()) ByteArray(0) else MediaCodecOpusEncoder.encode(pcm)
                }
            },
        )
    }

    @SuppressLint("MissingPermission")
    private fun openAudioRecord(bufferSize: Int): AudioRecord? {
        for (source in listOf(MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)) {
            val candidate = runCatching {
                AudioRecord(source, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferSize)
            }.getOrNull() ?: continue
            if (candidate.state == AudioRecord.STATE_INITIALIZED) return candidate
            runCatching { candidate.release() }
        }
        return null
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        private const val READ_BYTES = 1_280 // 40 ms of 16 kHz mono Int16 PCM
        private const val MAX_RECORDING_MS = 10L * 60_000L

        /** True when `bytes` starts with RFC 3533 `OggS` magic rather than raw PCM recovery bytes. */
        internal fun isOggAudio(bytes: ByteArray): Boolean =
            bytes.size >= 4 &&
                bytes[0] == 'O'.code.toByte() &&
                bytes[1] == 'g'.code.toByte() &&
                bytes[2] == 'g'.code.toByte() &&
                bytes[3] == 'S'.code.toByte()

        internal fun rmsOf(pcm: ByteArray, length: Int): Float {
            val samples = length / 2
            if (samples <= 0) return 0f
            var sum = 0.0
            var i = 0
            while (i + 1 < length) {
                val sample = ((pcm[i + 1].toInt() shl 8) or (pcm[i].toInt() and 0xff)).toShort() / 32768.0
                sum += sample * sample
                i += 2
            }
            return sqrt(sum / samples).toFloat()
        }
    }
}

/**
 * Strictly on-device speech recognizer feeding from already-captured PCM (`EXTRA_AUDIO_SOURCE`, API 33+).
 * Never calls `createSpeechRecognizer` (network) or `EXTRA_PREFER_OFFLINE`. `PhoneThenComputer` decides when the paired
 * computer hears it too (`POST /dictation/composer`).
 */
object OnDeviceSpeech {
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

    fun isAvailable(context: Context): Boolean =
        runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)

    /** The languages he may speak, by tag: the phone's own first, then its other ones and his keyboards'. */
    fun languages(context: Context): List<String> {
        val listed = LocaleList.getDefault().let { list -> (0 until list.size()).map { list[it].toLanguageTag() } }
        val typed = runCatching {
            context.getSystemService(InputMethodManager::class.java)
                .getEnabledInputMethodSubtypeList(null, true).map { it.languageTag }
        }.getOrDefault(emptyList())
        return spokenLanguages(listed, typed)
    }

    internal fun spokenLanguages(listed: List<String>, typed: List<String>): List<String> {
        fun String.code() = substringBefore('-').lowercase()
        val all = listed.distinctBy { it.code() }
        return (all.take(LISTED_FIRST) + typed + all.drop(LISTED_FIRST))
            .filter { it.isNotBlank() }.distinctBy { it.code() }.take(MOST_LANGUAGES)
    }

    private const val LISTED_FIRST = 3
    private const val MOST_LANGUAGES = 4
    private val fetched = mutableSetOf<String>()

    /** Asks Android for a language's speech model, once each while the app runs: it may ask him first. */
    fun fetchModel(context: Context, language: String) {
        mainHandler.post {
            if (!fetched.add(language)) return@post
            runCatching {
                val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                recognizer.triggerModelDownload(
                    Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language),
                )
                // The request is handed over asynchronously: destroyed at once, it may never leave.
                mainHandler.postDelayed({ runCatching { recognizer.destroy() } }, 10_000L)
            }
        }
    }

    private fun hearingOf(error: Int): PhoneHearing = when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> PhoneHearing.ModelMissing
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> PhoneHearing.Unsupported
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> PhoneHearing.NoWords
        else -> PhoneHearing.Failed
    }

    suspend fun hear(context: Context, pcm: ByteArray, language: String): PhoneHearing {
        if (pcm.isEmpty()) return PhoneHearing.NoWords
        if (!isAvailable(context)) return PhoneHearing.Unsupported
        val pipe = runCatching { ParcelFileDescriptor.createPipe() }.getOrNull() ?: return PhoneHearing.Failed
        val (readEnd, writeEnd) = pipe
        Thread({
            runCatching {
                ParcelFileDescriptor.AutoCloseOutputStream(writeEnd).use { it.write(pcm) }
            }
        }, "life-ondevice-pcm").start()

        return suspendCancellableCoroutine { cont ->
            mainHandler.post {
                val recognizer = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrNull()
                if (recognizer == null) {
                    runCatching { readEnd.close() }
                    if (cont.isActive) cont.resume(PhoneHearing.Failed)
                    return@post
                }
                var done = false
                fun finish(value: PhoneHearing) {
                    if (done) return
                    done = true
                    runCatching { recognizer.destroy() }
                    runCatching { readEnd.close() }
                    if (cont.isActive) cont.resume(value)
                }
                cont.invokeOnCancellation { mainHandler.post { finish(PhoneHearing.Failed) } }
                recognizer.setRecognitionListener(object : RecognitionListener {
                    private val segments = mutableListOf<String>()
                    private var minConfidence: Float? = null
                    private var sawAnyConfidence = true

                    private fun record(results: Bundle?) {
                        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()?.trim().orEmpty()
                        if (text.isNotEmpty()) segments += text
                        val score = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)?.firstOrNull()
                        if (score == null) {
                            sawAnyConfidence = false
                        } else {
                            minConfidence = minConfidence?.let { minOf(it, score) } ?: score
                        }
                    }

                    private fun finishAccumulated() {
                        val text = segments.joinToString(" ").trim()
                        val unsure = text.isEmpty() || !sawAnyConfidence || (minConfidence ?: 0f) < 0.8f
                        finish(if (text.isEmpty()) PhoneHearing.NoWords else PhoneHearing.Words(text, unsure, minConfidence))
                    }

                    override fun onSegmentResults(segmentResults: Bundle) {
                        record(segmentResults)
                    }

                    override fun onEndOfSegmentedSession() {
                        finishAccumulated()
                    }

                    override fun onResults(results: Bundle?) {
                        record(results)
                        finishAccumulated()
                    }
                    override fun onError(error: Int) = if (segments.isNotEmpty()) finishAccumulated() else finish(hearingOf(error))
                    override fun onReadyForSpeech(params: Bundle?) = Unit
                    override fun onBeginningOfSpeech() = Unit
                    override fun onRmsChanged(rmsdB: Float) = Unit
                    override fun onBufferReceived(buffer: ByteArray?) = Unit
                    override fun onEndOfSpeech() = Unit
                    override fun onPartialResults(partialResults: Bundle?) = Unit
                    override fun onEvent(eventType: Int, params: Bundle?) = Unit
                })
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, readEnd)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, DictationCapture.SAMPLE_RATE)
                    putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
                }
                runCatching { recognizer.startListening(intent) }.onFailure { finish(PhoneHearing.Failed) }
            }
        }
    }
}
