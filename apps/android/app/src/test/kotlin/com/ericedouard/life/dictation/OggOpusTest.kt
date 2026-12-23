package com.ericedouard.life.dictation

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The file his computer reads (`apps/voice-server/src/shared/ogg-opus.ts`), page by page. The encoder is Android's own: `OggOpusOnPhone`. */
class OggOpusTest {
    private class Page(val flags: Int, val granule: Long, val number: Int, val lacing: List<Int>, val body: ByteArray)

    private fun pages(file: ByteArray) = buildList {
        val bytes = ByteBuffer.wrap(file).order(ByteOrder.LITTLE_ENDIAN)
        var at = 0
        while (at < file.size) {
            assertEquals("OggS", String(file, at, 4))
            val lacing = List(file[at + 26].toInt() and 0xFF) { file[at + 27 + it].toInt() and 0xFF }
            val start = at + 27 + lacing.size
            val end = start + lacing.sum()
            val said = bytes.getInt(at + 22)
            assertEquals("the page's sum", crc(file.copyOfRange(at, end).also { for (i in 22..25) it[i] = 0 }), said)
            add(Page(file[at + 5].toInt(), bytes.getLong(at + 6), bytes.getInt(at + 18), lacing, file.copyOfRange(start, end)))
            at = end
        }
        assertEquals(file.size, at)
    }

    /** Bit by bit, as RFC 3533 says it. */
    private fun crc(bytes: ByteArray): Int {
        var crc = 0
        for (byte in bytes) for (bit in 7 downTo 0) {
            val isOver = (crc ushr 31) xor ((byte.toInt() shr bit) and 1) == 1
            crc = (crc shl 1) xor (if (isOver) 0x04C11DB7 else 0)
        }
        return crc
    }

    private fun packets(count: Int, size: Int = 60) = List(count) { index -> ByteArray(size) { (index + it).toByte() } }

    @Test fun `the headers come first, then a second of packets a page`() {
        val said = packets(120)
        // 2.3 seconds, in 48 kHz samples: the last packets hold the encoder's lateness and some silence.
        val pages = pages(OggOpus.file(said, preSkip = 312, samples = 110_400))
        assertEquals(listOf(0, 1, 2, 3, 4), pages.map { it.number })
        assertEquals(listOf(2, 0, 0, 0, 4), pages.map { it.flags })
        assertEquals("OpusHead", String(pages[0].body, 0, 8))
        val head = ByteBuffer.wrap(pages[0].body).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(listOf(1, 1, 312, 16_000), listOf(head.get(8).toInt(), head.get(9).toInt(), head.getShort(10).toInt(), head.getInt(12)))
        assertEquals("OpusTags", String(pages[1].body, 0, 8))
        assertEquals(listOf(48_000L, 96_000L, 110_712L), pages.drop(2).map { it.granule })
        // Packets that hold nothing of what he said are left out.
        assertArrayEquals(said.take(116).reduce(ByteArray::plus), pages.drop(2).map { it.body }.reduce(ByteArray::plus))
    }

    @Test fun `a long packet, and one of exactly 255, end where they do`() {
        val lacing = pages(OggOpus.file(listOf(ByteArray(600), ByteArray(255), ByteArray(3)), 0, 2_880))[2].lacing
        assertEquals(listOf(255, 255, 90, 255, 0, 3), lacing)
    }

    @Test fun `the same packets are the same file`() {
        assertArrayEquals(OggOpus.file(packets(70), 312, 60_000), OggOpus.file(packets(70), 312, 60_000))
        assertTrue(pages(OggOpus.file(emptyList(), 312, 0)).size == 2)
    }
}
