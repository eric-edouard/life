package com.ericedouard.life.cards

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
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
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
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

    @Test fun matterLineIsDirectlyUnderTitleAppearsOnceAndOpensMatter() {
        var opened = false
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Column(Modifier.width(360.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    RequestCardHeader(
                        title = "Confirm Tuesday ferry",
                        matterLine = { MatterPartLine("Sort out the summer train trip") { opened = true } },
                    )
                    BasicText("Should we book the early boat?", style = body(Brand.current.ink))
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
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Column(Modifier.width(360.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    RequestCardHeader(title = "Confirm Tuesday ferry", matterLine = null)
                    BasicText("Should we book the early boat?", style = body(Brand.current.ink))
                }
            }
        }
        rule.waitForIdle()
        val titleBounds = rule.onNodeWithText("Confirm Tuesday ferry").fetchSemanticsNode().boundsInRoot
        val questionBounds = rule.onNodeWithText("Should we book the early boat?").fetchSemanticsNode().boundsInRoot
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

    @Test fun longMatterNameCapsAtTwoLinesNormally() {
        val longName = "Coordinate the autumn coastal train tickets, luggage lockers, and bike rental with everyone before Friday"
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(260.dp)) {
                    MatterPartLine(longName) {}
                }
            }
        }
        rule.waitForIdle()
        val normalHeight = rule.onNodeWithContentDescription("Part of $longName").fetchSemanticsNode().boundsInRoot.height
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
        assertTrue("accessibility scale wraps in full (> 100px), got $accessibleHeight", accessibleHeight > 100f)
    }
}
