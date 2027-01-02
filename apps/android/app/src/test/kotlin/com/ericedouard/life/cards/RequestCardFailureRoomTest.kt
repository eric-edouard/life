package com.ericedouard.life.cards

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.ScriptedCall
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.fixture
import com.ericedouard.life.answers.passed
import com.ericedouard.life.signin.MadeUpKey
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.SiteSignIns
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Why his tap failed, under a card's answers, keeps its room with its settings button: trying again moves nothing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RequestCardFailureRoomTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val scope = MainScope()
    private var request = card(
        """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me"}]""",
        """"askAgainAt":"2099-01-15T08:00:00Z"""",
    )
    private val refusal = CompletableDeferred<String>()
    private val call = ScriptedCall({ refusal.await() })
    private val signedInTo = mutableListOf<String>()
    private val allowed = mutableListOf<AnswerResult.AutomationTarget>()
    private var outcome: OwnerCheck.Outcome = OwnerPrompt.noScreenLock
    private val answers = Answers(
        call, MemoryRecords(), { "mac" }, scope, OwnerCheck { outcome }, HostUnlock { HostUnlock.Outcome.Cancelled },
    )
    private val signIns = SiteSignIns(
        { error("no sign-in here") }, { "mac" }, scope, SavedLogins(FakePreferences(), MadeUpKey(), { true }, scope) { _, _ -> passed() },
    ) {}

    @After fun stop() = scope.cancel()

    private fun show() = rule.setContent {
        Column {
            RequestCard(
                RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU, card = request),
                answers, cardNow = { request }, check = {}, discard = {}, signIns = signIns, refresh = {},
                googleSignIn = { address, close -> LaunchedEffect(address) { signedInTo += address; close() } },
                allowAutomation = { target, close -> LaunchedEffect(target) { allowed += target; close() } },
            )
            Box(Modifier.testTag("foot"))
        }
    }

    private fun tap(words: String = "It's me") {
        rule.onNodeWithText(words).performClick()
        rule.waitForIdle()
    }

    private fun foot() = rule.onNodeWithTag("foot").getUnclippedBoundsInRoot().top
    private fun later() = rule.onNodeWithText("Later").getUnclippedBoundsInRoot()
    private fun isSaid(words: String) = rule.onAllNodesWithText(words).fetchSemanticsNodes().isNotEmpty()

    @Test fun tryingAgainMovesNothingAndWhatLeftTakesNoTap() {
        show()
        tap()
        assertEquals(listOf(true, true), listOf(NO_LOCK, SETTINGS).map(::isSaid))
        val foot = foot()
        val later = later()
        val settings = rule.onNodeWithText(SETTINGS).getUnclippedBoundsInRoot()

        outcome = passed()
        tap()
        assertEquals(1, call.requests.size)
        assertEquals("running", foot, foot())
        assertEquals(listOf(false, false), listOf(NO_LOCK, SETTINGS).map(::isSaid))
        // One px a dp on this screen.
        rule.onRoot().performTouchInput { click(Offset((settings.left + settings.right).value / 2, (settings.top + settings.bottom).value / 2)) }
        rule.waitForIdle()
        assertNull(shadowOf(rule.activity).peekNextStartedActivity())

        rule.runOnIdle { refusal.completeExceptionally(CallError.Refused("Not now.")) }
        rule.waitUntil { isSaid("Not now.") }
        assertEquals("failed another way", foot, foot())
        assertEquals("failed another way", later, later())
        assertEquals(listOf(false, false), listOf(NO_LOCK, SETTINGS).map(::isSaid))
        assertEquals(1, call.requests.size)
    }

    @Test fun signInToGoogleKeepsItsRoomAndTakesNoTapOnceItLeft() {
        wayOutKeepsItsRoom("Sign in", channel = "gmail", named = "\"googleAddress\": \"ana@example.test\"")
        assertEquals(listOf("ana@example.test"), signedInTo)
        assertEquals(emptyList<AnswerResult.AutomationTarget>(), allowed)
    }

    @Test fun allowAutomationKeepsItsRoomAndTakesNoTapOnceItLeft() {
        wayOutKeepsItsRoom("Allow", channel = "mail", named = "\"automationTarget\": \"mail\"")
        assertEquals(listOf(AnswerResult.AutomationTarget.MAIL), allowed)
        assertEquals(emptyList<String>(), signedInTo)
    }

    /** A refused send: its line and [label] leave together, and another reason moves nothing. */
    private fun wayOutKeepsItsRoom(label: String, channel: String, named: String) {
        request = card(
            """[{"id":"send","label":"Send it","outgoing":true},{"id":"wait","label":"Wait"}]""",
            """"askAgainAt":"2099-01-15T08:00:00Z","draft":{"to":"kit@example.test","channel":"$channel","from":"ana@example.test","text":"Hi"}""",
        )
        call.answers.addFirst {
            fixture("answer_request_for_owner_not_sent.json").replace("\"wrote\": null", "\"wrote\": null, $named")
        }
        show()
        tap("Send it")
        rule.waitUntil { isSaid(label) }
        tap(label)
        assertEquals("$label sends nothing", 1, call.requests.size)
        val foot = foot()
        val later = later()
        val wayOut = rule.onNodeWithText(label).getUnclippedBoundsInRoot()

        tap("Try again")
        assertEquals(2, call.requests.size)
        assertEquals("running", foot, foot())
        assertEquals(false, isSaid(label))
        rule.runOnIdle { refusal.completeExceptionally(CallError.Refused("Not now.")) }
        rule.waitUntil { isSaid("Not now.") }
        assertEquals("failed another way", foot, foot())
        assertEquals("failed another way", later, later())
        assertEquals(false, isSaid(label))
        // One px a dp on this screen.
        rule.onRoot().performTouchInput { click(Offset((wayOut.left + wayOut.right).value / 2, (wayOut.top + wayOut.bottom).value / 2)) }
        rule.waitForIdle()
    }

    @Test fun aLockSetSinceEndsTheLineInPlaceAndSendsNothing() {
        show()
        tap()
        val foot = foot()
        val later = later()
        rule.runOnIdle { answers.protectionAdded { true } }
        rule.waitForIdle()
        assertEquals(listOf(false, false), listOf(NO_LOCK, SETTINGS).map(::isSaid))
        assertEquals(foot, foot())
        assertEquals(later, later())
        assertEquals(0, call.requests.size)
    }

    private companion object {
        val NO_LOCK = OwnerPrompt.noScreenLock.why
        const val SETTINGS = "Open security settings"
    }
}
