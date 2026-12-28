package com.ericedouard.life.spokenask

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.VibrationEffect
import android.os.Vibrator
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Android playback for the 4 distinct eyes-free Hey Life cues (`#5390`): synthesized soft PCM tones via `AudioTrack`
 * (zero binary assets) and `VibrationEffect` haptics, driven solely by [HeyLifeCueRouter.Output].
 */
class HeyLifeCues(
    context: Context,
    private val scope: CoroutineScope,
    private val hapticsEnabled: () -> Boolean = { true },
) {
    private val vibrator = context.getSystemService(Vibrator::class.java)
    @Volatile private var toneJob: Job? = null

    fun play(output: HeyLifeCueRouter.Output) {
        when (output) {
            HeyLifeCueRouter.Output.Silent -> Unit
            is HeyLifeCueRouter.Output.PlayHaptic -> vibrate(output.haptic)
            is HeyLifeCueRouter.Output.Sound -> {
                val haptic = if (output.kind == HeyLifeCueRouter.Kind.FAILURE) HeyLifeCueRouter.Haptic.ERROR else HeyLifeCueRouter.Haptic.LIGHT
                vibrate(haptic)
                toneJob?.cancel()
                toneJob = scope.launch(Dispatchers.IO) { playTone(output.kind) }
            }
        }
    }

    private fun vibrate(haptic: HeyLifeCueRouter.Haptic) {
        if (!hapticsEnabled()) return
        val v = vibrator?.takeIf { it.hasVibrator() } ?: return
        runCatching {
            val effect = when (haptic) {
                HeyLifeCueRouter.Haptic.LIGHT -> VibrationEffect.createOneShot(28L, 120)
                HeyLifeCueRouter.Haptic.ERROR -> VibrationEffect.createWaveform(longArrayOf(0L, 45L, 60L, 60L), intArrayOf(0, 180, 0, 200), -1)
            }
            v.vibrate(effect)
        }
    }

    private fun playTone(kind: HeyLifeCueRouter.Kind) {
        val rawPcm = when (kind) {
            HeyLifeCueRouter.Kind.WAKE -> sequence(523.25 to 70, 698.46 to 95)
            HeyLifeCueRouter.Kind.SENT -> sequence(659.25 to 65)
            HeyLifeCueRouter.Kind.ANSWERED -> sequence(659.25 to 75, 523.25 to 110)
            HeyLifeCueRouter.Kind.FAILURE -> sequence(330.0 to 90, 261.63 to 120)
        }
        val minBytes = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        ).coerceAtLeast(0)
        val bufferBytes = maxOf(rawPcm.size * 2, minBytes)
        val pcm = if (rawPcm.size * 2 < bufferBytes) rawPcm.copyOf((bufferBytes + 1) / 2) else rawPcm
        runCatching {
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build(),
                )
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(bufferBytes)
                .build()
            try {
                track.write(pcm, 0, pcm.size)
                track.play()
                Thread.sleep((pcm.size * 1000L / SAMPLE_RATE) + 40L)
            } finally {
                runCatching { track.stop() }
                runCatching { track.release() }
            }
        }
    }

    private fun sequence(vararg notes: Pair<Double, Int>): ShortArray {
        val gapSamples = SAMPLE_RATE * 25 / 1000
        val total = notes.sumOf { SAMPLE_RATE * it.second / 1000 } + gapSamples * (notes.size - 1).coerceAtLeast(0)
        val out = ShortArray(total)
        var offset = 0
        notes.forEachIndexed { idx, (freq, ms) ->
            val len = SAMPLE_RATE * ms / 1000
            val fade = (SAMPLE_RATE * 8 / 1000).coerceAtMost(len / 2).coerceAtLeast(1)
            for (i in 0 until len) {
                val env = when {
                    i < fade -> i.toDouble() / fade
                    i >= len - fade -> (len - 1 - i).toDouble() / fade
                    else -> 1.0
                }
                out[offset + i] = (sin(2.0 * PI * freq * i / SAMPLE_RATE) * env * 0.28 * Short.MAX_VALUE).toInt().toShort()
            }
            offset += len
            if (idx < notes.lastIndex) offset += gapSamples
        }
        return out
    }

    private companion object {
        const val SAMPLE_RATE = 24_000
    }
}
