package com.ericedouard.life.settings

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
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

    // Regression case: android-channel-off-unseen.
    @Test fun onlyTheChannelHeTurnedOffShowsOpensItselfAndGoesOnceBack() {
        channel("messages", "Messages", NotificationManager.IMPORTANCE_HIGH)
        channel("messages~snd_0123456789abcdef", "Messages: Drop", NotificationManager.IMPORTANCE_NONE)
        channel("messages-quiet", "Messages, quietly", NotificationManager.IMPORTANCE_LOW)
        channel("sync", "Sync", NotificationManager.IMPORTANCE_NONE)
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this)
        }
        rule.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) { Column { BlockedChannelRows(INTERRUPTING_CHANNELS) } }
        }
        rule.onAllNodesWithText("Notifications off in Android settings", substring = true).assertCountEquals(1)
        rule.onNodeWithText("Messages: Drop", substring = true).performClick()
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, opened.action)
        assertEquals(app.packageName, opened.getStringExtra(Settings.EXTRA_APP_PACKAGE))
        assertEquals("messages~snd_0123456789abcdef", opened.getStringExtra(Settings.EXTRA_CHANNEL_ID))

        rule.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.CREATED
            manager.deleteNotificationChannel("messages~snd_0123456789abcdef")
        }
        rule.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        rule.onAllNodesWithText("Notifications off in Android settings", substring = true).assertCountEquals(0)
    }

    @Test fun theComputersNoticeIsNotToldWhileItsChannelIsOff() {
        channel("computer", "Your computer", NotificationManager.IMPORTANCE_NONE)
        assertFalse(SystemComputerNotice(app).post(ComputerReach.Change.Down))
    }
}
