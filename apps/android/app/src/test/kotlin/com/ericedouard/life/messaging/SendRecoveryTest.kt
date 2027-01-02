package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.thread.parseThread
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What holds a draft's or a forward's Send, and its one way out (the iPhone's `MessageActsTests`, same cases). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SendRecoveryTest {
    @get:Rule val rule = createComposeRule()

    private val canReconnect = Integration(id = "network:whatsapp", name = "WhatsApp", group = "messaging", canReconnectFromPhone = true)
    private val pin = LifeAPI.parseThread(
        """{"items":[{"kind":"ask","ref":"fix:signed-out/whatsapp","state":"needs_you","isOpen":true,"requestForOwner":{
            "ref":"fix:signed-out/whatsapp","cardVersion":"0","group":"fix","title":"WhatsApp","question":"Sign in",
            "asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[],
            "needs":[{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}]}}]}""",
    ).card("fix:signed-out/whatsapp")?.card

    private fun held(
        state: String = "signed_out", sendsFromHere: Boolean? = true, isOutOfReach: Boolean = false, channel: String? = "whatsapp",
        integration: Integration? = canReconnect, card: RequestForOwner? = null,
    ) = heldSend(isOutOfReach, sendsFromHere, listOf(ListedNetwork("whatsapp", "WhatsApp", state)), channel, integration?.let(::listOf), card)

    @Test fun aHeldSendOffersPairReconnectOrThePin() {
        assertEquals(SendRecovery.Reconnect("whatsapp"), held()?.recovery)
        assertEquals(SendRecovery.ShowPin("fix:signed-out/whatsapp"), held(card = pin)?.recovery)
        assertEquals(HeldSend(SendBlocker.UNPAIRED, "Pair again to send from this phone.", SendRecovery.Pair), held(sendsFromHere = false, card = pin))
        // Held, with no way out known here: not read yet, not from a phone, or a permission of the computer.
        val needsAccess = canReconnect.copy(requirements = listOf(Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)))
        for (integration in listOf(null, canReconnect.copy(canReconnectFromPhone = null), needsAccess)) {
            assertEquals(SendBlocker.SIGNED_OUT, held(integration = integration)?.blocker)
            assertNull(held(integration = integration)?.recovery)
        }
    }

    @Test fun anythingElseThatHoldsASendOffersNothing() {
        for (state in listOf("ready", "connecting", "down", "unknown", "future")) assertNull(state, held(state))
        assertNull(held(isOutOfReach = true))
        assertNull("mail", held(channel = null))
        assertNull("another network's sign-in", held(channel = "telegram"))
        assertNull("the list not read", heldSend(false, null, null, "whatsapp", null, null))
    }

    /** The button read late moves nothing, opens its page alone, and Send stays off until he taps it again. */
    @Test fun theWayOutMovesNothingAndNeverSends() {
        var held by mutableStateOf(held(integration = null))
        val taps = mutableListOf<Any>()
        rule.setContent {
            Column(Modifier.testTag("row")) {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = Draft(to = "Ana", channel = "whatsapp", text = "See you at 8"), isRevisable = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true))),
                    barState = DraftBarState.Open(), whyNotSend = held?.why, held = held, onRecover = { taps += it },
                    isBusy = false, isSavingEdit = false, isEditing = false, isLifeOutOfReach = false,
                    canEdit = true, isHeld = false, heardAt = null, appName = "WhatsApp", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> taps += "send" },
                )
            }
        }
        fun places() = rule.onNodeWithTag("row").getUnclippedBoundsInRoot() to rule.onNodeWithText("Send", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val before = places()
        held = held()
        rule.waitForIdle()
        assertEquals(before, places())
        rule.onNodeWithText("Send", useUnmergedTree = true).performClick()
        rule.onNodeWithText("Reconnect", useUnmergedTree = true).performClick()
        assertEquals(listOf<Any>(SendRecovery.Reconnect("whatsapp")), taps)
        held = null
        rule.waitForIdle()
        assertEquals("signed in again sends nothing", 1, taps.size)
        rule.onNodeWithText("Send", useUnmergedTree = true).performClick()
        assertEquals("send", taps.last())
    }

    /** A refused Send's Sign in stands on its own line and only opens its page. */
    @Test fun signInBesideARefusedSendOnlyOpensItsPage() {
        var opened = 0
        rule.setContent { WayOutLine("Not sent: Google refused access", isTrouble = true, label = "Sign in") { opened++ } }
        rule.onNodeWithText("Not sent: Google refused access", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("Sign in", useUnmergedTree = true).performClick()
        assertEquals(1, opened)
    }

    /** A refused draft's Allow opens its page alone, and the row keeps its height while the next Send goes. */
    @Test fun allowBesideARefusedDraftNeverSendsAndKeepsItsRoom() {
        var bar by mutableStateOf<DraftBarState>(DraftBarState.NotSent("Not sent: Life isn’t allowed to use Messages", AnswerResult.AutomationTarget.MESSAGES))
        val taps = mutableListOf<Any>()
        rule.setContent {
            Column(Modifier.testTag("row")) {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = Draft(to = "Ana", channel = "imessage", text = "See you at 8"), isRevisable = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true))),
                    barState = bar, whyNotSend = null, onAllow = { taps += it },
                    isBusy = false, isSavingEdit = false, isEditing = false, isLifeOutOfReach = false,
                    canEdit = true, isHeld = bar == DraftBarState.Sending, heardAt = null, appName = "Messages", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> taps += "send" },
                )
            }
        }
        rule.onNodeWithText("Allow", useUnmergedTree = true).performClick()
        assertEquals(listOf<Any>(AnswerResult.AutomationTarget.MESSAGES), taps)
        val before = rule.onNodeWithTag("row").getUnclippedBoundsInRoot()
        bar = DraftBarState.Sending
        rule.waitForIdle()
        assertEquals(before, rule.onNodeWithTag("row").getUnclippedBoundsInRoot())
        bar = DraftBarState.NotSent("Not sent: Messages is down")
        rule.waitForIdle()
        rule.onNodeWithText("Allow", useUnmergedTree = true).assertDoesNotExist()
    }

    /** Back from signing in, the forward is the message and the chat he picked, or nothing once it can't go as he saw it. */
    @Test fun aForwardKeepsItsMessageAndItsChat() {
        val at = Instant.parse("2026-12-09T12:00:00Z")
        val message = ChatMessage("msg:whatsapp|1", "chat:whatsapp|a", at, fromMe = true, text = "Dinner at 8?")
        assertEquals(message, forwardable(listOf(message), message.id))
        assertNull(forwardable(listOf(message), null))
        assertNull(forwardable(listOf(message.copy(hidden = true)), message.id))
        assertNull(forwardable(listOf(message.copy(deleted = ChatMessage.Deleted(at))), message.id))

        fun member(ref: String, at: Instant) = ChatRow.Member(ref, ChatRow.Newest("msg:x|1", at))
        val ana = ChatRow(
            ref = null, person = "person:ana", source = "whatsapp", name = "Ana",
            last = ChatRow.Last(id = "msg:x|1", at = at, preview = "hi"),
            merged = listOf(member("chat:whatsapp|a", at), member("chat:telegram|a", at.plusSeconds(60))),
        )
        // She wrote on Telegram since: what he picked on WhatsApp still goes there.
        assertEquals("Ana", forwardTargetName(listOf(ana), ChatRef("whatsapp", "a")))
        assertEquals("WhatsApp", forwardTargetName(emptyList(), ChatRef("whatsapp", "a")))
    }
}
