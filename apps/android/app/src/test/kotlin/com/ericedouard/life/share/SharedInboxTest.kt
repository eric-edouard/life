package com.ericedouard.life.share

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.LifePairing
import com.ericedouard.life.PairLink
import com.ericedouard.life.Pairing
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.pairing.PairDoor
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.thread.FieldWords
import com.ericedouard.life.thread.add
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The iPhone's `SharedInboxTests`, for words. */
class SharedInboxTest {
    @get:Rule val folder = TemporaryFolder()
    private val inbox get() = SharedInbox(File(folder.root, "shares"))

    @Test fun aShareWaitsUntilItIsTaken() {
        assertTrue(inbox.add(" https://a.test\n", now = 1))
        // Another start of the app finds it.
        assertEquals("https://a.test", inbox.waiting().single().words)
        inbox.moveTo(TextFieldState()) { true }
        assertEquals(0, inbox.waiting().size)
    }

    @Test fun sharesInARowAllWaitTheOldestFirst() {
        inbox.add("second", now = 1_797_940_805_000)
        inbox.add("first", now = 1_797_940_800_000)
        assertEquals(listOf("first", "second"), inbox.waiting().map { it.words })
    }

    /** The app ended while it was written. */
    @Test fun aHalfWrittenShareIsNeverSeenAndGoes() {
        File(folder.root, "shares/.1-a").mkdirs()
        File(folder.root, "shares/.1-a/words.txt").writeText("ha")
        assertEquals(0, inbox.waiting().size)
        assertEquals(0, File(folder.root, "shares").list()!!.size)
    }

    @Test fun oneThatCannotBeKeptIsNotSaidKept() {
        // A file where the folder should be: nothing can be written in it.
        folder.newFile("shares")
        assertFalse(inbox.add("words"))
        assertEquals(0, inbox.waiting().size)
    }

    /** The app ended once the field had it and before it was removed. */
    @Test fun oneTakenAgainIsNotDoubled() {
        val field = TextFieldState("Look at this")
        inbox.add("https://a.test")
        repeat(2) { inbox.waiting().forEach { field.add(it.words) } }
        assertEquals("Look at this\n\nhttps://a.test", field.text.toString())
    }

    /** A full disk: the field shows it, and it stays here until its words are written. */
    @Test fun oneTheFieldCouldNotWriteStays() {
        inbox.add("https://a.test")
        val records = MemoryRecords()
        var isFull = true
        val fields = FieldWords(object : AnswerRecords by records {
            override fun write(name: String, text: String) = !isFull && records.write(name, text)
        })
        inbox.moveTo(fields.of(""), fields::keep)
        assertEquals(1, inbox.waiting().size)
        isFull = false
        inbox.moveTo(fields.of(""), fields::keep)
        assertEquals(0, inbox.waiting().size)
        assertEquals("https://a.test", FieldWords(records).of("").text.toString())
    }

    /** Paired, but his thread did not load: "Try again" reads it anew, which empties every field (`App.paired`). */
    @Test fun aShareOutlivesTryAgainAfterAPairing() = runBlocking {
        inbox.add("https://a.test")
        val fields = FieldWords(MemoryRecords())
        var status = PairingStatus()
        var problem: String? = "Your computer did not answer."
        val door = object : PairDoor {
            override suspend fun takesThisPhone(link: PairLink) = true
            override suspend fun pairLife(life: LifePairing) { status = PairingStatus(life = "home.example") }
            override suspend fun pairVoice(voice: Pairing) = Unit
            override suspend fun readThread(): String? { fields.clear(); return problem }
        }
        var offer: PairOffer? = PairOffer(PairLink(LifePairing("https://home.example", "ABC234"), null))
        fun take() { if (canTakeShares(status, isSettingUp = false, offer)) inbox.moveTo(fields.of(""), fields::keep) }

        offer!!.run(door)
        assertTrue(offer!!.isKept && !offer!!.isPaired)
        take()
        problem = null
        offer!!.run(door)
        take()
        assertEquals("", fields.of("").text.toString())
        assertEquals(1, inbox.waiting().size)

        offer = null
        take()
        assertEquals("https://a.test", fields.of("").text.toString())
        assertEquals(0, inbox.waiting().size)
    }

    @Test fun itWaitsForAPairingAndForSetup() {
        val paired = PairingStatus(life = "home.example")
        assertTrue(canTakeShares(paired, isSettingUp = false, offer = null))
        assertFalse(canTakeShares(paired, isSettingUp = true, offer = null))
        assertFalse(canTakeShares(PairingStatus(), isSettingUp = false, offer = null))
    }

    @Test fun whatStaysOutIsSaid() {
        Shared.of(" https://a.test ", hasFile = false).run { assertEquals("https://a.test", words); assertNull(leftOut) }
        Shared.of(null, hasFile = true).run { assertNull(words); assertEquals("Life can’t take files on Android yet.", leftOut) }
        Shared.of("A caption", hasFile = true).run { assertEquals("A caption", words); assertEquals("Life can’t take files on Android yet.", leftOut) }
        for (nothing in listOf(null, " \n")) Shared.of(nothing, hasFile = false).run { assertNull(words); assertEquals("There was nothing Life can take.", leftOut) }
    }
}
