package com.ericedouard.life.pendant

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `CodecTests`, on its own fixtures (Omi's golden vectors, MIT). Their sound is made up, in a debug field. */
@OptIn(ExperimentalStdlibApi::class)
class LimitlessTest {
    private fun fixture(name: String) =
        Json.parseToJsonElement(File("../../ios/Kit/Tests/PendantProtocolTests/Fixtures/omi/$name.json").readText()).jsonObject

    private fun packets(name: String) = fixture(name).getValue("packets").jsonArray.map { it.jsonPrimitive.content.hexToByteArray() }

    private fun message(name: String): LimitlessMessage {
        val reassembler = Reassembler()
        return LimitlessMessage.of(packets(name).firstNotNullOf { reassembler.accept(Fragment.of(it)) })
    }

    private fun page(name: String) = (message(name) as LimitlessMessage.Page).page

    private fun sent(index: Long, command: LimitlessCommand, request: Long = index + 1) =
        Fragment(index, 0, 1, command.message(request)).encoded.toHexString()

    @Test fun commandsAreTheOnesSeenOnTheWire() {
        val vectors = fixture("encoders").getValue("vectors").jsonArray.map { it.jsonObject }
        var checked = 0
        for (vector in vectors) {
            fun number(key: String) = vector.getValue(key).jsonPrimitive.long
            val command = when (vector.getValue("name").jsonPrimitive.content) {
                "msg6_set_current_time" -> LimitlessCommand.SetClock(number("timestampMs"))
                "msg7_ack_12345" -> LimitlessCommand.Free(number("upToIndex"))
                "msg21_get_device_status" -> LimitlessCommand.DeviceStatus
                "msg8_batch_on" -> LimitlessCommand.SendPages
                "msg8_record_to_flash" -> LimitlessCommand.KeepPages
                else -> null.also { assertTrue("live, never asked for", vector.getValue("realTime").jsonPrimitive.boolean) } ?: continue
            }
            assertEquals(vector.getValue("hex").jsonPrimitive.content, sent(number("messageIndex"), command, number("requestId")))
            checked++
        }
        assertEquals(5, checked)
        assertEquals("080710001801220a8a0100f2010408081000", sent(7, LimitlessCommand.StartRecording))
        assertEquals("080810001801220a920100f2010408091000", sent(8, LimitlessCommand.StopRecording))
        assertEquals("080a1000180122097200f20104080b1000", sent(10, LimitlessCommand.DeviceInfo))
    }

    @Test fun commandsAreNumberedFromZeroAndOne() {
        val commands = LimitlessCommands()
        assertEquals(sent(0, LimitlessCommand.SetClock(1), request = 1), commands.next(LimitlessCommand.SetClock(1)).toHexString())
        assertEquals(sent(1, LimitlessCommand.DeviceStatus, request = 2), commands.next(LimitlessCommand.DeviceStatus).toHexString())
    }

    @Test fun pagesAreRead() {
        val pages = mapOf(
            "single_fragment_audio_page" to (100L to 1_750_000_000_000), "three_fragments_out_of_order" to (101L to 1_750_000_001_600),
            "diagnostic_page_no_audio" to (102L to 1_750_000_003_200), "nested_audio_containers" to (103L to 1_750_000_004_800),
            "invalid_toc_interleaved" to (104L to 1_750_000_006_400), "audio_page_zero_frames" to (106L to 1_750_000_009_600),
            "fixed64_fields_page" to (108L to 1_750_000_012_800),
        )
        assertEquals(pages, pages.mapValues { (name, _) -> page(name).run { index to openedAt } })
    }

    /** The server says what is wrong with them; the phone keeps them under their number all the same. */
    @Test fun aPageThatCannotBeReadIsKeptAsItCame() {
        for ((name, index) in listOf("overflow_varint_length" to 107L, "unknown_wiretype_page" to 109L)) {
            val page = page(name)
            assertEquals(index, page.index)
            assertEquals(0, page.audioMillis)
            assertTrue(page.raw.isNotEmpty())
        }
    }

    @Test fun aStatusSaysWhatItsFlashHolds() {
        val status = (message("device_status") as LimitlessMessage.Status).status
        assertEquals(LimitlessStatus.Storage(oldest = 100, newest = 2_500, freePages = 120_000, totalPages = 170_000), status.storage)
        assertNull("it didn't say", status.isCharging)
        assertNull(LimitlessStatus.Storage(0, 0, 0, 0).free)
        val empty = ProtoWriter().message(5) { message(5) { number(1, 7); number(2, -1) } }.bytes
        assertEquals(-1L, (LimitlessMessage.of(empty) as LimitlessMessage.Status).status.storage?.newest)
    }

    @Test fun itsIdentityNamesTheLifeOfItsFlash() {
        fun info(build: ProtoWriter.() -> Unit) = (LimitlessMessage.of(ProtoWriter().message(1, build).bytes) as LimitlessMessage.Info).info
        val whole = info { number(1, 77); bytes(2, "LP-123".encodeToByteArray()); bytes(3, "1.1.20".encodeToByteArray()); number(5, 9); number(16, 2) }
        assertEquals("serial LP-123, storage_instance 9, factory_reset_id 2", whole.flashLife)
        assertEquals("1.1.20", whole.firmware)
        assertEquals("device_id 77, storage_instance ?, factory_reset_id ?", info { number(1, 77); bytes(3, byteArrayOf()) }.flashLife)
        assertNull("no identity, no life", info {}.flashLife)
    }

    @Test fun soundIsCountedInPacketsOfTheFieldThePendantUses() {
        fun page(vararg chunks: ProtoWriter.() -> Unit) = LimitlessPage(
            ProtoWriter().number(5, 1).message(6) { number(1, 1); for (chunk in chunks) message(3) { message(2, chunk) } }.bytes,
        )
        assertEquals(40, page({ bytes(4, byteArrayOf(1)) }, { bytes(4, ByteArray(60)) }, { bytes(1, ByteArray(40)) }).audioMillis)
        assertEquals("the other microphone setting", 20, page({ bytes(5, ByteArray(3)) }).audioMillis)
    }

    @Test fun aPageSaysWhetherItsRecordingIsOn() {
        fun sign(vararg chunks: ProtoWriter.() -> Unit) = LimitlessPage(
            ProtoWriter().number(5, 1).message(6) { number(1, 1_000); for (chunk in chunks) message(3, chunk) }.bytes,
        ).recordingSign
        fun log(text: String): ProtoWriter.() -> Unit = { number(1, 9); message(10) { bytes(1, text.encodeToByteArray()) } }
        val sound: ProtoWriter.() -> Unit = { number(1, 5); message(2) { bytes(4, byteArrayOf(1)) } }
        assertEquals(RecordingSign(true, 1_005), sign(sound))
        assertEquals(RecordingSign(false, 1_009), sign(sound, log("app: Switching to idle mode")))
        assertEquals(RecordingSign(true, 1_009), sign(log("app: Waking up from idle mode")))
        assertNull("the detector writes this at every silence", sign({ message(9) { number(1, 0) } }))
    }

    @Test fun aReplySaysWhatItAnswers() {
        val reply = LimitlessReply.of(ProtoWriter().message(5) { message(7) {} }.message(6) { number(1, 12); message(2) { number(1, 1) } }.bytes)
        assertEquals(12L, reply.request)
        assertTrue(reply.isRefused)
        assertEquals("an empty state is 0", RecordingReport.NotRecording, (reply.content as LimitlessMessage.Status).status.recording)
        assertEquals(LimitlessMessage.Button(2, 0, null), LimitlessMessage.of(ProtoWriter().message(8) { number(1, 2) }.bytes))
        assertEquals("a short press", LimitlessMessage.Button(1, 7, RECORDED_AT), LimitlessMessage.of(ProtoWriter().message(8) { number(1, 1); number(3, 7); number(6, RECORDED_AT) }.bytes))
    }

    @Test fun fragmentsJoinInOrderHoweverTheyCome() {
        val payload = ByteArray(1_000) { it.toByte() }
        val pieces = payload.toList().chunked(160).map { it.toByteArray() }
        val fragments = pieces.mapIndexed { at, piece -> Fragment(4, at.toLong(), pieces.size.toLong(), piece) }
        val reassembler = Reassembler()
        for (fragment in fragments.drop(1).reversed()) {
            assertNull(reassembler.accept(Fragment.of(fragment.encoded)))
            assertNull("the same one again", reassembler.accept(fragment))
        }
        assertArrayEquals(payload, reassembler.accept(fragments[0]))
        assertEquals(0, reassembler.openCount)
    }

    @Test fun fragmentsThatDoNotFitAreRefusedAndTheRestIsBounded() {
        val reassembler = Reassembler(maxOpen = 2, maxBytes = 10)
        reassembler.accept(Fragment(3, 0, 2, byteArrayOf(1)))
        assertThrows(ProtocolException::class.java) { reassembler.accept(Fragment(3, 0, 2, byteArrayOf(2))) }
        reassembler.accept(Fragment(1, 0, 3, byteArrayOf(1)))
        assertThrows(ProtocolException::class.java) { reassembler.accept(Fragment(1, 1, 4, byteArrayOf(2))) }
        assertThrows(ProtocolException::class.java) { reassembler.accept(Fragment(1, 0, 2, ByteArray(11))) }
        assertEquals(0, reassembler.openCount)
        for (index in 0L..<5) reassembler.accept(Fragment(index, 0, 2, byteArrayOf(1)))
        assertEquals(2, reassembler.openCount)
        assertThrows(ProtocolException::class.java) { Fragment.of(Fragment(1, 5, 2, byteArrayOf()).encoded) }
        assertThrows("no count", ProtocolException::class.java) { Fragment.of(byteArrayOf(0x08, 0x01)) }
        val bare = Fragment.of(byteArrayOf(0x18, 0x01, 0x22, 0x01, 0x2A))
        assertEquals("left out is 0", 0L to 0L, bare.index to bare.sequence)
    }

    @Test fun garbageIsRefusedNeverACrash() {
        assertThrows(ProtocolException::class.java) { Fragment.of(packets("truncated_trailing_field")[0]) }
        assertThrows(ProtocolException::class.java) { ProtoMessage(ByteArray(11) { -1 }) }
        val random = java.util.Random(7)
        repeat(3_000) {
            val bytes = ByteArray(it % 64).also(random::nextBytes)
            for (read in listOf<(ByteArray) -> Any>(Fragment::of, LimitlessMessage::of, ::LimitlessPage)) {
                try { read(bytes) } catch (_: ProtocolException) {}
            }
        }
    }
}
