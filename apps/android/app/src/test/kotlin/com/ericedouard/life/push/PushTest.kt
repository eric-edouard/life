package com.ericedouard.life.push

import com.ericedouard.life.answers.PushLevel
import com.google.android.gms.common.ConnectionResult
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

internal const val ID = "9f2c41d07ab35e68"
internal const val OTHER = "0123456789abcdef"

class PushTest {
    @Test fun `a push is read as the relay writes it`() {
        assertEquals(
            Push(PushKind.CARD, ID, PushLevel.TIME_SENSITIVE),
            Push.of(mapOf("kind" to "requestForOwner.new", "level" to "time-sensitive", "pushId" to ID)),
        )
        assertEquals(Push(PushKind.COMPUTER_UPDATE), Push.of(mapOf("kind" to "hostUpdate.available")))
        assertEquals(Push(PushKind.HOST_MOVING), Push.of(mapOf("kind" to "hostMove.started")))
        assertEquals(Push(PushKind.REMOVED, removed = setOf(ID, OTHER)), Push.of(mapOf("kind" to "requestsForOwner.removed", "removed" to "$ID,$OTHER")))
        assertEquals(
            Push(PushKind.CHAT_MESSAGE, ID, PushLevel.ACTIVE),
            Push.of(mapOf("kind" to "chat.message", "level" to "active", "pushId" to ID)),
        )
        assertEquals(
            Push(PushKind.CHAT_MESSAGES_REMOVED, removed = setOf(ID, OTHER)),
            Push.of(mapOf("kind" to "chat.messages.removed", "removed" to "$ID,$OTHER")),
        )
    }

    @Test fun `what is not a push of Life's does nothing`() {
        assertNull(Push.of(emptyMap()))
        assertNull(Push.of(mapOf("kind" to "voice.ready")))
        assertNull(Push.of(mapOf("kind" to "requestForOwner.new")))
        assertNull(Push.of(mapOf("kind" to "thread.answered", "pushId" to "Dinner at eight")))
        assertNull(Push.of(mapOf("kind" to "requestsForOwner.removed", "removed" to "")))
        assertNull(Push.of(mapOf("kind" to "chat.message")))
        assertNull(Push.of(mapOf("kind" to "chat.message", "pushId" to "not-hex")))
        assertNull(Push.of(mapOf("kind" to "chat.messages.removed", "removed" to "")))
    }

    @Test fun `a phone without Google Play services asks Google nothing`() {
        for (none in listOf(ConnectionResult.SERVICE_MISSING, ConnectionResult.SERVICE_INVALID, ConnectionResult.SERVICE_DISABLED)) assertFalse(isPlayServices(none))
        for (some in listOf(ConnectionResult.SUCCESS, ConnectionResult.SERVICE_UPDATING, ConnectionResult.SERVICE_VERSION_UPDATE_REQUIRED)) assertTrue(isPlayServices(some))
    }

    @Test fun `its fixed words are the iPhone's`() {
        val iPhones = File("../../push-relay/apns-request.ts").readText().replace('\'', '’')
        for (kind in PushKind.entries - setOf(PushKind.REMOVED, PushKind.CHAT_MESSAGES_REMOVED)) for (words in listOf(kind.title, kind.body)) {
            assertTrue("${kind.wire}: $words", words.isNotEmpty() && words in iPhones)
        }
    }
}
