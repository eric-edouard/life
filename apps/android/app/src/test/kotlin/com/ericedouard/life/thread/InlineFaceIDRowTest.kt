package com.ericedouard.life.thread

import android.app.KeyguardManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.Lifecycle
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.cards.OwnerPrompt
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The check inside an answer on a phone with no screen lock: his Try again moves nothing, and a lock set since asks nothing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InlineFaceIDRowTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val live = LiveAnswer().apply { draw(MainSessionLine.FaceID("dec_1", "v1")) }
    private val check = live.faceID!!
    private var checks = 0
    private var outcome = CompletableDeferred<Outcome.NotPassed>()

    private fun show() = rule.setContent {
        Column {
            InlineFaceIDRow(live, { _, _ ->
                checks++
                check.refused(outcome.await())
                false
            })
            Box(Modifier.testTag("foot"))
        }
    }

    private fun ends(why: Outcome.NotPassed) {
        rule.runOnIdle { outcome.complete(why) }
        rule.waitUntil { check.phase == InlineFaceID.Phase.NotConfirmed }
        rule.waitForIdle()
    }

    private fun tryAgain() {
        outcome = CompletableDeferred()
        rule.onNodeWithText("Try again").performClick()
        rule.waitForIdle()
    }

    private fun foot() = rule.onNodeWithTag("foot").getUnclippedBoundsInRoot().top

    private fun isSaid(words: String) = runCatching { rule.onNodeWithText(words).assertExists() }.isSuccess

    @Test fun tryAgainMovesNothingAndWhatLeftTakesNoTap() {
        show()
        ends(OwnerPrompt.noScreenLock)
        val foot = foot()
        val settings = rule.onNodeWithText(SETTINGS).getUnclippedBoundsInRoot()

        tryAgain()
        assertEquals(2, checks)
        assertEquals("confirming", foot, foot())
        assertEquals(listOf(false, false, false), listOf(OwnerPrompt.noScreenLock.why, SETTINGS, "Try again").map(::isSaid))
        // One px a dp on this screen.
        rule.onRoot().performTouchInput { click(Offset((settings.left + settings.right).value / 2, (settings.top + settings.bottom).value / 2)) }
        rule.waitForIdle()
        assertNull(shadowOf(rule.activity).peekNextStartedActivity())
        assertEquals(2, checks)

        ends(OwnerPrompt.stopped)
        assertEquals("cancelled", foot, foot())
        assertEquals(listOf(false, false, true), listOf(OwnerPrompt.noScreenLock.why, SETTINGS, "Try again").map(::isSaid))
    }

    @Test fun aLockSetSinceEndsTheLineAndWaitsForHisTap() {
        show()
        ends(OwnerPrompt.noScreenLock)
        val foot = foot()
        comeBack()
        assertEquals("still none", true, isSaid(SETTINGS))

        shadowOf(rule.activity.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(true)
        comeBack()
        assertEquals(listOf(false, false, true), listOf(OwnerPrompt.noScreenLock.why, SETTINGS, "Try again").map(::isSaid))
        assertEquals("the line gone", foot, foot())
        assertEquals("asked by itself", 1, checks)

        tryAgain()
        assertEquals(2, checks)
    }

    private fun comeBack() {
        rule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.waitForIdle()
    }

    private companion object {
        const val SETTINGS = "Open security settings"
    }
}
