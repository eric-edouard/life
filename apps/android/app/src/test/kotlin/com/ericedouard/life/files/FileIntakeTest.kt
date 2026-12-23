package com.ericedouard.life.files

import com.ericedouard.life.files.FileIntake.LeftOut
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FileIntakeTest {
    @Test fun aPictureIsShrunkNeverEnlarged() {
        assertEquals(3072 to 2304, FileIntake.within(4000, 3000, 3072))
        assertEquals(800 to 600, FileIntake.within(800, 600, 3072))
        assertEquals(1 to 3072, FileIntake.within(1, 100_000, 3072))
    }

    /** The server's own rule for a file of an ask (`AskFile`). */
    @Test fun whatAnotherAppCallsAFileFitsAnAsk() {
        assertEquals("Lease.pdf", FileIntake.plainName(" Lease\n.pdf"))
        assertEquals("File", FileIntake.plainName(null))
        assertEquals("File", FileIntake.plainName("\u0000 "))
        assertEquals(199, FileIntake.plainName("a".repeat(199) + "😀").length)
        assertEquals("text/plain", FileIntake.plainType("Text/Plain; charset=utf-8"))
        for (odd in listOf(null, "", "*/*", "image/", "a b/c", "x/" + "y".repeat(100))) assertEquals("application/octet-stream", FileIntake.plainType(odd))
        assertEquals("Boiler.jpg", FileIntake.jpegName("Boiler.heic"))
        assertEquals("Photo.jpg", FileIntake.jpegName(".heic"))
    }

    /** The name of the copy another app reads: never a way out of its folder. */
    @Test fun aNameIsNeverAPath() {
        assertEquals("Lease.pdf", diskName("Lease.pdf"))
        assertEquals("_.._shared_prefs", diskName("../../shared_prefs").also { assertEquals(false, '/' in it) })
        for (odd in listOf("..", ".", "", " ")) assertEquals("File", diskName(odd))
        assertEquals(".pdf", "x".repeat(300).plus(".pdf").let(::diskName).takeLast(4))
    }

    @Test fun whatStaysOutIsSaidWithWhy() {
        assertNull(FileIntake.toastOf(emptyList()))
        val one = LeftOut("Trip", "Life takes files, not folders.")
        FileIntake.toastOf(listOf(one))!!.run { assertEquals("Trip wasn’t added" to "Life takes files, not folders.", title to detail) }
        FileIntake.toastOf(listOf(one, LeftOut("A.txt", "It is empty.")))!!.run {
            assertEquals("2 files weren’t added", title)
            assertEquals("Trip: Life takes files, not folders.\nA.txt: It is empty.", more)
        }
    }
}
