package com.ericedouard.life.dictation

import android.media.MediaCodec
import android.media.MediaFormat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** A recording as his computer takes it: one Ogg Opus stream (RFC 7845), mono, 24 kbit/s, as the iPhone's. */
object OggOpus {
    /** Encodes 16 kHz mono 16-bit PCM, faster than it plays; never on the main thread. */
    fun encode(pcm: ByteArray): ByteArray {
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        try {
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, 16_000, 1)
            format.setInteger(MediaFormat.KEY_BIT_RATE, 24_000)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            val packets = mutableListOf<ByteArray>()
            var preSkip = USUAL_PRE_SKIP
            // The encoder answers late by its pre-skip: silence after his last word pushes it out.
            val whole = pcm.copyOf(pcm.size - pcm.size % 2 + TAIL)
            val info = MediaCodec.BufferInfo()
            var given = 0
            var isEnded = false
            while (true) {
                if (!isEnded) {
                    val input = codec.dequeueInputBuffer(WAIT_MICROS)
                    if (input >= 0) {
                        // One packet's worth at a time, so each output is one packet.
                        val size = minOf(FRAME, whole.size - given)
                        codec.getInputBuffer(input)!!.put(whole, given, size)
                        isEnded = given + size == whole.size
                        codec.queueInputBuffer(input, 0, size, given / 2 * 1_000_000L / 16_000, if (isEnded) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                        given += size
                    }
                }
                val output = codec.dequeueOutputBuffer(info, if (isEnded) WAIT_MICROS else 0)
                if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    codec.outputFormat.getByteBuffer("csd-0")?.let { preSkipIn(it.bytes()) }?.let { preSkip = it }
                }
                if (output < 0) continue
                val bytes = codec.getOutputBuffer(output)!!.run {
                    position(info.offset).limit(info.offset + info.size)
                    bytes()
                }
                if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) preSkipIn(bytes)?.let { preSkip = it }
                else if (bytes.isNotEmpty()) packets += bytes
                codec.releaseOutputBuffer(output, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
            }
            return file(packets, preSkip, samples = pcm.size / 2 * 3L)
        } finally {
            codec.release()
        }
    }

    /** The stream of `packets`, 20 ms each, holding `samples` at 48 kHz: always the same bytes for the same packets, so his
     * computer knows a recording sent again. */
    internal fun file(packets: List<ByteArray>, preSkip: Int, samples: Long): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(page(0, 0, BEGINS, listOf(little(19) { put("OpusHead".toByteArray()).put(1).put(1).putShort(preSkip.toShort()).putInt(16_000).putShort(0).put(0) })))
        out.write(page(1, 0, 0, listOf(little(20) { put("OpusTags".toByteArray()).putInt(4).put("Life".toByteArray()).putInt(0) })))
        val end = preSkip + samples
        // Nothing after his last sample: the silence that pushed it out has served.
        val pages = packets.take(((end + PACKET - 1) / PACKET).toInt()).chunked(PACKETS_A_PAGE)
        pages.forEachIndexed { index, held ->
            val isLast = index == pages.lastIndex
            // The last page says where the sound ends inside its last packet.
            val granule = minOf((index * PACKETS_A_PAGE + held.size) * PACKET, end)
            out.write(page(index + 2, granule, if (isLast) ENDS else 0, held))
        }
        return out.toByteArray()
    }

    private fun page(number: Int, granule: Long, flags: Int, packets: List<ByteArray>): ByteArray {
        // A packet's length in 255s, then what is left: always one under 255, which ends it.
        val lacing = packets.flatMap { packet -> List(packet.size / 255) { 255 } + packet.size % 255 }
        check(lacing.size <= 255) { "Too much for one page" }
        val page = little(27 + lacing.size + packets.sumOf { it.size }) {
            put("OggS".toByteArray()).put(0).put(flags.toByte()).putLong(granule).putInt(SERIAL).putInt(number).putInt(0).put(lacing.size.toByte())
            lacing.forEach { put(it.toByte()) }
            packets.forEach { put(it) }
        }
        ByteBuffer.wrap(page).order(ByteOrder.LITTLE_ENDIAN).putInt(22, crc(page))
        return page
    }

    /** Ogg's own CRC-32: not reflected, from 0. */
    private fun crc(bytes: ByteArray) = bytes.fold(0) { crc, byte -> (crc shl 8) xor CRC[(crc ushr 24) xor (byte.toInt() and 0xFF)] }

    private val CRC = IntArray(256) { at -> (0 until 8).fold(at shl 24) { crc, _ -> (crc shl 1) xor (if (crc < 0) 0x04C11DB7 else 0) } }

    /** The encoder's own header, alone or among others, holds its pre-skip. */
    private fun preSkipIn(config: ByteArray): Int? {
        val head = String(config, Charsets.ISO_8859_1).indexOf("OpusHead")
        if (head < 0 || config.size < head + 12) return null
        return ByteBuffer.wrap(config).order(ByteOrder.LITTLE_ENDIAN).getShort(head + 10).toInt() and 0xFFFF
    }

    private fun ByteBuffer.bytes() = ByteArray(remaining()).also { duplicate().get(it) }

    private fun little(size: Int, write: ByteBuffer.() -> Unit): ByteArray = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN).apply(write).array()

    private const val BEGINS = 2
    private const val ENDS = 4
    private const val SERIAL = 1
    /** One second: 50 packets are far under a page's 255 lengths. */
    private const val PACKETS_A_PAGE = 50
    /** 20 ms at 48 kHz, in which Ogg Opus counts. */
    private const val PACKET = 960L
    /** 20 ms of PCM, in bytes. */
    private const val FRAME = 640
    /** 60 ms, more than any encoder's pre-skip. */
    private const val TAIL = 3 * FRAME
    /** 6.5 ms at 48 kHz, libopus's at 16 kHz. */
    private const val USUAL_PRE_SKIP = 312
    private const val WAIT_MICROS = 10_000L
}
