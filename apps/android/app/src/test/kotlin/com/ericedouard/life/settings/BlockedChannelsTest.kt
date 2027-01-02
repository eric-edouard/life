package com.ericedouard.life.settings

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.provider.Settings
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.connection.ComputerReach
import com.ericedouard.life.connection.SystemComputerNotice
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.settings.hub.BlockedChannelRows
import com.ericedouard.life.settings.hub.INTERRUPTING_CHANNELS
import com.ericedouard.life.settings.hub.MESSAGE_CHANNELS
import com.ericedouard.life.settings.hub.blockedChannels
import com.ericedouard.life.thread.PhoneRing
import com.ericedouard.life.thread.ReminderRingerStore
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BlockedChannelsTest {
    @get:Rule val rule = createComposeRule()
    private val app: Application = RuntimeEnvironment.getApplication()
    private val manager = app.getSystemService(NotificationManager::class.java)

    private fun channel(id: String, name: String, importance: Int) =
        manager.createNotificationChannel(NotificationChannel(id, name, importance))

    private val ringer = ReminderRingerStore(app.getSharedPreferences("ringer", Context.MODE_PRIVATE))
    private val sounds = NotificationSounds(app, app.getSharedPreferences("sounds", Context.MODE_PRIVATE), { null }) { _, _ -> }

    /** A sound already on this phone. */
    private fun sound(id: String) = File(app.filesDir, "notification-sounds").apply { mkdirs() }.resolve("$id.wav").writeText("made-up audio")

    private fun view(kinds: String, own: String = "{}") = SettingsView.of(
        Json.parseToJsonElement(
            """{"sections":[],"ownSounds":$own,"settings":[{"key":"phone.notificationSounds","label":"Sounds","section":"notifications",
            "control":{"kind":"text"},"default":null,"value":$kinds,"isChanged":true,"sounds":[]}]}""",
        ).jsonObject,
    )

    private fun blocked(view: SettingsView, among: Set<String> = INTERRUPTING_CHANNELS, reminders: List<PhoneRing> = emptyList()) =
        blockedChannels(manager, among, view, sounds, reminders).map { it.id }.toSet()

    private fun ring(sound: String?, alarm: Boolean? = null) = PhoneRing(
        at = "2026-11-19T08:00:00Z", due = "2026-11-19T08:00:00Z", id = "rem_a", pushId = "p1", title = "Call the bakery",
        revision = 1, ring = 0, alarm = alarm, sound = sound,
    )

    // Regression case: android-left-sound-channel-flagged.
    @Test fun aSoundHeLeftSaysNothingAndTheOneHeChoseDoes() {
        sound(DROP)
        sound(KNOCK)
        channel("messages", "Messages", NotificationManager.IMPORTANCE_HIGH)
        channel("messages~$DROP", "Messages: Drop", NotificationManager.IMPORTANCE_NONE)
        channel("messages~$KNOCK", "Messages: Knock", NotificationManager.IMPORTANCE_HIGH)
        assertEquals(setOf("messages~$DROP"), blocked(view("""{"message":"$DROP"}""")))
        for (kinds in listOf("""{"message":"$KNOCK"}""", """{"message":"default"}""", "null", """{"answer":"$DROP"}""")) {
            assertEquals(kinds, emptySet<String>(), blocked(view(kinds)))
        }
    }

    @Test fun aSoundOfAPersonAChatAnAppOrAReminderAheadStillCounts() {
        sound(DROP)
        channel("messages", "Messages", NotificationManager.IMPORTANCE_HIGH)
        channel("messages~$DROP", "Messages: Drop", NotificationManager.IMPORTANCE_NONE)
        channel("reminders", "Reminders", NotificationManager.IMPORTANCE_HIGH)
        channel("reminders~$DROP", "Reminders: Drop", NotificationManager.IMPORTANCE_NONE)
        for (own in listOf(
            """{"people":[{"ref":"person:nora","name":"Nora","sound":"$DROP"}]}""",
            """{"chats":[{"ref":"chat:line|club","name":"Club","source":"line","sound":"$DROP"}]}""",
            """{"sources":{"whatsapp":"$DROP"}}""",
        )) assertEquals(own, setOf("messages~$DROP"), blocked(view("null", own)))
        assertEquals(setOf("reminders~$DROP"), blocked(view("null"), reminders = listOf(ring(DROP))))
        assertEquals(setOf("reminders~$DROP"), blocked(view("""{"reminder":"$DROP"}""")))
        // An alarm never plays it, and Message notifications names messages alone.
        assertEquals(emptySet<String>(), blocked(view("null"), reminders = listOf(ring(DROP, alarm = true), ring(null))))
        assertEquals(emptySet<String>(), blocked(view("""{"reminder":"$DROP"}"""), MESSAGE_CHANNELS, listOf(ring(DROP))))
    }

    @Test fun theOrdinaryChannelAnswersWheneverItIsTheOneThatPlays() {
        channel("messages", "Messages", NotificationManager.IMPORTANCE_HIGH)
        channel("messages~$DROP", "Messages: Drop", NotificationManager.IMPORTANCE_NONE)
        val chosen = view("""{"message":"$DROP"}""")
        // Its file is not here, so the ordinary one plays.
        assertEquals(emptySet<String>(), blocked(chosen))
        sound(DROP)
        assertEquals(setOf("messages~$DROP"), blocked(chosen))
        // Turned down to silence is his choice; off is the one thing to say.
        for ((importance, said) in listOf(NotificationManager.IMPORTANCE_LOW to emptySet<String>(), NotificationManager.IMPORTANCE_NONE to setOf("messages"))) {
            manager.deleteNotificationChannel("messages")
            channel("messages", "Messages", importance)
            assertEquals(said, blocked(chosen))
        }
    }

    // Regression case: android-channel-off-unseen.
    @Test fun onlyTheChannelHeTurnedOffShowsOpensItselfAndGoesOnceBack() {
        channel("messages", "Messages", NotificationManager.IMPORTANCE_HIGH)
        channel("messages~$DROP", "Messages: Drop", NotificationManager.IMPORTANCE_NONE)
        channel("messages-quiet", "Messages, quietly", NotificationManager.IMPORTANCE_LOW)
        channel("sync", "Sync", NotificationManager.IMPORTANCE_NONE)
        sound(DROP)
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this)
        }
        rule.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) { Column { BlockedChannelRows(INTERRUPTING_CHANNELS, view("""{"message":"$DROP"}"""), sounds, ringer) } }
        }
        rule.onAllNodesWithText("Notifications off in Android settings", substring = true).assertCountEquals(1)
        rule.onNodeWithText("Messages: Drop", substring = true).performClick()
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, opened.action)
        assertEquals(app.packageName, opened.getStringExtra(Settings.EXTRA_APP_PACKAGE))
        assertEquals("messages~$DROP", opened.getStringExtra(Settings.EXTRA_CHANNEL_ID))

        rule.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.CREATED
            manager.deleteNotificationChannel("messages~$DROP")
        }
        rule.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        rule.onAllNodesWithText("Notifications off in Android settings", substring = true).assertCountEquals(0)
    }

    @Test fun theComputersNoticeIsNotToldWhileItsChannelIsOff() {
        channel("computer", "Your computer", NotificationManager.IMPORTANCE_NONE)
        assertFalse(SystemComputerNotice(app).post(ComputerReach.Change.Down))
    }

    private companion object {
        const val DROP = "snd_0123456789abcdef"
        const val KNOCK = "snd_fedcba9876543210"
    }
}
