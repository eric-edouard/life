package com.ericedouard.life.dictation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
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
import com.ericedouard.life.voice.QuietRangeEntry
import com.ericedouard.life.voice.QuietRangeOutbox
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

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
    private val sessionId: String = FileQuietRangeOutbox.PROCESS_SESSION_ID,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    fun isPermissionRefused(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    suspend fun begin(target: String, onEnded: () -> Unit): DictationRun = withContext(Dispatchers.IO) {
        if (isPermissionRefused()) throw DictationStartException(DictationStartFailure.Refused)

        val startedMs = nowMs()
        val quietId = "dictation-${UUID.randomUUID()}"
        val pairing = voicePairingId()
        if (pairing != null) {
            // Reserve 30 s locally before AudioRecord opens so pendant uploads wait for dictation coverage.
            quietOutbox.save(
                QuietRangeEntry(
                    id = quietId,
                    pairingId = pairing,
                    startMs = (startedMs - PAD_BEFORE_MS).coerceAtLeast(0L),
                    endMs = startedMs + RESERVE_MS,
                    finalized = false,
                    sessionId = sessionId,
                    source = QuietRangeEntry.SOURCE_DICTATION,
                ),
            )
        }

        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuf <= 0) throw DictationStartException(DictationStartFailure.NotStarted)
        val bufferSize = maxOf(minBuf * 2, READ_BYTES * 4)
        val record = openAudioRecord(bufferSize) ?: run {
            if (pairing != null) finalizeQuiet(quietId, pairing, startedMs)
            throw DictationStartException(DictationStartFailure.Busy)
        }
        val started = recoveryStore.begin(target = target, createdAtMs = startedMs)
        val pcmBuffer = ByteArrayOutputStream()
        val latestRms = AtomicReference(0f)
        val running = AtomicBoolean(true)
        val fileOut = FileOutputStream(started.pcmFile, true)
        val reader = Thread({
            val chunk = ByteArray(READ_BYTES)
            try {
                while (running.get()) {
                    val read = record.read(chunk, 0, chunk.size)
                    if (read > 0) {
                        latestRms.set(rmsOf(chunk, read))
                        synchronized(pcmBuffer) { pcmBuffer.write(chunk, 0, read) }
                        runCatching { fileOut.write(chunk, 0, read) }
                    } else if (read < 0) {
                        onEnded()
                        break
                    }
                }
            } finally {
                runCatching { fileOut.flush(); fileOut.fd.sync(); fileOut.close() }
            }
        }, "life-dictation-pcm")
        try {
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                throw DictationStartException(DictationStartFailure.Busy)
            }
            reader.start()
        } catch (e: Throwable) {
            running.set(false)
            runCatching { fileOut.close() }
            runCatching { record.release() }
            recoveryStore.delete(started.recording.id)
            if (pairing != null) finalizeQuiet(quietId, pairing, startedMs)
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
                withContext(Dispatchers.IO) {
                    running.set(false)
                    runCatching { record.stop() }
                    runCatching { record.release() }
                    runCatching { reader.join(1_500L) }
                    if (pairing != null) finalizeQuiet(quietId, pairing, startedMs)
                    val pcm = synchronized(pcmBuffer) { pcmBuffer.toByteArray() }
                    if (pcm.isEmpty()) ByteArray(0) else MediaCodecOpusEncoder.encode(pcm)
                }
            },
        )
    }

    private suspend fun finalizeQuiet(id: String, pairing: String, startedMs: Long) {
        val endedMs = nowMs()
        quietOutbox.save(
            QuietRangeEntry(
                id = id,
                pairingId = pairing,
                startMs = (startedMs - PAD_BEFORE_MS).coerceAtLeast(0L),
                endMs = maxOf(endedMs + PAD_AFTER_MS, startedMs + 1_000L),
                finalized = true,
                sessionId = sessionId,
                source = QuietRangeEntry.SOURCE_DICTATION,
            ),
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
        private const val PAD_BEFORE_MS = 2_000L
        private const val PAD_AFTER_MS = 2_000L
        private const val RESERVE_MS = 30_000L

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
                    override fun onResults(results: Bundle?) {
                        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()?.trim().orEmpty()
                        // No word confidence counts as sure on Android: treat non-empty local words as unsure only
                        // if confidence is absent/low (<0.8), otherwise let the host settle doubts.
                        val score = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)?.firstOrNull()
                        val unsure = text.isEmpty() || score == null || score < 0.8f
                        finish(if (text.isEmpty()) null else Dictation.Written(text, isUnsure = unsure, isFromHost = false))
                    }
                    override fun onError(error: Int) = finish(null)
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
