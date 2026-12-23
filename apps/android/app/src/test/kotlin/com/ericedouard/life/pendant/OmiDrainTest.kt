package com.ericedouard.life.pendant

import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OmiDrainTest {
    @Test fun onlyConfirmedRecorderCanDrain() {
        fun match(saved: String?, vararg seen: String) = seen.firstOrNull { isConfirmedOmi(saved, it) }
        assertEquals(null, match(null))
        assertEquals(null, match(null, "a"))
        assertEquals(null, match(null, "a", "b"))
        assertEquals(null, match("b", "a"))
        assertEquals("b", match("b", "a", "b"))
        assertEquals(null, match(null, "b")) // Dismissed without choosing.
    }

    private fun readBeginBytes(start: Long, count: Int): ByteArray =
        byteArrayOf(0x05) + bigEndian(start) + ByteArray(4) { (count shr (24 - 8 * it)).toByte() }

    @Test fun readBeginArrivingBeforeCharacteristicWriteIsPreserved() = runBlocking {
        val events = GattEvents(timeoutMillis = 1_000L)
        val readBegin = readBeginBytes(start = 42L, count = 3)
        val data = byteArrayOf(0x03, 1, 2, 3)

        // Notification arrives before Android delivers onCharacteristicWrite.
        events.onNotification(readBegin)
        events.onNotification(data)
        events.onWrite(0)

        assertEquals(0, events.awaitWrite())
        assertEquals(OmiNotification.ReadBegin(42L, 3L), OmiNotification.decode(events.awaitNotification()))
        assertEquals(listOf<Byte>(1, 2, 3), (OmiNotification.decode(events.awaitNotification()) as OmiNotification.Data).bytes.toList())
    }

    @Test fun disconnectUnblocksWriteAndNotificationWaits() = runBlocking {
        val events = GattEvents(timeoutMillis = 1_000L)
        val writeWait = async { runCatching { events.awaitWrite() } }
        val notifyWait = async { runCatching { events.awaitNotification() } }
        yield()

        events.onLost()

        val writeError = writeWait.await().exceptionOrNull()
        val notifyError = notifyWait.await().exceptionOrNull()
        assertTrue(writeError is IllegalStateException && writeError.message == "the Omi disconnected")
        assertTrue(notifyError is IllegalStateException && notifyError.message == "the Omi disconnected")
    }
}
