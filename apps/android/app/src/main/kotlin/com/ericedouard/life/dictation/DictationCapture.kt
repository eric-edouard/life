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
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.PlaybackQuiet
import com.ericedouard.life.voice.QuietRangeEntry
import com.ericedouard.life.voice.QuietRangeOutbox
import com.ericedouard.life.voice.quietSpans
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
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

/** One microphone run. A delayed finish leaves the last durable reservation for the uploader. */
internal class DictationQuiet(
    private val outbox: QuietRangeOutbox,
    private val pairing: String,
    private val session: String,
    private val startWall: Long,
    private val now: () -> Long,
    private val elapsed: () -> Long,
) {
    private val id = "dictation-${UUID.randomUUID()}"
    @Volatile private var stopAt = PlaybackQuiet.RESERVE_MS - PlaybackQuiet.PADDING_MS
    val expired get() = elapsed() >= stopAt

    suspend fun mark(finalized: Boolean): Boolean {
        val tick = elapsed()
        if (tick > stopAt) return false
        val spans = quietSpans(startWall, tick, now(), finalized)
        val span = spans.first()
        val saved = outbox.save(QuietRangeEntry(id, pairing, span.startMs, span.endMs,
            finalized, session, QuietRangeEntry.SOURCE_DICTATION), spans.getOrNull(1))
        if (saved && !finalized) stopAt = tick + PlaybackQuiet.RESERVE_MS - PlaybackQuiet.PADDING_MS
        return saved
    }

    suspend fun renew(sleep: suspend (Long) -> Unit = { delay(it) }): Boolean {
        if (mark(false)) return true
        sleep(5_000L)
        return mark(false)
    }
}

/**
 * Captures 16 kHz mono Int16 PCM once through `AudioRecord`, persists it progressively to [DictationRecoveryStore],
 * reserves a `source = "dictation"` span in [QuietRangeOutbox] BEFORE recording (A074/C60), and encodes to Ogg Opus on
 * `finish()`. Never opens a second microphone.
 */
class DictationCapture(
    private val context: Context,
    private val recoveryStore: DictationRecoveryStore,
    private val quietOutbox: QuietRangeOutbox,
    private val voicePairingId: () -> String?,
    private val scope: CoroutineScope,
    private val sessionId: String = FileQuietRangeOutbox.PROCESS_SESSION_ID,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** True while the phone microphone is actively capturing dictation audio. */
    @Volatile var isRecording: Boolean = false
        private set

    fun isPermissionRefused(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    suspend fun begin(target: String, onEnded: () -> Unit): DictationRun = openDictation {
        if (isPermissionRefused()) throw DictationStartException(DictationStartFailure.Refused)

        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuf <= 0) throw DictationStartException(DictationStartFailure.NotStarted)

        val startedMs = nowMs()
        val startedTick = android.os.SystemClock.elapsedRealtime()
        fun elapsed() = android.os.SystemClock.elapsedRealtime() - startedTick
        val quiet = voicePairingId()?.let { DictationQuiet(quietOutbox, it, sessionId, startedMs, nowMs, ::elapsed) }
        if (quiet?.mark(false) == false) throw DictationStartException(DictationStartFailure.NotStarted)

        val bufferSize = maxOf(minBuf * 2, READ_BYTES * 4)
        val record = openAudioRecord(bufferSize) ?: run {
            quiet?.mark(finalized = true)
            throw DictationStartException(DictationStartFailure.Busy)
        }
        val started: DictationRecoveryStore.Started
        val fileOut: FileOutputStream
        try {
            started = recoveryStore.begin(target = target, createdAtMs = startedMs)
            fileOut = FileOutputStream(started.pcmFile, true)
        } catch (failure: Throwable) {
            record.release()
            throw failure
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
                    if (elapsed() >= MAX_RECORDING_MS || quiet?.expired == true) break
                    val read = try {
                        record.read(chunk, 0, chunk.size)
                    } catch (_: IllegalStateException) {
                        break
                    }
                    if (read > 0) {
                        latestRms.set(rmsOf(chunk, read))
                        synchronized(pcmBuffer) { pcmBuffer.write(chunk, 0, read) }
                        recoveryStore.writePcm(started.recording.id) { fileOut.write(chunk, 0, read) }
                    } else if (read < 0) break
                }
            } finally {
                val endedByReader = running.getAndSet(false)
                runCatching { awake?.release() }
                recoveryStore.writePcm(started.recording.id) { fileOut.use { it.flush(); it.fd.sync() } }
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
        var renewJob: Job? = null
        try {
            if (audioManager != null) {
                audioManager.requestAudioFocus(focusRequest)
                focusRequested = true
            }
            currentCoroutineContext().ensureActive()
            awake?.acquire(MAX_RECORDING_MS + PlaybackQuiet.REFRESH_MS)
            if (quiet?.expired == true) throw DictationStartException(DictationStartFailure.NotStarted)
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                throw DictationStartException(DictationStartFailure.Busy)
            }
            isRecording = true
            reader.start()
            if (quiet != null) {
                renewJob = scope.launch {
                    while (running.get()) {
                        delay(PlaybackQuiet.REFRESH_MS)
                        if (!running.get() || elapsed() >= MAX_RECORDING_MS) break
                        if (!quiet.renew()) {
                            if (running.compareAndSet(true, false)) onEnded()
                            break
                        }
                    }
                }
            }
        } catch (e: Throwable) {
            isRecording = false
            running.set(false)
            renewJob?.cancel()
            runCatching { awake?.release() }
            runCatching { fileOut.close() }
            runCatching { record.release() }
            if (focusRequested) runCatching { audioManager?.abandonAudioFocusRequest(focusRequest) }
            if (started.pcmFile.length() == 0L) recoveryStore.delete(started.recording.id)
            quiet?.mark(finalized = true)
            if (e is DictationStartException) throw e
            throw DictationStartException(DictationStartFailure.NotStarted)
        }

        DictationRun(
            level = { latestRms.get() },
            audioSoFar = {
                val snapshot = synchronized(pcmBuffer) { pcmBuffer.toByteArray() }
                snapshot.takeIf { it.isNotEmpty() }?.let { runCatching { MediaCodecOpusEncoder.encode(it) }.getOrNull() }
            },
            recoveryId = started.recording.id,
            finish = {
                withContext(Dispatchers.IO + NonCancellable) {
                    try {
                        // Stop -> join reader -> release so the reader thread never calls read() on a released AudioRecord.
                        running.set(false)
                        isRecording = false
                        renewJob?.cancelAndJoin()
                        runCatching { record.stop() }
                        runCatching { reader.join(1_500L) }
                        if (reader.isAlive) recoveryStore.markIncomplete(started.recording.id)
                        runCatching { record.release() }
                        quiet?.mark(finalized = true)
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
 * Never calls `createSpeechRecognizer` (network) or `EXTRA_PREFER_OFFLINE`. Returns `null` when unavailable so the
 * caller seamlessly falls back to the paired computer (`POST /dictation/composer`).
 */
object OnDeviceSpeech {
    private val mainHandler = Handler(Looper.getMainLooper())

    fun isAvailable(context: Context): Boolean =
        runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)

    suspend fun transcribePcm(context: Context, pcm: ByteArray): Dictation.Written? {
        if (pcm.isEmpty() || !isAvailable(context)) return null
        val pipe = runCatching { ParcelFileDescriptor.createPipe() }.getOrNull() ?: return null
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
                    if (cont.isActive) cont.resume(null)
                    return@post
                }
                var done = false
                fun finish(value: Dictation.Written?) {
                    if (done) return
                    done = true
                    runCatching { recognizer.destroy() }
                    runCatching { readEnd.close() }
                    if (cont.isActive) cont.resume(value)
                }
                cont.invokeOnCancellation { mainHandler.post { finish(null) } }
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
                        finish(if (text.isEmpty()) null else Dictation.Written(text, isUnsure = unsure, isFromHost = false))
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
                    override fun onError(error: Int) = if (segments.isNotEmpty()) finishAccumulated() else finish(null)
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
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, readEnd)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                    putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, DictationCapture.SAMPLE_RATE)
                    putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
                }
                runCatching { recognizer.startListening(intent) }.onFailure { finish(null) }
            }
        }
    }
}
