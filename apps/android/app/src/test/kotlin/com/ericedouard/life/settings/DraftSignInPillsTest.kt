package com.ericedouard.life.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.DraftSignIn
import com.ericedouard.life.settings.phone.StepSheetPills
import com.ericedouard.life.settings.phone.resolveStepSheetStage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The two buttons of a draft's sign-in at the computer. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DraftSignInPillsTest {
    @get:Rule val rule = createComposeRule()

    private fun google(status: MacStep.Status) =
        SettingsView(
            sections = emptyList(), settings = emptyList(),
            macSteps = listOf(MacStep("google", "Google sign-in", section = "host", status = status, canOpen = true)),
        )

    private fun stage(signIn: DraftSignIn, status: MacStep.Status, isOutOfReach: Boolean = false, isOpening: Boolean = false) = resolveStepSheetStage(
        "google", google(status), isOutOfReach, hasOpened = false, isRepair = false, didNotHold = false,
        system = ComputerSystem.Mac, isOpening = isOpening, draftSignIn = signIn,
    )

    /** From the first tap to the sign-in, neither button takes the other's place, and each keeps doing its one thing. */
    @Test fun bothButtonsKeepTheirPlacesInEveryState() {
        val fresh = DraftSignIn("ana@example.test")
        val asked = fresh.opened(google(MacStep.Status.Broken))
        val stages = listOf(
            stage(fresh, MacStep.Status.Broken),
            stage(fresh, MacStep.Status.Broken, isOpening = true),
            stage(asked, MacStep.Status.Waiting),
            stage(asked, MacStep.Status.Waiting, isOpening = true),
            stage(asked, MacStep.Status.Waiting, isOutOfReach = true),
            stage(asked, MacStep.Status.Done),
        )
        var shown by mutableStateOf(stages.first())
        val taps = mutableListOf<String>()
        rule.setContent { Column { StepSheetPills(shown, onBack = { taps += "back" }) { taps += "open" } } }
        fun tap(words: String) = rule.onNodeWithText(words, useUnmergedTree = true).run {
            performClick()
            getUnclippedBoundsInRoot().top
        }
        val places = stages.map {
            shown = it
            rule.waitForIdle()
            tap("Back to the draft") to tap(it.buttonLabel!!)
        }
        assertEquals(List(stages.size) { places.first() }, places)
        assertEquals(List(stages.size) { listOf("back", "open") }.flatten(), taps)
    }
}
