package com.ericedouard.life.dictation

import com.ericedouard.life.dictation.DictationMode.Cloud
import com.ericedouard.life.dictation.DictationMode.Computer
import com.ericedouard.life.dictation.DictationMode.Phone
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DictationRecordingsTest {
    @get:Rule val folder = TemporaryFolder()
    private val dir by lazy { File(folder.root, "dictation") }
    private var now = 1_800_000_000_000L
    private val recordings by lazy { DictationRecordings(dir) { now } }
    private val a = DictationPairing("life-a", "voice-a")
    private val b = DictationPairing("life-b", "voice-b")
    private val day = 86_400_000L

    private fun recorded(mode: DictationMode = Phone, target: String = "ask", pairing: DictationPairing? = a) =
        recordings.begin(mode, target, pairing).also { recordings.sound(it.id).writeBytes(byteArrayOf(1, 2)) }

    @Test fun `one is offered only in its field, under its choice and to its computer`() {
        val one = recorded(Computer)
        assertEquals(one, recordings.latest("ask", Computer, a))
        assertNull(recordings.latest("chat", Computer, a))
        assertNull(recordings.latest("ask", Phone, a))
        assertNull(recordings.latest("ask", Cloud, a))
        assertNull(recordings.latest("ask", Computer, b))
        assertNull(recordings.latest("ask", Computer, null))
        assertEquals("after a restart", one, DictationRecordings(dir) { now }.latest("ask", Computer, a))
        assertArrayEquals(byteArrayOf(1, 2), recordings.read(one.id))
    }

    @Test fun `the phone's own is offered whatever computer is paired, and still names its own`() {
        val one = recorded(Phone)
        assertEquals(a, recordings.latest("ask", Phone, b)?.pairing)
        assertEquals(one, recordings.latest("ask", Phone, null))
    }

    @Test fun `he is told what he can still do, and it never moves to another choice`() {
        val one = recorded(Computer)
        assertEquals("To try it again, open the field you spoke it in.", one.stillPossible(Computer, a))
        assertTrue("set Dictation back to your computer" in one.stillPossible(Phone, a))
        assertTrue("can’t be tried again" in one.stillPossible(Computer, b))
        assertTrue("can’t be tried again" in one.stillPossible(Phone, null))
        assertEquals("the phone's own needs no computer", "To try it again, open the field you spoke it in.", recorded(Phone).stillPossible(Phone, null))
    }

    @Test fun `the newest first, and one without a sound is offered to no one`() {
        recorded()
        now += 1
        val newer = recorded()
        now += 1
        recordings.begin(Phone, "ask", a)
        assertEquals(newer, recordings.latest("ask", Phone, a))
        recordings.delete(newer.id)
        assertNull(recordings.read(newer.id))
        assertEquals(1, recordings.waiting().size)
    }

    @Test fun `none goes before he had a day's notice`() {
        val one = recorded(Cloud, "a chat he left")
        now += 6 * day - 1
        assertTrue(recordings.goingSoon().isEmpty())
        now += 1
        assertEquals(listOf(one), recordings.goingSoon())
        // The app wasn't opened for a month: it still waits for him to be told.
        now += 30 * day
        assertEquals(listOf(one), recordings.goingSoon())
        recordings.told(one)
        assertTrue("said once", recordings.goingSoon().isEmpty())
        now += day - 1
        assertEquals(1, recordings.waiting().size)
        now += 1
        assertTrue(recordings.waiting().isEmpty())
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test fun `told in time, it goes on its seventh day`() {
        val one = recorded()
        now += 6 * day
        recordings.told(one)
        now += day - 1
        assertEquals(1, recordings.waiting().size)
        now += 1
        assertTrue(recordings.waiting().isEmpty())
    }
}
