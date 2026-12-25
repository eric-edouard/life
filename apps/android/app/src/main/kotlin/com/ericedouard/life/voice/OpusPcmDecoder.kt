package com.ericedouard.life.voice

import android.media.MediaCodec
import android.media.MediaFormat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

/**
 * Reusable Opus-to-16 kHz mono Int16 PCM decoder backed by Android's [MediaCodec].
 * Thread-safe via an internal lock; call [release] on pairing change or teardown.
 */
internal class OpusPcmDecoder {
    private val lock = Any()
    private var codec: MediaCodec? = null
    private var outputSampleRate: Int = TARGET_SAMPLE_RATE

    fun release() = synchronized(lock) {
        codec?.let {
            runCatching { it.stop() }
            runCatching { it.release() }
        }
        codec = null
        outputSampleRate = TARGET_SAMPLE_RATE
    }

    private fun ensureDecoderLocked(): MediaCodec {
        codec?.let { existing ->
            if (runCatching { existing.flush() }.isSuccess) return existing
            runCatching { existing.stop() }
            runCatching { existing.release() }
            codec = null
            outputSampleRate = TARGET_SAMPLE_RATE
        }
        val decoder = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, TARGET_SAMPLE_RATE, 1).apply {
            val opusHead = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN).apply {
                put("OpusHead".encodeToByteArray())
                put(1); put(1); putShort(0); putInt(TARGET_SAMPLE_RATE); putShort(0); put(0)
            }.array()
            val zeroNs = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(0L).array()
            setByteBuffer("csd-0", ByteBuffer.wrap(opusHead))
            setByteBuffer("csd-1", ByteBuffer.wrap(zeroNs))
            setByteBuffer("csd-2", ByteBuffer.wrap(zeroNs))
        }
        decoder.configure(format, null, null, 0)
        decoder.start()
        codec = decoder
        outputSampleRate = runCatching { decoder.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }
            .getOrDefault(TARGET_SAMPLE_RATE)
        return decoder
    }

    fun decode(packets: List<ByteArray>): ShortArray? {
        if (packets.isEmpty()) return null
        return synchronized(lock) {
            runCatching {
                val decoder = ensureDecoderLocked()
                val info = MediaCodec.BufferInfo()
                val out = ByteArrayOutputStream()
                var outRate = runCatching { decoder.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }
                    .getOrDefault(outputSampleRate)
                var sent = 0
                var eosSent = false
                var spins = 0
                val maxSpins = packets.size * 4 + 100
                while (spins++ < maxSpins) {
                    if (!eosSent) {
                        val inIdx = decoder.dequeueInputBuffer(5_000L)
                        if (inIdx >= 0) {
                            val buf = decoder.getInputBuffer(inIdx)
                            if (sent < packets.size && buf != null) {
                                val pkt = packets[sent++]
                                buf.clear()
                                buf.put(pkt)
                                decoder.queueInputBuffer(inIdx, 0, pkt.size, sent * 20_000L, 0)
                            } else {
                                decoder.queueInputBuffer(inIdx, 0, 0, sent * 20_000L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                eosSent = true
                            }
                        }
                    }
                    val outIdx = decoder.dequeueOutputBuffer(info, 5_000L)
                    if (outIdx >= 0) {
                        val buf = decoder.getOutputBuffer(outIdx)
                        if (buf != null && info.size > 0) {
                            buf.position(info.offset)
                            buf.limit(info.offset + info.size)
                            val bytes = ByteArray(info.size)
                            buf.get(bytes)
                            out.write(bytes)
                        }
                        decoder.releaseOutputBuffer(outIdx, false)
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
                    } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        outRate = runCatching { decoder.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }
                            .getOrDefault(outputSampleRate)
                        outputSampleRate = outRate
                    } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER && eosSent) {
                        if (spins > packets.size + 40) break
                    }
                }
                val raw = out.toByteArray()
                val shorts = ShortArray(raw.size / 2)
                ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(shorts)
                downsampleTo16k(shorts, outRate)
            }.onFailure {
                codec?.let { c ->
                    runCatching { c.stop() }
                    runCatching { c.release() }
                }
                codec = null
                outputSampleRate = TARGET_SAMPLE_RATE
            }.getOrNull()
        }
    }

    companion object {
        const val TARGET_SAMPLE_RATE = 16_000
    }
}

/** Android's `c2.android.opus.decoder` outputs 48 kHz regardless of 16 kHz `OpusHead`; average down to 16 kHz. */
internal fun downsampleTo16k(pcm: ShortArray, sampleRate: Int): ShortArray {
    if (sampleRate <= OpusPcmDecoder.TARGET_SAMPLE_RATE || sampleRate % OpusPcmDecoder.TARGET_SAMPLE_RATE != 0) return pcm
    val factor = sampleRate / OpusPcmDecoder.TARGET_SAMPLE_RATE
    val outLen = pcm.size / factor
    return ShortArray(outLen) { i ->
        var sum = 0
        val base = i * factor
        for (k in 0 until factor) sum += pcm[base + k].toInt()
        (sum / factor).toShort()
    }
}

internal fun pcmRms(pcm: ShortArray): Double {
    if (pcm.isEmpty()) return 0.0
    var sum = 0.0
    for (sample in pcm) {
        val v = sample / 32768.0
        sum += v * v
    }
    return sqrt(sum / pcm.size)
}
