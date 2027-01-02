package com.ericedouard.life.signin

import android.content.Intent
import android.provider.Settings
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.cards.OwnerPrompt
import kotlinx.coroutines.MainScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What he picked from an import, through a check that did not pass: kept, and saved by his next tap alone. */
@RunWith(RobolectricTestRunner::class)
// Wider than 320 dp, Robolectric lays out any dialog holding a text field without end (robolectric#8460).
@Config(sdk = [34], qualifiers = "w320dp-h915dp-mdpi")
class LoginImportReviewTest {
    @get:Rule val rule = createComposeRule()
    private var hasLock = true
    private var outcome: Outcome = passed()
    private var asked = 0
    private var done: ImportBatchResult? = null
    private val saved = SavedLogins(FakePreferences(), MadeUpKey(), { hasLock }, MainScope()) { _, _ ->
        asked++
        outcome
    }

    /** The save runs off the main thread: what it ends on comes a moment later. */
    private fun comes(words: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(words).fetchSemanticsNodes().isNotEmpty() }

    private fun show() = rule.setContent {
        val logins = listOf("one", "two").map { ImportCandidate("$it.example.test", "sam", "made-up-pass") }
        LoginImportReviewDialog(saved, ImportParseResult(logins, 0, 0, false), isFile = false, onDismiss = {}) { done = it }
    }

    @Test fun aCancelKeepsWhatHePickedAndSaysNothing() {
        show()
        rule.onNodeWithText("one.example.test").performClick()
        outcome = Outcome.NotPassed.cancelled
        rule.onNodeWithText("Save 1 login").performClick()
        rule.waitUntil(5_000) { asked == 1 }
        comes("Save 1 login")
        assertNull(done)
        rule.onNodeWithText("1 selected").assertIsDisplayed()
        outcome = passed()
        rule.waitForIdle()
        assertEquals(1, asked)
        rule.onNodeWithText("Save 1 login").performClick()
        rule.waitUntil(5_000) { done != null }
        assertEquals(1, done?.saved)
    }

    @Test fun aMissingScreenLockOpensItsSettingsAndAnUnknownFailureDoesNot() {
        show()
        outcome = OwnerPrompt.stopped
        rule.onNodeWithText("Save 2 logins").performClick()
        comes("Nothing was saved. Try again.")
        hasLock = false
        rule.onNodeWithText("Save 2 logins").performClick()
        comes("Set a screen lock, then save again.")
        rule.onNodeWithText("Open security settings").performClick()
        val opened: Intent? = shadowOf(RuntimeEnvironment.getApplication()).nextStartedActivity
        assertEquals(Settings.ACTION_SECURITY_SETTINGS, opened?.action)
        assertNull(done)
        assertEquals(1, asked)
    }
}
