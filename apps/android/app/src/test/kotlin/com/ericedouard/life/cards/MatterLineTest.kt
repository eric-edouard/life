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
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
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

    @Test fun aShortenedCardsHeaderOpensTheWholeRequestWithOrWithoutItsTitle() {
        var opened = 0
        rule.setContent {
            Column(Modifier.width(360.dp)) {
                ViewRequestHeader("Call North Pier Bikes") { opened++ }
                ViewRequestHeader(null) { opened++ }
            }
        }
        rule.onNodeWithText("Call North Pier Bikes").assertHeightIsAtLeast(48.dp).performClick()
        rule.onAllNodesWithText("View request\u00A0↗").assertCountEquals(2)[1].assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(2, opened)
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

    @Test fun longMatterNameCapsAtTwoLinesNormallyAndWrapsFullyAtAccessibilityScale() {
        // Explicit line breaks ensure deterministic multi-line layout under Robolectric's headless font metrics.
        val longName = "Coordinate autumn coastal train tickets\nluggage lockers at south exit\nbike rental pickup\nreturn seats on Friday"
        var normalHeight = 0f
        var accessibleHeight = 0f
        rule.setContent {
            Column {
                CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                    Box(Modifier.width(260.dp)) {
                        MatterPartLine(longName) {}
                    }
                }
                CompositionLocalProvider(LocalDensity provides Density(1f, 1.5f)) {
                    Box(Modifier.width(260.dp)) {
                        MatterPartLine(longName) {}
                    }
                }
            }
        }
        rule.waitForIdle()
        val nodes = rule.onAllNodesWithContentDescription("Part of $longName").fetchSemanticsNodes()
        assertEquals(2, nodes.size)
        normalHeight = nodes[0].boundsInRoot.height
        accessibleHeight = nodes[1].boundsInRoot.height
        assertTrue("normal scale caps at 2 lines (<= 44px), got $normalHeight", normalHeight <= 44f)
        assertTrue(
            "accessibility scale wraps all 4 lines ($accessibleHeight) taller than 2-line cap ($normalHeight)",
            accessibleHeight > normalHeight * 2f,
        )
    }
}
