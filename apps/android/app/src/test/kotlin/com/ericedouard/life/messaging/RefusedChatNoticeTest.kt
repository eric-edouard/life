package com.ericedouard.life.messaging

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import com.ericedouard.life.MainActivity
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RefusedChatNoticeTest {
    private val app: Application = RuntimeEnvironment.getApplication()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val credentials = LifeCredentials(
        LifeEndpoint("https://home.example", "client", "https://home.example/token", "https://home.example/mcp"),
        LifeTokens("access", "refresh", 1), "p2",
    )

    private fun shown(): Notification = manager.activeNotifications.single().notification

    @Test fun `it opens Life alone, offers no button, and stays private on a locked phone`() {
        for (pairing in listOf(credentials, null)) {
            SystemChatNotices(app) { pairing }.postRefused("0123456789abcdef", "Not sent", "Made up\nYou wrote: “On my way”")
            val notice = shown()
            val open = shadowOf(notice.contentIntent).savedIntent
            assertEquals(MainActivity::class.java.name, open.component?.className)
            assertNull(open.data)
            assertNull(open.extras)
            assertNull(notice.actions)
            assertEquals(Notification.VISIBILITY_PRIVATE, notice.visibility)
            assertTrue(notice.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().endsWith("“On my way”"))
        }
    }

    @Test fun `a result of the current pairing still opens its chat`() {
        SystemChatNotices(app) { credentials }.postResult("0123456789abcdef", "chat:whatsapp|c1", "Not sent", "Made up", isActive = true)
        assertEquals("chat:whatsapp|c1", shadowOf(shown().contentIntent).savedIntent.data?.getQueryParameter("ref"))
    }
}
