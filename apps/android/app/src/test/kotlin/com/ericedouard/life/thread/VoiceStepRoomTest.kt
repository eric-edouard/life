package com.ericedouard.life.thread

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.voice.OwnerVoiceRecovery
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Regression case `late-voice-read-moves-nothing`: Life's words are shorter than "Record it, then ask again", so a late read
 * took one more line and pushed what stands below. Real fonts, as only they wrap like the phone's. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class VoiceStepRoomTest {
    @get:Rule val rule = createComposeRule()

    private val why = "Life didn’t know your voice yet, so it did nothing."
    private var width by mutableStateOf(400)
    private var fontScale by mutableStateOf(1f)
    private var now by mutableStateOf<String?>(null)

    // The merged tree: the unmerged one also finds the copies that only keep room.
    private fun bounds(words: String) = rule.onNodeWithText(words).getUnclippedBoundsInRoot()

    @Test fun aLateReadMovesNothingBelowAndTheStepStandsUnderItsWords() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, fontScale)) {
                Column(Modifier.width(width.dp)) {
                    VoiceStepRoom(why, now) { if (now != null) Box(Modifier.testTag("step")) { Pill("Record your voice", primary = false) {} } }
                    BasicText("Below", Modifier.testTag("below"))
                }
            }
        }
        var tookMoreLines = false
        for (scale in listOf(1f, 2f)) for (wide in 280..400 step 10) {
            fontScale = scale
            width = wide
            now = null
            rule.waitForIdle()
            val below = rule.onNodeWithTag("below").getUnclippedBoundsInRoot().top
            val whyHeight = bounds(why).height
            for (words in listOf(OwnerVoiceRecovery.RECORD_MESSAGE, OwnerVoiceRecovery.KNOWN_MESSAGE)) {
                now = words
                rule.waitForIdle()
                val said = bounds(words)
                tookMoreLines = tookMoreLines || said.height > whyHeight
                assertEquals("$words at $wide dp, text x$scale", below, rule.onNodeWithTag("below").getUnclippedBoundsInRoot().top)
                assertEquals("the step under $words", 12f, (rule.onNodeWithTag("step").getUnclippedBoundsInRoot().top - said.bottom).value, 0.5f)
            }
        }
        assertTrue("no width made the late words taller, so this proved nothing", tookMoreLines)
    }
}
