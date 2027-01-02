package com.ericedouard.life.voice

import android.content.Context
import android.media.MediaRecorder
import java.io.File
import java.util.UUID

internal const val VOICE_SAMPLE_DIR = "voice-sample"

/**
 * Thin `MediaRecorder` wrapper capturing mono 16 kHz Ogg Opus into a temporary cache file that is read into memory
 * and deleted immediately on stop, cancel, error, or dispose (never kept on disk).
 */
internal class OggOpusRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var tempFile: File? = null
    @Volatile private var maxDurationReached = false

    private fun sampleDir(): File = File(context.cacheDir, VOICE_SAMPLE_DIR).apply { mkdirs() }

    @Synchronized fun start(maxMs: Long, onLimit: () -> Unit, onError: () -> Unit): Boolean {
        cancel()
        maxDurationReached = false
        // Clear any leftover sample file from an interrupted prior process.
        sampleDir().listFiles()?.forEach { runCatching { it.delete() } }
        val file = File(sampleDir(), "${UUID.randomUUID()}.ogg")
        val mr = MediaRecorder(context)
        return try {
            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setOutputFormat(MediaRecorder.OutputFormat.OGG)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
            mr.setAudioSamplingRate(16_000)
            mr.setAudioChannels(1)
            mr.setAudioEncodingBitRate(24_000)
            mr.setOutputFile(file.absolutePath)
            // Cushion beyond pollJob's stop at maxMs so MediaRecorder doesn't race stop() at the limit.
            mr.setMaxDuration((maxMs + MAX_DURATION_CUSHION_MS).toInt())
            mr.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) {
                    maxDurationReached = true
                    onLimit()
                }
            }
            mr.setOnErrorListener { _, _, _ -> onError() }
            mr.prepare()
            mr.start()
            recorder = mr
            tempFile = file
            true
        } catch (_: Exception) {
            runCatching { mr.release() }
            runCatching { file.delete() }
            false
        }
    }

    /** Normalized loudness 0..1 since the last poll. */
    @Synchronized fun maxAmplitude(): Float = try {
        ((recorder?.maxAmplitude ?: 0) / 32_767f).coerceIn(0f, 1f)
    } catch (_: RuntimeException) {
        0f
    }

    /** Stops recording, reads the Ogg bytes into memory, and deletes the temporary file immediately. */
    @Synchronized fun stopAndRead(): ByteArray? {
        val mr = recorder
        val file = tempFile
        val hitLimit = maxDurationReached
        recorder = null
        tempFile = null
        maxDurationReached = false
        if (mr == null || file == null) {
            runCatching { file?.delete() }
            return null
        }
        return try {
            if (hitLimit) mr.reset() else mr.stop()
            if (file.exists()) file.readBytes() else null
        } catch (_: RuntimeException) {
            null
        } finally {
            runCatching { mr.release() }
            runCatching { file.delete() }
        }
    }

    /** Stops and releases the microphone immediately and deletes any temporary file. */
    @Synchronized fun cancel() {
        val mr = recorder
        val file = tempFile
        recorder = null
        tempFile = null
        maxDurationReached = false
        if (mr != null) {
            runCatching { mr.stop() }
            runCatching { mr.release() }
        }
        runCatching { file?.delete() }
    }

    private companion object {
        const val MAX_DURATION_CUSHION_MS = 2_000L
    }
}
