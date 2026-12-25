package com.ericedouard.life.dictation

import android.media.MediaCodec
import android.media.MediaFormat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Pure Kotlin RFC 3533 / RFC 7845 Ogg Opus muxer for field dictation (A070).
 * Zero Android dependencies so header framing, lacing, granule positions, and CRC-32 verify on JVM.
 */
class OggOpusWriter(
    private val serial: Int = 1,
    private val sampleRate: Int = 16_000,
    private val channels: Int = 1,
    private val preSkip: Int = 0,
    private val vendor: String = "life-android",
) {
    private val out = ByteArrayOutputStream()
    private var pageSequence = 0
    private var granule = 0L
    private var started = false
    private var finished = false

    fun setPreSkip(samples48k: Int) {
        if (!started && samples48k in 0..65535) preSkipOverride = samples48k
    }

    private var preSkipOverride: Int = preSkip

    private fun ensureHeaders() {
        if (started) return
        started = true
        writePage(opusHead(), granulePosition = 0L, headerType = FLAG_BOS)
        writePage(opusTags(), granulePosition = 0L, headerType = 0)
    }

    /** Appends one encoded Opus packet advancing the 48 kHz Ogg granule clock by `samples48k` (960 = 20 ms). */
    fun writePacket(packet: ByteArray, samples48k: Long = FRAME_SAMPLES_48K, isLast: Boolean = false) {
        check(!finished) { "OggOpusWriter already finalized" }
        ensureHeaders()
        granule += samples48k.coerceAtLeast(0L)
        val flags = if (isLast) FLAG_EOS else 0
        if (isLast) finished = true
        writePage(packet, granulePosition = granule, headerType = flags)
    }

    /** Finalizes the stream with an EOS page if not already emitted, returning the complete `.ogg` bytes. */
    fun finish(): ByteArray {
        ensureHeaders()
        if (!finished) {
            finished = true
            writePage(ByteArray(0), granulePosition = granule, headerType = FLAG_EOS)
        }
        return out.toByteArray()
    }

    private fun opusHead(): ByteArray = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN).apply {
        put("OpusHead".encodeToByteArray())
        put(1) // version
        put(channels.toByte())
        putShort(preSkipOverride.toShort())
        putInt(sampleRate)
        putShort(0) // output gain
        put(0) // mapping family 0 (mono/stereo)
    }.array()

    private fun opusTags(): ByteArray {
        val vendorBytes = vendor.encodeToByteArray()
        return ByteBuffer.allocate(8 + 4 + vendorBytes.size + 4).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("OpusTags".encodeToByteArray())
            putInt(vendorBytes.size)
            put(vendorBytes)
            putInt(0) // zero user comments
        }.array()
    }

    private fun writePage(payload: ByteArray, granulePosition: Long, headerType: Int) {
        val lacing = lacingTable(payload.size)
        val pageSize = 27 + lacing.size + payload.size
        val page = ByteArray(pageSize)
        val buf = ByteBuffer.wrap(page).order(ByteOrder.LITTLE_ENDIAN)
        buf.put(OGG_MAGIC)
        buf.put(0) // stream structure version
        buf.put(headerType.toByte())
        buf.putLong(granulePosition)
        buf.putInt(serial)
        buf.putInt(pageSequence++)
        buf.putInt(0) // CRC placeholder
        buf.put(lacing.size.toByte())
        buf.put(lacing)
        buf.put(payload)
        val crc = oggCrc32(page)
        ByteBuffer.wrap(page, 22, 4).order(ByteOrder.LITTLE_ENDIAN).putInt(crc)
        out.write(page)
    }

    companion object {
        const val FLAG_BOS = 0x02
        const val FLAG_EOS = 0x04
        const val FRAME_SAMPLES_48K = 960L
        val OGG_MAGIC = "OggS".encodeToByteArray()

        internal fun lacingTable(length: Int): ByteArray {
            if (length == 0) return byteArrayOf(0)
            val fullSegments = length / 255
            val remainder = length % 255
            return ByteArray(fullSegments + 1) { index ->
                if (index < fullSegments) 255.toByte() else remainder.toByte()
            }
        }

        /** Non-reflected CRC-32 with polynomial `0x04c11db7` required by RFC 3533. */
        internal fun oggCrc32(data: ByteArray): Int {
            var crc = 0
            for (b in data) {
                crc = crc xor ((b.toInt() and 0xff) shl 24)
                repeat(8) {
                    crc = if (crc and Int.MIN_VALUE != 0) (crc shl 1) xor 0x04c11db7 else crc shl 1
                }
            }
            return crc
        }

        /** Computes packet duration in 48 kHz samples from the RFC 6716 Opus TOC byte + frame count. */
        internal fun packetSamples48k(packet: ByteArray): Long {
            if (packet.isEmpty()) return FRAME_SAMPLES_48K
            val toc = packet[0].toInt() and 0xff
            val config = toc ushr 3
            val frameSamples = when {
                config < 12 -> when (config and 3) {
                    0 -> 480L
                    1 -> 960L
                    2 -> 1920L
                    else -> 2880L
                }
                config < 16 -> if ((config and 1) == 0) 480L else 960L
                else -> when (config and 3) {
                    0 -> 120L
                    1 -> 240L
                    2 -> 480L
                    else -> 960L
                }
            }
            val code = toc and 3
            val frames = when (code) {
                0 -> 1L
                1, 2 -> 2L
                else -> if (packet.size >= 2) (packet[1].toInt() and 0x3f).coerceAtLeast(1).toLong() else 1L
            }
            return frameSamples * frames
        }

        /** Reads pre-skip (bytes 10..11 LE) from an `OpusHead` codec config buffer when present. */
        internal fun readOpusHeadPreSkip(config: ByteArray): Int? {
            if (config.size < 12) return null
            if (!config.copyOfRange(0, 8).contentEquals("OpusHead".encodeToByteArray())) return null
            return ByteBuffer.wrap(config, 10, 2).order(ByteOrder.LITTLE_ENDIAN).short.toInt() and 0xffff
        }
    }
}

/**
 * Encodes 16 kHz mono Int16 PCM into Ogg Opus bytes via Android's `MediaCodec` (`audio/opus`).
 * Releases the codec unconditionally in `finally`.
 */
object MediaCodecOpusEncoder {
    private const val SAMPLE_RATE = 16_000
    private const val CHANNELS = 1
    private const val BIT_RATE = 24_000
    private const val TIMEOUT_US = 10_000L
    private const val MAX_IDLE_RETRIES = 200
    private const val BYTES_PER_20MS = SAMPLE_RATE * 2 * 20 / 1000 // 640 bytes

    fun encode(pcm: ByteArray): ByteArray {
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, SAMPLE_RATE, CHANNELS).apply {
            setInteger(MediaFormat.KEY_BIT_RATE, BIT_RATE)
            setInteger(MediaFormat.KEY_PCM_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, maxOf(BYTES_PER_20MS * 8, 4096))
        }
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        val writer = OggOpusWriter(sampleRate = SAMPLE_RATE, channels = CHANNELS)
        val info = MediaCodec.BufferInfo()
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            var offset = 0
            var inputDone = false
            var outputDone = false
            var ptsUs = 0L
            var idleRetries = 0
            while (!outputDone) {
                if (Thread.currentThread().isInterrupted) break
                if (!inputDone) {
                    val inIndex = codec.dequeueInputBuffer(TIMEOUT_US)
                    if (inIndex >= 0) {
                        idleRetries = 0
                        val inBuf = codec.getInputBuffer(inIndex)!!
                        inBuf.clear()
                        val remaining = pcm.size - offset
                        if (remaining <= 0) {
                            codec.queueInputBuffer(inIndex, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            val chunk = minOf(remaining, inBuf.remaining())
                            inBuf.put(pcm, offset, chunk)
                            codec.queueInputBuffer(inIndex, 0, chunk, ptsUs, 0)
                            offset += chunk
                            ptsUs += (chunk / 2L) * 1_000_000L / SAMPLE_RATE
                        }
                    }
                }
                val outIndex = codec.dequeueOutputBuffer(info, TIMEOUT_US)
                when {
                    outIndex >= 0 -> {
                        idleRetries = 0
                        val outBuf = codec.getOutputBuffer(outIndex)!!
                        val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                        val isEos = (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
                        if (isConfig && info.size > 0) {
                            val cfg = ByteArray(info.size)
                            outBuf.position(info.offset)
                            outBuf.get(cfg, 0, info.size)
                            OggOpusWriter.readOpusHeadPreSkip(cfg)?.let(writer::setPreSkip)
                        } else if (!isConfig && info.size > 0) {
                            val packet = ByteArray(info.size)
                            outBuf.position(info.offset)
                            outBuf.get(packet, 0, info.size)
                            writer.writePacket(packet, samples48k = OggOpusWriter.packetSamples48k(packet), isLast = isEos)
                        }
                        codec.releaseOutputBuffer(outIndex, false)
                        if (isEos) outputDone = true
                    }
                    outIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                        if (++idleRetries >= MAX_IDLE_RETRIES) break
                    }
                }
            }
            return writer.finish()
        } finally {
            runCatching { codec.stop() }
            runCatching { codec.release() }
        }
    }
}
