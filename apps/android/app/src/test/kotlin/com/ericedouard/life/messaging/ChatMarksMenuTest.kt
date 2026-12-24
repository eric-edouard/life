package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ChatOpen
import com.ericedouard.life.connector.ChatRow
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Covers A198 menu metadata and A235/A207 `ChatInfo` section heading helpers. */
class ChatMarksMenuTest {
    private fun row(open: ChatOpen? = null) = ChatRow(
        ref = "chat:whatsapp|33600000001@s.whatsapp.net",
        source = "whatsapp",
        name = "Ben",
        last = ChatRow.Last(id = "m1", at = Instant.EPOCH, preview = "Hi"),
        open = open,
    )

    @Test fun chatInfoHeadingMatchesReceiptsAvailability() {
        assertEquals("Only in Life", chatInfoHeading(receiptNote = null))
        assertEquals("Chat settings", chatInfoHeading(receiptNote = "Marks read on WhatsApp"))
    }

    @Test fun chatRowCarriesOpenInAppOnlyWhenPresent() {
        assertNull(row(open = null).open)
        val link = ChatOpen("Open in WhatsApp", "whatsapp://send?phone=33600000001")
        assertEquals(link, row(open = link).open)
    }
}
