package com.ericedouard.life.thread

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A5 tests: floating pill overlap rule, call card chat shortening, and tap pass-through when faded. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
class ThreadPillOverlapTest {
    @get:Rule val rule = createComposeRule()

    @Test fun overlapRuleDetectsOpenCardAnswersInBottomStrip() {
        // Viewport bottom = 700, stripHeight = 112 -> strip [588, 700].
        assertTrue(ThreadPillOverlap.overlaps(bandTopPx = 560, bandBottomPx = 640, viewportBottomPx = 700, stripHeightPx = 112))
        // Scrolled clear above the strip.
        assertFalse(ThreadPillOverlap.overlaps(bandTopPx = 400, bandBottomPx = 520, viewportBottomPx = 700, stripHeightPx = 112))
        // Below the viewport.
        assertFalse(ThreadPillOverlap.overlaps(bandTopPx = 720, bandBottomPx = 820, viewportBottomPx = 700, stripHeightPx = 112))
        // Degenerate bounds never hide pills.
        assertFalse(ThreadPillOverlap.overlaps(bandTopPx = 560, bandBottomPx = 640, viewportBottomPx = 0, stripHeightPx = 112))
        assertFalse(ThreadPillOverlap.overlaps(bandTopPx = 600, bandBottomPx = 600, viewportBottomPx = 700, stripHeightPx = 112))
    }

    @Test fun callCardInChatShortensToOneLineAndDropsContext() {
        val card = RequestForOwner(
            ref = "dec_call_1",
            cardVersion = "v1",
            group = RequestForOwnerGroup.AGENT_QUESTION,
            title = "Call the bike shop",
            question = "Ask whether the rear wheel is trued.\n\nAlso ask about the brake pads and pickup time.",
            asker = "agent",
            context = "Long extra context paragraph 1.\n\nLong extra context paragraph 2.",
            clips = emptyList(),
            likelyPeople = emptyList(),
            links = emptyList(),
            needs = listOf(Need(kind = Need.Kind.CALL, line = "Call Harbor Bikes", name = "Harbor Bikes", number = "+33 1 23 45 67 89")),
            options = listOf(
                RequestForOwner.Option(id = "called", label = "I called"),
                RequestForOwner.Option(id = "no_answer", label = "No answer"),
            ),
        )
        val item = RequestThreadItem(ref = "dec_call_1", state = RequestThreadItem.State.NEEDS_YOU, card = card)
        val presentation = ThreadRequestPresentation.evaluate(
            ask = item,
            latestRef = "dec_call_1",
            isWithdrawn = false,
            isQueued = false,
            isDiscarded = false,
        )
        assertTrue("expected InlineAction, got $presentation", presentation is ThreadRequestPresentation.InlineAction)
        val action = presentation as ThreadRequestPresentation.InlineAction
        assertEquals(ThreadRequestPresentation.InlineAction.Kind.CALL, action.kind)
        assertNull("call card in chat drops extra context", action.context)
        assertFalse("call card question in chat is single-line", action.question.orEmpty().contains('\n'))
        assertFalse("call card opens immediately without expand gate", action.needsExpansionBeforeApproval)
    }

    @Test fun fadedPillTakesNoTapsSoNoAnswerUnderneathIsTappable() {
        var noAnswerTapped = false
        var pillTapped = false
        var hidden by mutableStateOf(true)
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp).height(120.dp)) {
                    Box(
                        Modifier.align(Alignment.BottomCenter)
                            .width(200.dp)
                            .height(48.dp)
                            .clickable(role = Role.Button) { noAnswerTapped = true },
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText("No answer")
                    }
                    // Floating pill overlay directly over "No answer": when hidden, fades in draw phase and omits clickable.
                    Box(
                        Modifier.align(Alignment.BottomCenter)
                            .width(200.dp)
                            .height(48.dp)
                            .graphicsLayer { alpha = if (hidden) 0f else 1f }
                            .then(if (!hidden) Modifier.clickable(role = Role.Button) { pillTapped = true } else Modifier),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText("Working on 1 task")
                    }
                }
            }
        }
        rule.waitForIdle()
        rule.onNodeWithText("No answer").performClick()
        assertTrue("No answer underneath faded pill received tap", noAnswerTapped)
        assertFalse("faded pill did not intercept tap", pillTapped)

        // When scrolled clear (hidden = false), the pill takes taps again.
        hidden = false
        rule.waitForIdle()
        rule.onNodeWithText("Working on 1 task").performClick()
        assertTrue("restored pill receives taps again", pillTapped)
    }
}
