package com.ericedouard.life.livevoice

import androidx.compose.foundation.layout.Box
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
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.LiveVoiceProvider
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.connector.AskedFrom
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What ended a live voice conversation and the one step that settles it (the iPhone's `LiveVoiceSessionTests`, same cases). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LiveVoiceSetupTest {
    @get:Rule val rule = createComposeRule()

    private class Silent : LiveVoiceAudio {
        var starts = 0
        override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit) = AudioStartResult.Started.also { starts++ }
        override fun setSpeed(speed: Double) = Unit
        override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = Unit
        override fun flushPlayback() = Unit
        override fun stopMicrophone() = Unit
        override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
        override fun stop() = Unit
    }

    /** Every conversation says `events` as they come, ends on `line`, or fails with `failure`. */
    private class Ending(private val line: String?, private val failure: Throwable? = null, private val events: Channel<String>? = null) : LiveVoiceTransport {
        var available: LiveVoiceInfo? = null
        override suspend fun checkAvailable(): LiveVoiceInfo? = available
        override suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
            failure?.let { throw it }
            events?.let { for (event in it) parseLiveVoiceEventLine(event)?.let(onEvent) }
            parseLiveVoiceEventLine(checkNotNull(line))?.let(onEvent)
        }
        override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?) = true
        override suspend fun sendScreen(conversation: String, screen: AskedFrom) = LiveVoiceScreenResult.Accepted
        override suspend fun endConversation(conversation: String, byDevice: Boolean) = Unit
    }

    private class Ended(rest: String = "", failure: Throwable? = null, events: Channel<String>? = null) {
        val audio = Silent()
        val transport = Ending("""{"kind":"ended","reason":"failed"$rest}""", failure, events)
        val session = LiveVoiceSession(CoroutineScope(Dispatchers.Unconfined), transport, audio, ioDispatcher = Dispatchers.Unconfined)
            .also { it.start() }
        val state get() = session.state.value

        fun read(info: LiveVoiceInfo?) = runBlocking {
            transport.available = info
            session.refreshAvailability()
        }
    }

    private fun needing(need: LiveVoiceSetup.Need) = Ended(""","message":"Why.","setup":"${need.wire}","provider":"openai"""")

    @Test fun onlyANeedTheComputerNamesOffersItsStep() {
        for (need in LiveVoiceSetup.Need.entries - LiveVoiceSetup.Need.Unpaired) needing(need).run {
            assertFalse(state.isLive)
            assertEquals("Why.", state.notice)
            assertEquals(LiveVoiceStep.Setup(LiveVoiceSetup(need, "openai")), state.step)
        }
        assertEquals(LiveVoiceStep.Setup(LiveVoiceSetup(LiveVoiceSetup.Need.MissingKey)), Ended(""","message":"Why.","setup":"missing_key"""").state.step)
        // Words about a key prove nothing, and a need this app doesn't know is no step.
        for (rest in listOf(""","message":"OpenAI refused your key."""", ""","message":"Why.","setup":"no_money","provider":"openai"""")) Ended(rest).run {
            assertFalse(state.notice.isNullOrEmpty())
            assertNull(state.step)
        }
        // Turned off while he talked: his own act, said nowhere.
        Ended(""","setup":"off"""").run {
            assertNull(state.notice)
            assertNull(state.step)
        }
    }

    /** Muted, the computer's own word that the pairing is gone comes before any post is refused. */
    @Test fun aPairingGoneOffersToPairAgainAndEveryOtherOwnerEndStaysQuiet() {
        fun endedByOwner(rest: String): Ended {
            val events = Channel<String>(Channel.UNLIMITED)
            val ended = Ended(events = events)
            events.trySend("""{"kind":"ready","conversation":"lv_1","speed":1}""")
            ended.session.toggleMute()
            assertTrue(ended.state.isMuted)
            events.trySend("""{"kind":"ended","reason":"owner"$rest}""")
            assertFalse(ended.state.isLive)
            assertEquals(1, ended.audio.starts)
            return ended
        }
        endedByOwner(""","setup":"unpaired","message":"Why."""").run {
            assertEquals(LifeError.UnknownPhone.reason, state.notice)
            assertEquals(LiveVoiceStep.Pair, state.step)
            // A voice read from elsewhere, or a key, proves nothing about the pairing.
            read(LiveVoiceInfo("openai", "A"))
            session.keyTaken("openai")
            assertEquals(LiveVoiceStep.Pair, state.step)
            assertEquals(1, audio.starts)
        }
        for (rest in listOf("", ""","setup":"unpaired"""", ""","setup":"unpaired","message":" """", ""","setup":"expired"""")) endedByOwner(rest).run {
            assertTrue(state.notice.isNullOrBlank())
            assertNull(state.step)
        }
    }

    @Test fun anOutageOffersNoStep() {
        for (failure in listOf(LifeError.Unreachable, LifeError.TimedOut, LifeError.StreamDropped, LifeError.Failed("Life answered 401.", 401))) {
            Ended(failure = failure).run {
                assertEquals(LiveVoiceSession.CONNECTION_LOST_NOTICE, state.notice)
                assertNull(state.step)
            }
        }
    }

    @Test fun theLineGoesOnceWhatItLackedIsThereAndNothingStartsAgain() {
        val openAI = LiveVoiceInfo("openai", "A")
        for (need in listOf(LiveVoiceSetup.Need.Off, LiveVoiceSetup.Need.MissingKey)) needing(need).run {
            read(null)
            assertEquals("Why.", state.notice)
            read(openAI)
            assertNull(state.notice)
            assertNull(state.step)
            assertFalse(state.isLive)
            assertEquals(1, audio.starts)
        }
        needing(LiveVoiceSetup.Need.RefusedKey).run {
            read(openAI)
            session.keyTaken("gemini")
            assertEquals("Why.", state.notice)
            session.keyTaken("openai")
            assertNull(state.notice)
        }
        needing(LiveVoiceSetup.Need.RefusedKey).run {
            read(LiveVoiceInfo("gemini", "B"))
            assertNull(state.notice)
        }
        needing(LiveVoiceSetup.Need.Off).run {
            session.keyTaken("openai")
            assertEquals("Why.", state.notice)
        }
    }

    @Test fun aKeysOwnPageOpensOnlyWhenTheSettingsReadAgrees() {
        fun providers(hasKey: Boolean) = listOf(LiveVoiceProvider("openai", "ChatGPT Live", "OpenAI", hasKey = hasKey, isOn = true, keyPage = "https://example.com/keys"))
        val key = SettingsPath.LiveVoiceKey("openai")
        val missing = LiveVoiceSetup(LiveVoiceSetup.Need.MissingKey, "openai")
        val refused = LiveVoiceSetup(LiveVoiceSetup.Need.RefusedKey, "openai")
        assertEquals(key, missing.page(providers(hasKey = false)))
        assertEquals(key, refused.page(providers(hasKey = true)))
        assertEquals(SettingsPath.LiveVoice, missing.page(providers(hasKey = true)))
        assertEquals(SettingsPath.LiveVoice, refused.page(providers(hasKey = false)))
        assertEquals(SettingsPath.LiveVoice, missing.copy(provider = null).page(providers(hasKey = false)))
        assertEquals(SettingsPath.LiveVoice, LiveVoiceSetup(LiveVoiceSetup.Need.Off, "openai").page(providers(hasKey = false)))
    }

    /** The step stands beside Dismiss: it adds no height, and a tap opens it and leaves the line as it is. */
    @Test fun theStepAddsNoHeightAndLeavesTheLine() {
        val plain = LiveVoiceState(notice = "Live voice needs your OpenAI key.")
        var state by mutableStateOf(plain)
        val opened = mutableListOf<LiveVoiceStep>()
        var dismissals = 0
        rule.setContent {
            Box(Modifier.testTag("line")) { LiveVoiceStatusBar(state, onDismiss = { dismissals++ }, onOpenStep = { opened += it }) }
        }
        fun height() = rule.onNodeWithTag("line").getUnclippedBoundsInRoot().run { bottom - top }
        val before = height()
        val step = LiveVoiceStep.Setup(LiveVoiceSetup(LiveVoiceSetup.Need.MissingKey, "openai"))
        state = plain.copy(step = step)
        rule.waitForIdle()
        assertEquals(before, height())
        rule.onNodeWithText("Add key", useUnmergedTree = true).performClick()
        rule.waitForIdle()
        assertEquals(listOf<LiveVoiceStep>(step), opened)
        assertEquals(0, dismissals)
        assertEquals(before, height())
        rule.onNodeWithText("Dismiss", useUnmergedTree = true).performClick()
        assertEquals(1, dismissals)
    }
}
