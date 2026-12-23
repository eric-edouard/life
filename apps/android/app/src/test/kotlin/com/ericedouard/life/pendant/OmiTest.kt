package com.ericedouard.life.pendant

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class OmiTest {
    /** The ring's bytes both phones read alike (`fixtures/wire/omi-ring.json`, shared with the iPhone). */
    @Test fun commandsAndNotificationsMatchTheSharedFixture() {
        val wire = Json.parseToJsonElement(File("../../../fixtures/wire/omi-ring.json").readText()).jsonObject
        for (c in wire.getValue("commands").jsonArray.map { it.jsonObject }) {
            val name = c.string("name")
            val bytes = when (name) {
                "info" -> OmiCommand.Info.bytes
                "read" -> OmiCommand.Read(c.long("seq")).bytes
                "advance" -> OmiCommand.Advance(c.long("seq")).bytes
                "advanceId" -> OmiCommand.AdvanceId(c.long("ringId"), c.long("seq")).bytes
                "clock" -> OmiCommand.clock(c.long("unixMillis"))
                else -> error("unknown command $name")
            }
            assertEquals(name, c.string("hex"), bytes.toHexString())
        }
        for (n in wire.getValue("notifications").jsonArray.map { it.jsonObject }) {
            val name = n.string("name")
            val bytes = n.string("hex").hexToByteArray()
            if ("error" in n) {
                assertThrows(name, ProtocolException::class.java) { OmiNotification.decode(bytes) }
                continue
            }
            val decoded = OmiNotification.decode(bytes)
            when (name) {
                "ack" -> assertEquals(name, OmiNotification.Ack(n.long("status").toInt()), decoded)
                "info" -> assertEquals(
                    name,
                    OmiNotification.Info(
                        OmiRingInfo(
                            n.long("read"), n.long("write"), n.long("capacity"), n.long("dropped"),
                            if ("ringId" in n) OmiCustody(n.long("caps").toInt(), n.long("version").toInt(), n.long("ringId")) else null,
                        ),
                    ),
                    decoded,
                )
                "data" -> assertEquals(name, n.string("bytes"), (decoded as OmiNotification.Data).bytes.toHexString())
                "done" -> assertEquals(name, OmiNotification.Done(n.long("status").toInt(), n.long("next")), decoded)
                "readBegin" -> assertEquals(name, OmiNotification.ReadBegin(n.long("start"), n.long("count")), decoded)
                else -> error("unknown notification $name")
            }
        }
    }

    @Test fun aNewRingIdOrFallenNumbersStartANewLife() {
        val legacy = OmiRingInfo(read = 0, write = 10, capacity = 100, dropped = 0)
        val custody = legacy.copy(custody = OmiCustody(caps = 0x0F, version = 1, ringId = 7))
        assertFalse("the same legacy ring", legacy.startsNewLife(lastSeq = 9, storedRingId = null))
        assertTrue("a legacy ring cleared", legacy.startsNewLife(lastSeq = 10, storedRingId = null))
        assertFalse("the same custody ring", custody.startsNewLife(lastSeq = 9, storedRingId = 7))
        assertTrue("a custody ring cleared past what the phone holds", custody.startsNewLife(lastSeq = 3, storedRingId = 8))
        assertTrue("updated to custody firmware", custody.startsNewLife(lastSeq = 9, storedRingId = null))
        assertEquals("no ring id without its cap", null, custody.copy(custody = OmiCustody(0x07, 1, 7)).ringId)
    }

    @Test fun anAdvanceIdWaitsForItsAck() {
        val delayed = listOf(OmiNotification.Info(OmiRingInfo(0, 1, 9, 0)), OmiNotification.Ack(0)).iterator()
        assertTrue("other notifications first", advanceIdFreed { delayed.next() })
        assertFalse("a cleared ring frees nothing", advanceIdFreed { OmiNotification.Ack(RING_ID_MISMATCH) })
        assertThrows(ProtocolException::class.java) { advanceIdFreed { OmiNotification.Ack(10) } }
    }

    @Test fun reBandingAnOlderLifeLeavesTheActiveRingsLife() {
        val bands = Bands(life = 3, highest = 3)
        val (older, olderBase) = bands.rebanded(conflict = Band.base(2) + 7)
        assertEquals("an older ring's pages move alone", Bands(life = 3, highest = 4), older)
        assertEquals(Band.base(4), olderBase)
        val (active, activeBase) = older.rebanded(conflict = Band.base(3) + 7)
        assertEquals("the active ring was cleared unseen: its life moves", Bands(life = 5, highest = 5), active)
        assertEquals(Band.base(5), activeBase)
        assertEquals("a new life never re-uses a band", Bands(life = 6, highest = 6), older.copy(highest = 5).newLife())
    }

    @Test fun recordsAreRebuiltFromAnySplit() {
        val records = (0 until 3).map { record(it) }
        val stream = records.reduce(ByteArray::plus)
        val rebuilt = OmiRecordStream()
        assertTrue("bytes before a read began are dropped", rebuilt.append(stream.copyOf(10)).isEmpty())
        rebuilt.begin(50)
        val out = (stream.indices step 177).flatMap { rebuilt.append(stream.copyOfRange(it, minOf(it + 177, stream.size))) }
        assertEquals(listOf(50L, 51L, 52L), out.map { it.first })
        assertEquals(records.map { it.toList() }, out.map { it.second.toList() })
    }
}

/** A record's bytes, filled with `fill`: the phone never reads inside one. */
fun record(fill: Int) = ByteArray(OmiRecord.SIZE) { fill.toByte() }

private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content

private fun JsonObject.long(key: String) = getValue(key).jsonPrimitive.long
