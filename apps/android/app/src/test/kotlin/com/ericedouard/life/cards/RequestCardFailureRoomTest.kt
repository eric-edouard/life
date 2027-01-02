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

    /** A mail Google refused: its line and Sign in leave together, and another reason moves nothing. */
    @Test fun signInToGoogleKeepsItsRoomAndTakesNoTapOnceItLeft() {
        request = card(
            """[{"id":"send","label":"Send it","outgoing":true},{"id":"wait","label":"Wait"}]""",
            """"askAgainAt":"2099-01-15T08:00:00Z","draft":{"to":"kit@example.test","channel":"gmail","from":"ana@example.test","text":"Hi"}""",
        )
        call.answers.addFirst {
            fixture("answer_request_for_owner_not_sent.json").replace("\"wrote\": null", "\"wrote\": null, \"googleAddress\": \"ana@example.test\"")
        }
        show()
        tap("Send it")
        rule.waitUntil { isSaid(SIGN_IN) }
        tap(SIGN_IN)
        assertEquals(listOf("ana@example.test"), signedInTo)
        assertEquals("signing in sends nothing", 1, call.requests.size)
        val foot = foot()
        val later = later()
        val signIn = rule.onNodeWithText(SIGN_IN).getUnclippedBoundsInRoot()

        tap("Try again")
        assertEquals(2, call.requests.size)
        assertEquals("running", foot, foot())
        assertEquals(false, isSaid(SIGN_IN))
        rule.runOnIdle { refusal.completeExceptionally(CallError.Refused("Not now.")) }
        rule.waitUntil { isSaid("Not now.") }
        assertEquals("failed another way", foot, foot())
        assertEquals("failed another way", later, later())
        assertEquals(false, isSaid(SIGN_IN))
        // One px a dp on this screen.
        rule.onRoot().performTouchInput { click(Offset((signIn.left + signIn.right).value / 2, (signIn.top + signIn.bottom).value / 2)) }
        rule.waitForIdle()
        assertEquals(1, signedInTo.size)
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
        const val SIGN_IN = "Sign in"
        const val SETTINGS = "Open security settings"
    }
}
