package com.ericedouard.life.cards

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.auth.SiteSignIns
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A4 matter line tests: placement directly under title, single occurrence, no-matter parity, unnamed fallback, wrapping, and tap. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
class MatterLineTest {
    @get:Rule val rule = createComposeRule()

    private fun sampleAsk(title: String = "Confirm Tuesday ferry", question: String = "Should we book the early boat?") =
        RequestThreadItem(
            ref = "dec_a4_test",
            state = RequestThreadItem.State.NEEDS_YOU,
            card = RequestForOwner(
                ref = "dec_a4_test",
                title = title,
                question = question,
                options = emptyList(),
            ),
        )

    @Test fun matterLineIsDirectlyUnderTitleAppearsOnceAndOpensMatter() {
        var opened = false
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val answers = Answers(scope) { null }
        val signIns = SiteSignIns(scope) { null }
        val ask = sampleAsk()
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp)) {
                    RequestCard(
                        ask = ask,
                        answers = answers,
                        cardNow = { ask.card },
                        check = {},
                        discard = {},
                        signIns = signIns,
                        refresh = {},
                        matterLine = { MatterPartLine("Sort out the summer train trip") { opened = true } },
                    )
                }
            }
        }
        rule.waitForIdle()
        rule.onAllNodesWithContentDescription("Part of Sort out the summer train trip").assertCountEquals(1)
        val titleBounds = rule.onNodeWithText("Confirm Tuesday ferry").fetchSemanticsNode().boundsInRoot
        val matterBounds = rule.onNodeWithContentDescription("Part of Sort out the summer train trip").fetchSemanticsNode().boundsInRoot
        val questionBounds = rule.onNodeWithText("Should we book the early boat?").fetchSemanticsNode().boundsInRoot

        assertEquals("matter line sits 8 dp directly under title", 8f, matterBounds.top - titleBounds.bottom, 1f)
        assertTrue("matter line sits above the question body", matterBounds.bottom < questionBounds.top)

        rule.onNodeWithContentDescription("Part of Sort out the summer train trip").performClick()
        assertTrue("tapping matter line opens the matter", opened)
    }

    @Test fun requestWithoutMatterHasNoExtraGapBetweenTitleAndQuestion() {
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val answers = Answers(scope) { null }
        val signIns = SiteSignIns(scope) { null }
        val ask = sampleAsk()
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp)) {
                    RequestCard(
                        ask = ask,
                        answers = answers,
                        cardNow = { ask.card },
                        check = {},
                        discard = {},
                        signIns = signIns,
                        refresh = {},
                        matterLine = null,
                    )
                }
            }
        }
        rule.waitForIdle()
        val titleBounds = rule.onNodeWithText("Confirm Tuesday ferry").fetchSemanticsNode().boundsInRoot
        val questionBounds = rule.onNodeWithText("Should we book the early boat?").fetchSemanticsNode().boundsInRoot
        // RequestCard's outer Column uses Arrangement.spacedBy(10.dp).
        assertEquals("no matter adds zero extra gap", 10f, questionBounds.top - titleBounds.bottom, 1f)
    }

    @Test fun unnamedMatterFallsBackToPartOfAMatter() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp)) {
                    MatterPartLine("   ") {}
                }
            }
        }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Part of a matter").assertExists()
    }

    @Test fun longMatterNameCapsAtTwoLinesNormallyAndWrapsFullyAtAccessibilityScale() {
        val longName = "Coordinate the autumn coastal train tickets, luggage lockers, and bike rental with everyone before Friday"
        var normalHeight = 0f
        var accessibleHeight = 0f
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(260.dp)) {
                    MatterPartLine(longName) {}
                }
            }
        }
        rule.waitForIdle()
        normalHeight = rule.onNodeWithContentDescription("Part of $longName").fetchSemanticsNode().boundsInRoot.height
        // 2 lines at 20.sp line height = 40 px.
        assertTrue("normal scale caps at 2 lines (~40px), got $normalHeight", normalHeight <= 44f)
    }

    @Test fun longMatterNameWrapsInFullAtAccessibilityScale() {
        val longName = "Coordinate the autumn coastal train tickets, luggage lockers, and bike rental with everyone before Friday"
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1.5f)) {
                Box(Modifier.width(260.dp)) {
                    MatterPartLine(longName) {}
                }
            }
        }
        rule.waitForIdle()
        val accessibleHeight = rule.onNodeWithContentDescription("Part of $longName").fetchSemanticsNode().boundsInRoot.height
        // At 1.5f fontScale, 2 lines would be ~60px; full wrap across 5+ lines is much taller.
        assertTrue("accessibility scale wraps in full (> 100px), got $accessibleHeight", accessibleHeight > 100f)
    }
}
