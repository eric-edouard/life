package com.ericedouard.life.pendant

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GattEventsTest {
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
        assertTrue(writeError is LinkLost)
        assertTrue(notifyError is LinkLost)
    }

    @Test fun whatRunsWhileTheLinkIsUpEndsWithIt() = runBlocking {
        val events = GattEvents(timeoutMillis = 1_000L)
        assertEquals("done before the link drops", 3, events.whileUp { 3 })
        val held = async { runCatching { events.whileUp { awaitCancellation() } } }
        yield()
        events.onLost()
        assertTrue(held.await().exceptionOrNull() is LinkLost)
    }

    @Test fun whatIsHeardByItselfIsNoAnswer() = runBlocking {
        val events = GattEvents(timeoutMillis = 1_000L)
        val taps = mutableListOf<List<Byte>>()
        events.listeners[OmiGatt.button] = { taps += it.toList() }
        events.notificationCharacteristics.add(OmiGatt.storageControl)
        events.onNotification(byteArrayOf(1, 0, 0, 0), OmiGatt.button)
        events.onNotification(byteArrayOf(7), OmiGatt.storageControl)
        assertEquals(listOf(listOf<Byte>(1, 0, 0, 0)), taps)
        assertEquals(7.toByte(), events.awaitNotification().single())
    }

    @Test fun aLateReadIsNeverTheNextOnes() = runBlocking {
        val events = GattEvents(timeoutMillis = 1_000L)
        events.onRead(byteArrayOf(1))
        events.forgetReads()
        events.onRead(byteArrayOf(87))
        assertEquals(87.toByte(), events.awaitRead()?.single())
    }
}
