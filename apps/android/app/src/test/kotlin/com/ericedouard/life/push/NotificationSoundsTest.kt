package com.ericedouard.life.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.content.FileProvider
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.settings.SettingsView
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

/** Which sound a notification plays, and the channel Android plays it from. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotificationSoundsTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val held = mutableSetOf(DROP)
    private val asked = mutableListOf<String>()
    private val sounds = NotificationSounds(context, context.getSharedPreferences("sounds", Context.MODE_PRIVATE), { CREDENTIALS }) { id: String, to: File ->
        asked += id
        if (id !in held) error("no such sound")
        to.writeText("made-up audio")
    }

    /** FileProvider keeps the first files folder it saw for the whole run, and each test here has its own. */
    @Before fun forgetFolders() {
        ReflectionHelpers.getStaticField<MutableMap<*, *>>(FileProvider::class.java, "sCache").clear()
    }

    private fun view(value: String) = SettingsView.of(
        Json.parseToJsonElement(
            """{"sections":[],"settings":[{"key":"phone.notificationSounds","label":"Sounds","section":"notifications",
            "control":{"kind":"text"},"default":null,"value":$value,"isChanged":true,"sounds":[{"id":"$DROP","name":"Drop"}]}]}""",
        ).jsonObject,
    )

    private fun choose(value: String) = sounds.follow(view(value), CREDENTIALS.endpoint.origin, CREDENTIALS.endpoint.clientId)

    private fun ordinary(importance: Int = NotificationManager.IMPORTANCE_HIGH) =
        "messages".also { manager.createNotificationChannel(NotificationChannel(it, "Messages", importance)) }

    @Test fun theNarrowestChoiceWins() {
        assertNull(sounds.soundOf(null, PushKind.CHAT_MESSAGE.wire))
        choose("""{"message":"$DROP","request":"default","answer":"$DROP"}""")
        assertEquals(DROP, sounds.soundOf(null, PushKind.CHAT_MESSAGE.wire))
        assertEquals("default", sounds.soundOf("default", PushKind.CHAT_MESSAGE.wire))
        assertEquals("default", sounds.soundOf(null, PushKind.CARD.wire, isDraftReady = true))
        assertEquals(DROP, sounds.soundOf(null, PushKind.FAILED.wire))
        assertNull(sounds.soundOf(null, PushKind.HEARD.wire))
        // Another computer's choices are not this one's.
        sounds.follow(view("""{"message":"$DROP"}"""), "https://other.example", "client")
        assertNull(sounds.soundOf(null, PushKind.CHAT_MESSAGE.wire))
        choose("null")
        assertNull(sounds.soundOf(null, PushKind.CHAT_MESSAGE.wire))
    }

    @Test fun aSoundHasItsOwnChannelOnceItsFileIsHere() = runBlocking {
        choose("""{"message":"$DROP"}""")
        assertEquals("messages", sounds.channel(ordinary(), DROP))
        sounds.fetch(listOf(DROP, DROP, null, "default", "../$DROP"))
        assertEquals(listOf(DROP), asked)
        val made = manager.getNotificationChannel(sounds.channel(ordinary(), DROP))
        assertEquals("messages~$DROP", made.id)
        assertEquals("Messages: Drop", made.name)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, made.importance)
        assertTrue(made.sound.toString().endsWith("/notification-sounds/$DROP.wav"))
        // None chosen, the system's own, or one Life could not give: the ordinary channel.
        sounds.fetch(listOf(OTHER))
        for (sound in listOf(null, "default", OTHER)) assertEquals("messages", sounds.channel(ordinary(), sound))

        sounds.clear()
        assertNull(manager.getNotificationChannel("messages~$DROP"))
        assertEquals("messages", sounds.channel(ordinary(), DROP))
    }

    @Test fun theOrdinaryChannelStaysHisSwitch() = runBlocking {
        sounds.fetch(listOf(DROP))
        sounds.channel(ordinary(), DROP)
        // Turned down or off since, in Android's settings.
        for (importance in listOf(NotificationManager.IMPORTANCE_LOW, NotificationManager.IMPORTANCE_NONE)) {
            manager.deleteNotificationChannel("messages")
            assertEquals("messages", sounds.channel(ordinary(importance), DROP))
        }
    }

    private companion object {
        const val DROP = "snd_0123456789abcdef"
        const val OTHER = "snd_ffffffffffffffff"
        val CREDENTIALS = LifeCredentials(
            LifeEndpoint("https://home.example", "client", "https://home.example/token", "https://home.example/mcp"),
            LifeTokens("access", "refresh", 1), "one",
        )
    }
}
