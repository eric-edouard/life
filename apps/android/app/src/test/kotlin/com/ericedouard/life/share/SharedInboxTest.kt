package com.ericedouard.life.share

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.thread.add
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
        val share = inbox.waiting().single()
        assertEquals("https://a.test", share.words)
        inbox.remove(share)
        assertEquals(0, inbox.waiting().size)
    }

    @Test fun sharesInARowAllWaitTheOldestFirst() {
        inbox.add("second", now = 1_797_940_805_000)
        inbox.add("first", now = 1_797_940_800_000)
        assertEquals(listOf("first", "second"), inbox.waiting().map { it.words })
    }

    /** The app ended while it was written. */
    @Test fun aHalfWrittenShareIsNeverSeen() {
        File(folder.root, "shares/.1-a").mkdirs()
        File(folder.root, "shares/.1-a/words.txt").writeText("ha")
        assertEquals(0, inbox.waiting().size)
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

    @Test fun whatStaysOutIsSaid() {
        Shared.of(" https://a.test ", hasFile = false).run { assertEquals("https://a.test", words); assertNull(leftOut) }
        Shared.of(null, hasFile = true).run { assertNull(words); assertEquals("Life can’t take files on Android yet.", leftOut) }
        Shared.of("A caption", hasFile = true).run { assertEquals("A caption", words); assertEquals("Life can’t take files on Android yet.", leftOut) }
        for (nothing in listOf(null, " \n")) Shared.of(nothing, hasFile = false).run { assertNull(words); assertEquals("There was nothing Life can take.", leftOut) }
    }
}
