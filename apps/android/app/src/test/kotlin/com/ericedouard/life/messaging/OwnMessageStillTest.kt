package com.ericedouard.life.messaging

import com.ericedouard.life.cards.AsideLine
import com.ericedouard.life.cards.DraftAside

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.cards.DraftBlock
import com.ericedouard.life.cards.OwnInPlace
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Regression case `own-message-moves-nothing`: nothing moves from his tap on his own message until it went and the draft's
 * card says he answered, in the chat and on the card (the owner, 1 Jan 2027). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OwnMessageStillTest {
    @get:Rule val rule = createComposeRule()

    private fun bounds(tag: String) = rule.onNodeWithTag(tag).getUnclippedBoundsInRoot()

    @Test fun theChatsFootKeepsTheDraftsRoom() {
        var number by mutableIntStateOf(0)
        var share by mutableFloatStateOf(0f)
        var draft by mutableStateOf<Int?>(140)
        var standing by mutableStateOf(emptyList<Int>())
        var landed by mutableStateOf(emptyList<Int>())
        rule.setContent {
            Column(Modifier.testTag("chat")) {
                landed.forEach { Box(Modifier.fillMaxWidth().height(it.dp)) }
                DraftRoom(number, { share }, his = { standing.forEach { Box(Modifier.fillMaxWidth().height(it.dp)) } }) {
                    draft?.let { Box(Modifier.fillMaxWidth().height(it.dp)) }
                }
            }
        }
        val before = bounds("chat")
        fun stands(what: String) {
            rule.waitForIdle()
            assertEquals(what, before, bounds("chat"))
        }
        number = 1; share = 1f; draft = null; standing = listOf(40)
        stands("his message in the draft's place")
        standing = emptyList(); landed = listOf(40)
        stands("it landed")
        standing = listOf(30)
        stands("another under it")
        standing = emptyList(); landed = listOf(40, 30)
        stands("that one landed")
        share = 0f
        rule.waitForIdle()
        assertEquals("given back", 70.dp, bounds("chat").bottom)
    }

    @Test fun hisWordsStandInTheDraftsRoomOnItsCard() {
        val draft = Draft(to = "Ben", channel = "whatsapp", bubbles = listOf("Perfect, see you there at eight", "I'll bring the wine"))
        var own by mutableStateOf<OwnInPlace?>(null)
        var aside by mutableStateOf<DraftAside>(DraftAside.Replaced)
        rule.setContent {
            Column(Modifier.testTag("card")) {
                DraftBlock(draft, card = null, HisClock(ZoneId.of("UTC"), is24Hour = true), DraftDelivery.NotSent, own = own)
                AsideLine(aside)
            }
        }
        val before = bounds("card")
        own = OwnInPlace(listOf("On my way"), isGoing = true)
        rule.waitForIdle()
        val his = rule.onNodeWithText("On my way", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals("going", before, bounds("card"))
        own = OwnInPlace(listOf("On my way"), isGoing = false)
        aside = DraftAside.Ended("You answered Ben", isSent = true)
        rule.waitForIdle()
        rule.onNodeWithText("You answered Ben", useUnmergedTree = true).assertExists()
        assertEquals("answered", before, bounds("card"))
        assertEquals("his words", his, rule.onNodeWithText("On my way", useUnmergedTree = true).getUnclippedBoundsInRoot())
    }
}
