package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.OptionButton
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Regression case `draft-send-moves-nothing`: a translated draft of three, sent after an hour of quiet, stands still from
 * his tap on, each bubble with its translation. Real fonts: with stub ones "Send" is narrower than its spinner. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DraftSendStillTest {
    @get:Rule val rule = createComposeRule()

    private val words = listOf("Perfecto, nos vemos allí a las ocho", "Yo llevo el vino y algo de postre para todos", "Guárdame un sitio, por favor")
    private val english = listOf("Perfect, see you there at eight", "I'll bring the wine and some dessert for everyone", "Save me a seat, please")
    private val draft = Draft(to = "Ana", channel = "instagram", bubbles = words, translations = english)
    private val tappedAt = Instant.parse("2026-12-09T12:00:00Z")
    private val before = ChatMessage("msg:instagram|1", "chat:instagram|a", tappedAt.minusSeconds(6_000), fromMe = false, text = "Dinner at 8 tonight?")
    private val answers = DraftAnswers(
        listOf(RequestForOwner.Option("send", "Send", outgoing = true), RequestForOwner.Option("discard", "Discard", discards = true)),
    )
    private val pictures = ChatPictures(api = { null }, decode = { null })

    private var landed by mutableStateOf(0)
    private var delivery by mutableStateOf<DraftDelivery>(DraftDelivery.NotSent)
    private var status by mutableStateOf<String?>(null)
    private var bar by mutableStateOf<DraftBarState>(DraftBarState.Open())

    /** Where each bubble, Send and the foot's end stand. */
    private fun places(button: String, withSend: Boolean = true) = (words + english + listOfNotNull(button.takeIf { withSend })).map { rule.onNodeWithText(it, useUnmergedTree = true).getUnclippedBoundsInRoot() } +
        rule.onNodeWithTag("foot").getUnclippedBoundsInRoot().run { copy(top = bottom) }

    @Test fun nothingMovesAsEachBubbleGoesAndLands() = sendsStill("Send")

    @Test fun nothingMovesOnTryAgainEither() {
        bar = DraftBarState.NotSent("WhatsApp did not answer")
        sendsStill("Try again")
    }

    @Test fun aButtonKeepsItsSizeWhateverItSays() {
        var isBusy by mutableStateOf(false)
        var confirmed by mutableStateOf<String?>(null)
        rule.setContent {
            Box(Modifier.testTag("button")) { OptionButton("Yes", isPrimary = true, isBusy = isBusy, busyStatus = "On your computer", confirmedLabel = confirmed) {} }
        }
        val idle = rule.onNodeWithTag("button").getUnclippedBoundsInRoot()
        isBusy = true
        rule.waitForIdle()
        assertEquals("busy", idle, rule.onNodeWithTag("button").getUnclippedBoundsInRoot())
        isBusy = false
        confirmed = "Added to your calendar"
        rule.waitForIdle()
        assertEquals("confirmed", idle, rule.onNodeWithTag("button").getUnclippedBoundsInRoot())
    }

    private fun sendsStill(button: String) {
        val zone = ZoneId.of("Europe/Paris")
        rule.setContent {
            val sent = words.take(landed).mapIndexed { i, text ->
                ChatMessage(
                    "msg:instagram|${i + 2}", "chat:instagram|a", tappedAt.plusSeconds(i + 1L), fromMe = true, text = text,
                    translation = ChatMessage.Translation(into = "en", text = english[i]), sentByCard = "dec_a",
                )
            }
            Column(Modifier.fillMaxWidth().testTag("foot"), horizontalAlignment = Alignment.End) {
                // As the page draws them: its rows, no date line while the draft stands, then what has not landed.
                for (row in messageRows(listOf(before) + sent, emptySet(), zone)) MessageView(
                    row, isGroup = false, delivery = null, time = "", isFlashed = false, pictures,
                    jump = {}, openVersions = {}, canHide = false, hide = null,
                )
                DraftMessages(
                    draft, note = null, after = sent.lastOrNull() ?: before, sentAtMs = tappedAt.toEpochMilli(), landed = landed,
                    delivery = delivery, zone = zone, translateInto = "en", formatting = emptyList(), pictures = pictures,
                )
                RestingRow(status) { DraftControlRow(
                    ChatPageDraft("dec_a", "1", draft = draft, isRevisable = true), chat = null, answers = answers, barState = bar,
                    whyNotSend = null, isBusy = bar == DraftBarState.Sending, isSavingEdit = false, isEditing = false, isLifeOutOfReach = false,
                    canEdit = true, isHeld = bar == DraftBarState.Sending || bar == DraftBarState.Done, heardAt = null, appName = "Instagram", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> },
                ) }
            }
        }
        val drafted = places(button)
        bar = DraftBarState.Sending
        for (count in 0..words.size) {
            delivery = DraftDelivery.Handed(bubbles = count, confirmed = count)
            rule.waitForIdle()
            assertEquals("$count confirmed", drafted, places(button))
            landed = count
            rule.waitForIdle()
            assertEquals("$count landed", drafted, places(button))
        }
        bar = DraftBarState.Done
        rule.waitForIdle()
        assertEquals("ticked", drafted, places(button))
        // How far they went takes the buttons' place, and still nothing moves.
        val last = drafted.last()
        status = "Sent"
        rule.waitForIdle()
        rule.onNodeWithText("Sent", useUnmergedTree = true).assertExists()
        assertEquals("rested", drafted.dropLast(2) + last, places(button, withSend = false))
    }

    /** On a person's page of several networks, his tap never sends through one he was not shown. */
    @Test fun aDraftThroughAnotherNetworkThanTheLastMessageShowsItsMark() {
        rule.setContent {
            DraftMessages(
                draft, note = null, after = before.copy(chat = "chat:whatsapp|a"), sentAtMs = tappedAt.toEpochMilli(), landed = 0,
                delivery = delivery, zone = ZoneId.of("Europe/Paris"), translateInto = "en", formatting = emptyList(), pictures = pictures,
            )
        }
        rule.onNodeWithContentDescription("Instagram", useUnmergedTree = true).assertExists()
    }
}
