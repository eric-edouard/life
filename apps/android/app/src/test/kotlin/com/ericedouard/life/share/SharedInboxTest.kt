package com.ericedouard.life.share

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.files.FileAbout
import com.ericedouard.life.files.FileItem
import com.ericedouard.life.pairing.PairDoor
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.thread.FieldWords
import com.ericedouard.life.thread.add
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The iPhone's `SharedInboxTests`. */
class SharedInboxTest {
    @get:Rule val folder = TemporaryFolder()
    private val inbox get() = SharedInbox(File(folder.root, "shares"))

    @Test fun aShareWaitsUntilItIsTaken() = runBlocking {
        assertTrue(inbox.add(" https://a.test\n", now = 1))
        // Another start of the app finds it.
        assertEquals("https://a.test", inbox.waiting().single().words)
        inbox.moveTo(TextFieldState(), { true }) { true }
        assertEquals(0, inbox.waiting().size)
    }

    @Test fun sharesInARowAllWaitTheOldestFirst() = runBlocking {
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

    @Test fun oneThatCannotBeKeptIsNotSaidKept() = runBlocking {
        // A file where the folder should be: nothing can be written in it.
        folder.newFile("shares")
        assertFalse(inbox.add("words"))
        assertEquals(0, inbox.waiting().size)
    }

    /** The app ended once the field had it and before it was removed. */
    @Test fun oneTakenAgainIsNotDoubled() = runBlocking {
        val field = TextFieldState("Look at this")
        inbox.add("https://a.test")
        repeat(2) { inbox.waiting().forEach { field.add(it.words!!) } }
        assertEquals("Look at this\n\nhttps://a.test", field.text.toString())
    }

    /** A full disk: the field shows it, and it stays here until its words are written. */
    @Test fun oneTheFieldCouldNotWriteStays() = runBlocking {
        inbox.add("https://a.test")
        val records = MemoryRecords()
        var isFull = true
        val fields = FieldWords(object : AnswerRecords by records {
            override fun write(name: String, text: String) = !isFull && records.write(name, text)
        })
        inbox.moveTo(fields.of(""), fields::keep) { true }
        assertEquals(1, inbox.waiting().size)
        isFull = false
        inbox.moveTo(fields.of(""), fields::keep) { true }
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
        fun take() { if (canTakeShares(status, isSettingUp = false, offer)) inbox.moveTo(fields.of(""), fields::keep) { true } }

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
        assertFalse(canTakeShares(paired, isSettingUp = false, offer = null, hasUnsavedEdit = true))
        assertFalse(canTakeShares(PairingStatus(), isSettingUp = false, offer = null))
    }

    @Test fun filesWaitWithTheWordsInTheirOrder() = runBlocking {
        assertTrue(inbox.add("Look", now = 1) { home -> for (n in 0..1) item(home, n) })
        assertTrue(inbox.add(null, now = 2) { home -> item(home, 2) })
        val (both, alone) = inbox.waiting()
        assertEquals("Look", both.words)
        assertEquals(listOf("0", "1"), both.files.map { it.read()!!.name })
        assertNull(alone.words)
        assertEquals("2", alone.files.single().bytes.readText())
    }

    /** This phone could not move them: the share stays, its words in the field once. */
    @Test fun filesTheTrayCouldNotTakeStay() = runBlocking {
        inbox.add("Look") { home -> item(home, 0) }
        val field = TextFieldState()
        inbox.moveTo(field, { true }) { false }
        inbox.moveTo(field, { true }) { files -> files.single().read()!!.name == "0" }
        assertEquals("Look", field.text.toString())
        assertEquals(0, inbox.waiting().size)
    }

    /** Every file stayed out, or he cancelled. */
    @Test fun aShareOfNothingIsNotKept() = runBlocking {
        assertTrue(inbox.add(null) { it.mkdirs() })
        runCatching { inbox.add("Look") { home -> item(home, 0); throw CancellationException() } }
        assertEquals(0, inbox.waiting().size)
        assertEquals(0, File(folder.root, "shares").list()!!.size)
    }

    private fun item(home: File, n: Int) = FileItem(File(home, FileItem.name(0, n))).run {
        folder.mkdirs()
        bytes.writeText("$n")
        write(FileAbout("$n", "text/plain"))
    }
}
