package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Test

/** What Android calls each network, held as it was before the names came from the server's own entries. */
class NetworkNameTest {
    @Test
    fun `each network keeps its name, and an unknown one is said by its own`() {
        val names = mapOf(
            "whatsapp" to "WhatsApp", "imessage" to "iMessage", "messenger" to "Messenger", "instagram" to "Instagram",
            "linkedin" to "LinkedIn", "telegram" to "Telegram", "line" to "LINE", "gmail" to "Mail", "mail" to "Mail",
            "newer" to "Newer", null to "The chat",
        )
        assertEquals(names, names.keys.associateWith(NetworkName::of))
    }
}
