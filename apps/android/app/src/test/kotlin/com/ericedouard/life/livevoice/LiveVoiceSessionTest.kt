package com.ericedouard.life.livevoice

import androidx.compose.ui.graphics.Color
import com.ericedouard.life.ui.NewWords
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.PluginVoiceCache
import com.ericedouard.life.settings.SettingControl
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.voiceDisplayName
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.MainSessionAct
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.VoiceExchange
import com.ericedouard.life.thread.WireEntry
import com.ericedouard.life.thread.parseThread
import java.io.IOException
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveVoiceSessionTest {

    private class FakeAudio(var startResult: AudioStartResult = AudioStartResult.Started) : LiveVoiceAudio {
        var startedCount = 0
        var stoppedCount = 0
        var micStoppedCount = 0
        var flushCount = 0
        var lastSpeed: Double? = null
        var drainWaitMs: Long? = null
        var drainGate: CompletableDeferred<Unit>? = null
        val playedChunks = CopyOnWriteArrayList<ByteArray>()
        private var pcmCallback: ((ByteArray, Float) -> Unit)? = null
        private var endCallback: (() -> Unit)? = null
        private var lastPlayLevel: ((Float) -> Unit)? = null

        override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
            startedCount++
            if (startResult != AudioStartResult.Started) return startResult
            pcmCallback = onPcm
            endCallback = onSystemEnd
            return AudioStartResult.Started
        }

        override fun setSpeed(speed: Double) {
            lastSpeed = speed
        }

        override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) {
            playedChunks += pcm24k
            lastPlayLevel = onLevel
            onLevel(0.6f)
        }

        fun finishPlayback() {
            lastPlayLevel?.invoke(0f)
            lastPlayLevel = null
        }

        override fun flushPlayback() {
            flushCount++
            lastPlayLevel = null
        }

        override fun stopMicrophone() {
            micStoppedCount++
            pcmCallback = null
        }

        override suspend fun awaitPlaybackDrain(maxWaitMs: Long) {
            drainWaitMs = maxWaitMs
            drainGate?.await()
        }

        override fun stop() {
            stoppedCount++
            pcmCallback = null
            endCallback = null
            lastPlayLevel = null
        }

        fun emitMic(bytes: ByteArray, rms: Float = 0.5f) {
            pcmCallback?.invoke(bytes, rms)
        }

        fun triggerSystemEnd() {
            endCallback?.invoke()
        }
    }

    private data class PostedInput(val conversation: String, val n: Int, val pcmSize: Int?, val text: String?)
    private data class PostedScreen(val conversation: String, val screen: AskedFrom)

    private class ScriptedTransport : LiveVoiceTransport {
        var available: LiveVoiceInfo? = LiveVoiceInfo("gemini-live", "Gemini Live")
        var checkError: Throwable? = null
        val posted = CopyOnWriteArrayList<PostedInput>()
        val postedScreens = CopyOnWriteArrayList<PostedScreen>()
        val endedConversations = CopyOnWriteArrayList<String>()
        var failNextInputOnce = false
        var return409OnInput = false
        var screenResponse: (AskedFrom) -> LiveVoiceScreenResult = { LiveVoiceScreenResult.Accepted }
        var lastGreets: Boolean? = null

        /** What each stream asked to take up again, in order. */
        val resumes = CopyOnWriteArrayList<String?>()
        /** Thrown by every stream opened from now on. */
        var streamFailure: Throwable? = null
        var isUnreachable = false
        /** What an input answers while the computer cannot be reached. */
        var unreachable: LifeError = LifeError.Unreachable

        private val streamOpen = CompletableDeferred<Unit>()
        private var eventSink: ((LiveVoiceEvent) -> Unit)? = null
        private var streamDone = CompletableDeferred<Unit>()

        override suspend fun checkAvailable(): LiveVoiceInfo? {
            checkError?.let { throw it }
            return available
        }

        override suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
            lastGreets = greets
            resumes += resume
            streamFailure?.let { throw it }
            streamDone = CompletableDeferred()
            eventSink = onEvent
            streamOpen.complete(Unit)
            streamDone.await()
        }

        override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?): Boolean {
            posted += PostedInput(conversation, n, pcm?.size, text)
            if (isUnreachable) throw unreachable
            if (failNextInputOnce) {
                failNextInputOnce = false
                throw IOException("lost reply")
            }
            return !return409OnInput
        }

        override suspend fun sendScreen(conversation: String, screen: AskedFrom): LiveVoiceScreenResult {
            postedScreens += PostedScreen(conversation, screen)
            return screenResponse(screen)
        }

        override suspend fun endConversation(conversation: String) {
            endedConversations += conversation
        }

        suspend fun awaitOpen() = streamOpen.await()
        fun emit(event: LiveVoiceEvent) { eventSink?.invoke(event) }
        fun closeStream() { streamDone.complete(Unit) }
    }

    @Test fun parsesAllWireEventKindsAndSkipsUnknown() {
        assertEquals(LiveVoiceEvent.Ready("lv_1", 1.15), parseLiveVoiceEventLine("""{"kind":"ready","conversation":"lv_1","speed":1.15}"""))
        assertEquals(LiveVoiceEvent.Alive, parseLiveVoiceEventLine("""{"kind":"alive"}"""))
        assertEquals(LiveVoiceEvent.Heard("Did Nora answer"), parseLiveVoiceEventLine("""{"kind":"heard","text":"Did Nora answer"}"""))
        assertEquals(LiveVoiceEvent.Said("Let me look."), parseLiveVoiceEventLine("""{"kind":"said","text":"Let me look."}"""))
        val sound = parseLiveVoiceEventLine("""{"kind":"sound","pcm":"AAA="}""") as? LiveVoiceEvent.Sound
        assertNotNull(sound)
        assertEquals(2, sound!!.pcm.size)
        assertEquals(LiveVoiceEvent.Interrupted, parseLiveVoiceEventLine("""{"kind":"interrupted"}"""))
        assertEquals(LiveVoiceEvent.Asked(1, "Did Nora answer about dinner?"), parseLiveVoiceEventLine("""{"kind":"asked","ask":1,"words":"Did Nora answer about dinner?"}"""))
        assertEquals(LiveVoiceEvent.Step(1, "Reading your messages"), parseLiveVoiceEventLine("""{"kind":"step","ask":1,"text":"Reading your messages"}"""))
        assertEquals(LiveVoiceEvent.Answered(1), parseLiveVoiceEventLine("""{"kind":"answered","ask":1}"""))
        assertEquals(LiveVoiceEvent.Ended("goodbye", "Ended."), parseLiveVoiceEventLine("""{"kind":"ended","reason":"goodbye","message":"Ended."}"""))
        assertNull(parseLiveVoiceEventLine("""{"kind":"future_event","foo":1}"""))
        assertNull(parseLiveVoiceEventLine("   "))
    }

    @Test fun parsesLiveVoiceActAndWireEntryStartsLiveVoice() {
        val reply = AskResult.parse("""{"kind":"reply","entry":42,"text":"Sure, let's talk.","acts":[{"kind":"liveVoice"}]}""")
        assertTrue(reply is AskResult.Reply)
        assertTrue(MainSessionAct.LiveVoice in (reply as AskResult.Reply).acts)

        val entry = LifeAPI.json.decodeFromString<WireEntry>(
            """{"id":42,"at":"2026-12-29T01:00:00Z","words":"switch to voice","answer":"Sure.","startsLiveVoice":true}""",
        )
        assertTrue(entry.startsLiveVoice)
    }

    @Test fun parsesSettingsPluginsAndVoiceControl() {
        val obj = LifeAPI.json.parseToJsonElement(
            """
            {
              "sections": [{"id": "plugins", "title": "Plugins"}],
              "settings": [
                {
                  "key": "plugin.gemini-live.voice",
                  "label": "Voice",
                  "section": "plugins",
                  "control": {"kind": "voice"},
                  "value": "aoede",
                  "default": "aoede",
                  "isChanged": false
                }
              ],
              "plugins": [
                {
                  "id": "gemini-live",
                  "name": "Gemini Live",
                  "description": "Talk with Life out loud using Google Gemini.",
                  "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                  "isEnabled": true,
                  "isPendingApproval": false
                }
              ]
            }
            """.trimIndent(),
        ).jsonObject
        val view = SettingsView.of(obj)
        assertEquals(1, view.plugins.size)
        assertEquals("gemini-live", view.plugins.first().id)
        assertEquals("wave", view.plugins.first().appearance?.symbol)
        assertEquals(SettingControl.Kind.Voice, view.setting("plugin.gemini-live.voice")?.control?.kind)
    }

    @Test fun fullScriptWithBargeInMuteLateSoundLostPostAndSilence() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio()
            var refreshes = 0
            val activeEvents = mutableListOf<Boolean>()
            var now = 1_000L
            val nextTick = java.util.concurrent.atomic.AtomicReference<CompletableDeferred<Unit>?>(null)

            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                onRefreshThread = { refreshes++ },
                onActiveChanged = { activeEvents += it },
                ioDispatcher = Dispatchers.Unconfined,
                nowMs = { now },
                sleepMs = {
                    val gate = CompletableDeferred<Unit>()
                    nextTick.set(gate)
                    gate.await()
                },
            )

            suspend fun tick(advanceMs: Long = 50L) {
                now += advanceMs
                nextTick.getAndSet(null)?.complete(Unit)
                yield()
            }

            // Presence refresh works, and transient errors change nothing.
            session.refreshAvailability()
            assertTrue(session.state.value.isAvailable)
            transport.checkError = LifeError.Unreachable
            session.refreshAvailability()
            assertTrue(session.state.value.isAvailable)
            transport.checkError = null

            // Tap starts mic immediately and buffers audio before `ready`.
            session.start(greets = true)
            assertEquals(1, audio.startedCount)
            assertEquals(LiveVoiceState.Phase.Connecting, session.state.value.phase)
            audio.emitMic(ByteArray(LiveVoiceSession.MIN_PCM_POST_BYTES) { 1 })
            transport.awaitOpen()
            assertEquals(true, transport.lastGreets)

            // Lost reply on first post retries the SAME n = 1 once and succeeds.
            transport.failNextInputOnce = true
            transport.emit(LiveVoiceEvent.Ready("lv_1", 1.15))
            yield()
            assertEquals(LiveVoiceState.Phase.Active, session.state.value.phase)
            assertEquals(1.15, audio.lastSpeed!!, 0.001)
            assertEquals(2, transport.posted.size)
            assertEquals(1, transport.posted[0].n)
            assertEquals(1, transport.posted[1].n)
            assertEquals(LiveVoiceSession.MIN_PCM_POST_BYTES, transport.posted[1].pcmSize)

            // Owner words, ask, step, Life words, sound, and barge-in interruption.
            transport.emit(LiveVoiceEvent.Heard("Did Nora answer about dinner?"))
            assertEquals(LiveVoiceState.Speaker.Owner, session.state.value.speaker)
            assertEquals("Did Nora answer about dinner?", session.state.value.words)

            transport.emit(LiveVoiceEvent.Asked(1, "Did Nora answer about dinner?"))
            assertEquals(1, refreshes)
            transport.emit(LiveVoiceEvent.Step(1, "Reading your messages"))
            transport.emit(LiveVoiceEvent.Said("Let me look."))
            assertEquals(LiveVoiceState.Speaker.Life, session.state.value.speaker)
            assertEquals("Let me look.", session.state.value.words)

            val pcmDown = Base64.getDecoder().decode("AAA=")
            transport.emit(LiveVoiceEvent.Sound(pcmDown))
            assertEquals(1, audio.playedChunks.size)

            // Barge-in flushes playback immediately.
            val flushesBefore = audio.flushCount
            transport.emit(LiveVoiceEvent.Interrupted)
            assertEquals(flushesBefore + 1, audio.flushCount)

            transport.emit(LiveVoiceEvent.Answered(1))
            assertEquals(2, refreshes)

            // Typed text goes to POST /live-voice/input as `text`.
            assertTrue(session.sendText("Nguyen, with a y"))
            tick(50L)
            assertEquals("Nguyen, with a y", transport.posted.last().text)
            assertEquals(2, transport.posted.last().n)

            // Mute drops mic PCM and sends empty heartbeat every 3 s across 25 s of silence with `alive`.
            session.toggleMute()
            assertTrue(session.state.value.isMuted)
            val countBeforeSilence = transport.posted.size
            repeat(9) {
                transport.emit(LiveVoiceEvent.Alive)
                tick(3_000L)
            }
            assertTrue("Still active after 25+ s of silence", session.state.value.isLive)
            val heartbeats = transport.posted.drop(countBeforeSilence)
            assertTrue("Mute heartbeats sent", heartbeats.size >= 8)
            assertTrue("Heartbeats carry neither pcm nor text", heartbeats.all { it.pcmSize == null && it.text == null })

            // Ended with message closes cleanly and shows message once; late sound after end is dropped.
            transport.emit(LiveVoiceEvent.Ended("goodbye", "Ended."))
            yield()
            assertFalse(session.state.value.isLive)
            assertEquals("Ended.", session.state.value.notice)
            val playedAtEnd = audio.playedChunks.size
            transport.emit(LiveVoiceEvent.Sound(pcmDown))
            assertEquals("Late sound must not play after end", playedAtEnd, audio.playedChunks.size)
            assertEquals(listOf(true, false), activeEvents)
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun micPermissionRefusedShowsHelpAndDoesNotOpenStream() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio(startResult = AudioStartResult.PermissionRefused)
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
            )

            session.start()
            assertFalse(session.state.value.isLive)
            assertTrue(session.state.value.isPermissionRefused)
            assertEquals(LiveVoiceSession.PERMISSION_NOTICE, session.state.value.notice)
        } finally {
            scope.cancel()
        }
    }

    @Test fun systemEndStopsPlaybackAndNotifiesServer() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio()
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )

            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_sys", 1.0))
            yield()

            audio.triggerSystemEnd()
            yield()
            assertFalse(session.state.value.isLive)
            assertEquals(listOf("lv_sys"), transport.endedConversations)
            assertNull(session.state.value.notice)
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun goodbyeClosesMicAtOnceAndDrainsQueuedSoundUpToTenSeconds() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val gate = CompletableDeferred<Unit>()
            val audio = FakeAudio().apply { drainGate = gate }
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )

            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_bye", 1.0))
            val pcm = Base64.getDecoder().decode("AAA=")
            transport.emit(LiveVoiceEvent.Sound(pcm))
            assertEquals(1, audio.playedChunks.size)

            // Goodbye closes the microphone immediately but leaves the bar open until queued playback drains.
            transport.emit(LiveVoiceEvent.Ended("goodbye", "Goodbye."))
            yield()
            assertEquals(1, audio.micStoppedCount)
            assertEquals(LiveVoiceSession.GOODBYE_DRAIN_MAX_MS, audio.drainWaitMs)
            assertTrue("Bar stays open while queued audio drains", session.state.value.isLive)
            assertEquals(0, audio.stoppedCount)

            // Late sound arriving during drain is dropped.
            transport.emit(LiveVoiceEvent.Sound(pcm))
            assertEquals(1, audio.playedChunks.size)

            // Once playback finishes draining, the bar closes with the goodbye notice.
            gate.complete(Unit)
            yield()
            assertFalse(session.state.value.isLive)
            assertEquals(1, audio.stoppedCount)
            assertEquals("Goodbye.", session.state.value.notice)
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun nonGoodbyeEndAndOwnerEndStopSoundImmediately() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio().apply { drainGate = CompletableDeferred() }
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )

            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_err", 1.0))
            transport.emit(LiveVoiceEvent.Sound(Base64.getDecoder().decode("AAA=")))

            // Non-goodbye reason stops immediately without waiting on drain.
            transport.emit(LiveVoiceEvent.Ended("provider", "Connection dropped."))
            yield()
            assertFalse(session.state.value.isLive)
            assertNull(audio.drainWaitMs)
            assertEquals(1, audio.flushCount)
            assertEquals(1, audio.stoppedCount)
            assertEquals("Connection dropped.", session.state.value.notice)
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun speakingTracksActualSoundAndMicNoiseFloorNotTranscriptLines() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio()
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )

            session.start()
            transport.awaitOpen()
            audio.emitMic(ByteArray(32), rms = LiveVoiceSession.MIC_NOISE_FLOOR + 0.2f)
            assertEquals("The bars rest while connecting", LiveVoiceState.Speaker.None, session.state.value.speaking)
            transport.emit(LiveVoiceEvent.Ready("lv_lvl", 1.0))
            yield()

            // Transcript lines alone never move the level bars.
            transport.emit(LiveVoiceEvent.Heard("Hello"))
            assertEquals(LiveVoiceState.Speaker.Owner, session.state.value.speaker)
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)

            transport.emit(LiveVoiceEvent.Said("Hi there"))
            assertEquals(LiveVoiceState.Speaker.Life, session.state.value.speaker)
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)

            // Mic below noise floor stays silent; above floor marks Owner speaking; back below clears it.
            audio.emitMic(ByteArray(32), rms = LiveVoiceSession.MIC_NOISE_FLOOR * 0.5f)
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)
            audio.emitMic(ByteArray(32), rms = LiveVoiceSession.MIC_NOISE_FLOOR + 0.1f)
            assertEquals(LiveVoiceState.Speaker.Owner, session.state.value.speaking)
            audio.emitMic(ByteArray(32), rms = 0.01f)
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)

            // Sound playing marks Life speaking, and mic echo above noise floor must NOT steal the bars from Life.
            transport.emit(LiveVoiceEvent.Sound(Base64.getDecoder().decode("AAA=")))
            assertEquals(LiveVoiceState.Speaker.Life, session.state.value.speaking)
            audio.emitMic(ByteArray(32), rms = LiveVoiceSession.MIC_NOISE_FLOOR + 0.3f)
            assertEquals("Echo must not steal bars while Life is playing", LiveVoiceState.Speaker.Life, session.state.value.speaking)

            // Playback going idle hands the bars back to None, after which owner mic can take them.
            audio.finishPlayback()
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)
            audio.emitMic(ByteArray(32), rms = LiveVoiceSession.MIC_NOISE_FLOOR + 0.2f)
            assertEquals(LiveVoiceState.Speaker.Owner, session.state.value.speaking)

            // Barge-in (`interrupted`) also hands the bars over from Life immediately.
            transport.emit(LiveVoiceEvent.Sound(Base64.getDecoder().decode("AAA=")))
            assertEquals(LiveVoiceState.Speaker.Life, session.state.value.speaking)
            transport.emit(LiveVoiceEvent.Interrupted)
            assertEquals(LiveVoiceState.Speaker.None, session.state.value.speaking)

            session.end()
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun playbackHeadDrainWaitsUntilAllWrittenFramesPlayed() {
        assertTrue(LiveVoiceAudioEngine.isPlaybackHeadDrained(headFrames = 0L, writtenFrames = 0L))
        assertFalse(LiveVoiceAudioEngine.isPlaybackHeadDrained(headFrames = 1_200L, writtenFrames = 2_400L))
        assertTrue(LiveVoiceAudioEngine.isPlaybackHeadDrained(headFrames = 2_400L, writtenFrames = 2_400L))
        assertTrue(LiveVoiceAudioEngine.isPlaybackHeadDrained(headFrames = 2_500L, writtenFrames = 2_400L))
    }

    @Test fun failuresShowNoticeWhileSignOutAndOwnerEndStayQuiet() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            // 1. AudioStartResult.Failed -> mic busy notice.
            val busySession = LiveVoiceSession(
                scope = scope,
                transport = ScriptedTransport(),
                audio = FakeAudio(startResult = AudioStartResult.Failed),
                ioDispatcher = Dispatchers.Unconfined,
            )
            busySession.start()
            assertFalse(busySession.state.value.isLive)
            assertEquals(LiveVoiceSession.MIC_BUSY_NOTICE, busySession.state.value.notice)

            // 2. Stream closed cleanly with no `ended` event and never back -> connection lost notice past the limit.
            val eofTransport = ScriptedTransport()
            var eofNow = 0L
            val eofSession = LiveVoiceSession(
                scope = scope,
                transport = eofTransport,
                audio = FakeAudio(),
                ioDispatcher = Dispatchers.Unconfined,
                nowMs = { eofNow },
                sleepMs = { CompletableDeferred<Unit>().await() },
                reconnectSleepMs = { eofNow += it },
            )
            eofSession.start()
            eofTransport.awaitOpen()
            eofTransport.emit(LiveVoiceEvent.Ready("lv_eof", 1.0))
            eofTransport.streamFailure = LifeError.Unreachable
            eofTransport.closeStream()
            yield()
            assertFalse(eofSession.state.value.isLive)
            assertEquals(LiveVoiceSession.CONNECTION_LOST_NOTICE, eofSession.state.value.notice)
            assertTrue(eofNow >= LiveVoiceSession.RECONNECT_LIMIT_MS)
            // 1 s, 2 s, then every 4 s.
            assertTrue("${eofTransport.resumes.size} tries", eofTransport.resumes.size in 75..80)

            // 3. Sign-out error (`NotPaired`) -> no notice.
            val signOutTransport = object : LiveVoiceTransport {
                override suspend fun checkAvailable(): LiveVoiceInfo? = null
                override suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
                    throw LifeError.NotPaired
                }
                override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?) = false
                override suspend fun endConversation(conversation: String) = Unit
            }
            val signOutSession = LiveVoiceSession(
                scope = scope,
                transport = signOutTransport,
                audio = FakeAudio(),
                ioDispatcher = Dispatchers.Unconfined,
            )
            signOutSession.start()
            yield()
            assertFalse(signOutSession.state.value.isLive)
            assertNull(signOutSession.state.value.notice)

            // 4. A post the computer refuses -> connection lost notice, nothing taken up again.
            val failingPostTransport = object : LiveVoiceTransport {
                private val open = CompletableDeferred<Unit>()
                private var sink: ((LiveVoiceEvent) -> Unit)? = null
                private val done = CompletableDeferred<Unit>()
                override suspend fun checkAvailable(): LiveVoiceInfo? = null
                override suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
                    sink = onEvent
                    open.complete(Unit)
                    done.await()
                }
                override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?): Boolean {
                    throw LifeError.Failed("Life answered 500.", 500)
                }
                override suspend fun endConversation(conversation: String) = Unit
                suspend fun ready() {
                    open.await()
                    sink?.invoke(LiveVoiceEvent.Ready("lv_post", 1.0))
                }
                fun close() { done.complete(Unit) }
            }
            val postSession = LiveVoiceSession(
                scope = scope,
                transport = failingPostTransport,
                audio = FakeAudio(),
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )
            postSession.start()
            postSession.sendText("hello")
            failingPostTransport.ready()
            yield()
            assertFalse(postSession.state.value.isLive)
            assertEquals(LiveVoiceSession.CONNECTION_LOST_NOTICE, postSession.state.value.notice)
            failingPostTransport.close()
        } finally {
            scope.cancel()
        }
    }

    @Test fun pluginSettingsPreserveServerManifestOrder() {
        val obj = LifeAPI.json.parseToJsonElement(
            """
            {
              "sections": [{"id": "plugins", "title": "Plugins"}],
              "settings": [
                {"key":"plugin.gemini-live._enabled","label":"On","section":"plugins","control":{"kind":"switch"},"value":true,"default":false,"isChanged":true},
                {"key":"plugin.gemini-live.voice","label":"Voice","section":"plugins","control":{"kind":"voice"},"value":"aoede","default":"aoede","isChanged":false},
                {"key":"plugin.gemini-live.language","label":"Language","section":"plugins","control":{"kind":"text"},"value":"Automatic","default":"Automatic","isChanged":false},
                {"key":"plugin.gemini-live.speed","label":"Speed","section":"plugins","control":{"kind":"pills"},"value":"normal","default":"normal","isChanged":false},
                {"key":"plugin.gemini-live.ticks","label":"Soft ticks","section":"plugins","control":{"kind":"switch"},"value":true,"default":true,"isChanged":false}
              ],
              "plugins": [{"id":"gemini-live","name":"Gemini Live","isEnabled":true,"isPendingApproval":false}]
            }
            """.trimIndent(),
        ).jsonObject
        val view = SettingsView.of(obj)
        assertEquals(
            listOf(
                "plugin.gemini-live._enabled",
                "plugin.gemini-live.voice",
                "plugin.gemini-live.language",
                "plugin.gemini-live.speed",
                "plugin.gemini-live.ticks",
            ),
            view.pluginSettings("gemini-live").map { it.key },
        )
    }

    @Test fun endOrUnpairWhileMicIsStillOpeningClosesMicImmediately() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val micOpenLatch = java.util.concurrent.CountDownLatch(1)
            val micStarted = java.util.concurrent.CountDownLatch(1)
            var stopped = 0
            val blockingAudio = object : LiveVoiceAudio {
                override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
                    micStarted.countDown()
                    micOpenLatch.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    return AudioStartResult.Started
                }
                override fun setSpeed(speed: Double) = Unit
                override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = Unit
                override fun flushPlayback() = Unit
                override fun stopMicrophone() = Unit
                override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
                override fun stop() { stopped++ }
            }
            val session = LiveVoiceSession(
                scope = scope,
                transport = ScriptedTransport(),
                audio = blockingAudio,
                ioDispatcher = Dispatchers.IO,
            )
            session.start()
            assertTrue(micStarted.await(2, java.util.concurrent.TimeUnit.SECONDS))
            // End arrives while `audio.start()` is still blocked opening the mic.
            session.end(sendEnd = false)
            micOpenLatch.countDown()
            kotlinx.coroutines.delay(150)
            assertFalse(session.state.value.isLive)
            assertTrue("Late-opened mic must be closed immediately", stopped >= 2)
        } finally {
            scope.cancel()
        }
    }

    @Test fun quickEndThenStartOpensOneMicrophoneAtATime() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val firstIsOpening = java.util.concurrent.CountDownLatch(1)
            val letFirstOpen = java.util.concurrent.CountDownLatch(1)
            val secondIsOpening = java.util.concurrent.CountDownLatch(1)
            val starts = java.util.concurrent.atomic.AtomicInteger()
            val calls = CopyOnWriteArrayList<String>()
            val audio = object : LiveVoiceAudio {
                override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
                    val n = starts.incrementAndGet()
                    calls += "open $n"
                    if (n == 1) {
                        firstIsOpening.countDown()
                        letFirstOpen.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    } else {
                        secondIsOpening.countDown()
                    }
                    calls += "opened $n"
                    return AudioStartResult.Started
                }
                override fun setSpeed(speed: Double) = Unit
                override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = Unit
                override fun flushPlayback() = Unit
                override fun stopMicrophone() = Unit
                override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
                override fun stop() { calls += "stop" }
            }
            val session = LiveVoiceSession(scope, ScriptedTransport(), audio)
            session.start()
            assertTrue(firstIsOpening.await(5, java.util.concurrent.TimeUnit.SECONDS))
            session.end()
            session.start()
            assertFalse("the second waits for the first", secondIsOpening.await(200, java.util.concurrent.TimeUnit.MILLISECONDS))
            letFirstOpen.countDown()
            assertTrue(secondIsOpening.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals("the first is closed before the second opens", listOf("opened 1", "stop", "open 2"), calls.dropWhile { it != "opened 1" }.take(3))
            assertTrue("the second conversation stays open", session.state.value.isLive)
        } finally {
            scope.cancel()
        }
    }

    @Test fun bluetoothRouteFollowsHeadsetAndEndsOnlyOnDisconnect() {
        assertEquals(LiveVoiceAudioEngine.RouteAction.FollowHeadset, LiveVoiceAudioEngine.routeChangeAction(wasHeadset = false, isNowHeadset = true))
        assertEquals(LiveVoiceAudioEngine.RouteAction.FollowHeadset, LiveVoiceAudioEngine.routeChangeAction(wasHeadset = true, isNowHeadset = true))
        assertEquals(LiveVoiceAudioEngine.RouteAction.End, LiveVoiceAudioEngine.routeChangeAction(wasHeadset = true, isNowHeadset = false))
        assertEquals(LiveVoiceAudioEngine.RouteAction.Keep, LiveVoiceAudioEngine.routeChangeAction(wasHeadset = false, isNowHeadset = false))
    }

    private class Lost(scope: CoroutineScope) {
        val transport = ScriptedTransport()
        val audio = FakeAudio()
        private val waits = CopyOnWriteArrayList<CompletableDeferred<Unit>>()
        val session = LiveVoiceSession(
            scope = scope,
            transport = transport,
            audio = audio,
            ioDispatcher = Dispatchers.Unconfined,
            sleepMs = { yield() },
            screenSleepMs = { CompletableDeferred<Unit>().await() },
            reconnectSleepMs = { CompletableDeferred<Unit>().also { gate -> waits += gate }.await() },
        )
        val state get() = session.state.value

        suspend fun talking(): Lost = apply {
            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_a", 1.0))
        }

        /** Lets the wait before the next try pass. */
        fun retry() = waits.last().complete(Unit)

        suspend fun until(what: String, isTrue: () -> Boolean) {
            repeat(2_000) { if (isTrue()) return else kotlinx.coroutines.delay(1) }
            throw AssertionError("never: $what")
        }
    }

    @Test fun aLostConnectionComesBackToTheSameConversation() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            Lost(scope).talking().run {
                transport.emit(LiveVoiceEvent.Said("Half an ans"))
                transport.emit(LiveVoiceEvent.Sound(ByteArray(2)))
                assertEquals(LiveVoiceState.Speaker.Life, state.speaking)
                transport.isUnreachable = true
                assertTrue(session.sendText("Call Nora"))
                until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                assertEquals("Reconnecting", FrozenLiveBar().updated(state).run { liveVoiceDisplayWords(words, isMuted, phase) })
                assertEquals(0, audio.stoppedCount)
                assertTrue(audio.flushCount > 0)
                assertTrue(session.isHearing)

                // What he says meanwhile is kept, bounded, and goes nowhere yet; the bars rest.
                val posts = transport.posted.size
                val screens = transport.postedScreens.size
                repeat(5) { audio.emitMic(ByteArray(LiveVoiceSession.MAX_BUFFERED_PCM_BYTES / 2), rms = 0.9f) }
                assertEquals(LiveVoiceState.Speaker.None, state.speaking)
                assertEquals(posts, transport.posted.size)
                assertEquals(screens, transport.postedScreens.size)

                transport.isUnreachable = false
                retry()
                until("asked again") { transport.resumes.size == 2 }
                assertEquals(listOf(null, "lv_a"), transport.resumes.toList())
                assertEquals(false, transport.lastGreets)
                transport.emit(LiveVoiceEvent.Ready("lv_a", 1.0))
                until("sound sent") { transport.posted.size >= posts + 3 }
                val after = transport.posted.drop(posts)
                assertEquals("Call Nora", after.first().text)
                assertEquals(listOf(1, 2, 3), after.take(3).map { it.n })
                assertTrue(after.sumOf { it.pcmSize ?: 0 } <= LiveVoiceSession.MAX_BUFFERED_PCM_BYTES)
                assertEquals("Half an ans", state.words)
                assertNull(state.returnedDraft)
                session.end()
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun aNewConversationAfterALossCountsFromOneAndGivesBackWordsThatMayHaveArrived() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            Lost(scope).talking().run {
                session.sendText("One")
                until("sent") { transport.posted.size == 1 }
                transport.isUnreachable = true
                session.sendText("Maybe sent")
                until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                session.sendText("Not sent")
                transport.isUnreachable = false
                retry()
                until("asked again") { transport.resumes.size == 2 }
                transport.emit(LiveVoiceEvent.Ready("lv_b", 1.0))
                until("sent to the new one") { transport.posted.last().conversation == "lv_b" }
                assertEquals(PostedInput("lv_b", 1, null, "Not sent"), transport.posted.last())
                assertEquals("Maybe sent", state.returnedDraft)
                session.end()
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun aComputerRestartingLifeIsALostConnectionAndAnyOtherRefusalEndsIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            for (status in listOf(503, 500)) Lost(scope).talking().run {
                transport.unreachable = LifeError.Failed("Life answered $status.", status)
                transport.isUnreachable = true
                session.sendText("Call Nora")
                if (status == 503) {
                    until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                    session.end()
                } else {
                    until("over") { !state.isLive }
                }
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun aRefusedPostAsksTheComputerWhetherItsVoiceWasLostOrOver() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            for (isOver in listOf(false, true)) Lost(scope).talking().run {
                transport.return409OnInput = true
                session.sendText("Call Nora")
                until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                assertEquals(0, audio.stoppedCount)
                transport.return409OnInput = false
                retry()
                until("asked again") { transport.resumes.size == 2 }
                if (isOver) {
                    transport.emit(LiveVoiceEvent.Ended("replaced", null))
                    assertFalse(state.isLive)
                    assertEquals("Call Nora", state.returnedDraft)
                } else {
                    transport.emit(LiveVoiceEvent.Ready("lv_b", 1.0))
                    until("sent to the next one") { transport.posted.size == 2 }
                    assertEquals(PostedInput("lv_b", 1, null, "Call Nora"), transport.posted.last())
                    assertNull(state.returnedDraft)
                    session.end()
                }
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun anEndASignOutAndEndWhileReconnectingNeverOpenItAgain() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            for (signOut in listOf(LifeError.NotPaired, LifeError.UnknownPhone)) Lost(scope).talking().run {
                transport.streamFailure = signOut
                transport.closeStream()
                until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                retry()
                until("over") { !state.isLive }
                assertNull(state.notice)
                assertEquals(2, transport.resumes.size)
            }
            Lost(scope).talking().run {
                transport.emit(LiveVoiceEvent.Ended("replaced", null))
                transport.closeStream()
                assertFalse(state.isLive)
                assertEquals(1, transport.resumes.size)
            }
            Lost(scope).talking().run {
                transport.isUnreachable = true
                session.sendText("Maybe sent")
                until("reconnecting") { state.phase == LiveVoiceState.Phase.Reconnecting }
                session.end()
                assertFalse(state.isLive)
                assertEquals("Maybe sent", state.returnedDraft)
                retry()
                until("told the computer") { transport.endedConversations.toList() == listOf("lv_a") }
                assertEquals(1, transport.resumes.size)
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun typedWordsDuringGoodbyeAndUnsentOnEndAreNeverLostOrDuplicated() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val gate = CompletableDeferred<Unit>()
            val audio = FakeAudio().apply { drainGate = gate }
            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
            )
            session.start()
            transport.awaitOpen()
            // Queue text before `ready` so it has not been sent yet when goodbye arrives.
            assertTrue(session.sendText("unsent draft"))
            transport.emit(LiveVoiceEvent.Ended("goodbye", null))
            yield()
            assertTrue(session.state.value.isDrainingGoodbye)
            assertEquals("unsent draft", session.state.value.returnedDraft)
            session.consumeReturnedDraft()
            assertNull(session.state.value.returnedDraft)
            // Typing during goodbye returns false so composer sends it the ordinary way.
            assertFalse(session.sendText("ordinary message"))
            gate.complete(Unit)
            yield()
            assertEquals(0, transport.posted.size)
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun mutedBarSaysMutedAndVoiceRowShowsNameNeverRawId() {
        assertEquals("Listening", liveVoiceDisplayWords("", isMuted = false, LiveVoiceState.Phase.Active))
        assertEquals("Connecting", liveVoiceDisplayWords("", isMuted = false, LiveVoiceState.Phase.Connecting))
        assertEquals("Connecting", liveVoiceDisplayWords("", isMuted = true, LiveVoiceState.Phase.Connecting))
        assertEquals("Reconnecting", liveVoiceDisplayWords("", isMuted = true, LiveVoiceState.Phase.Reconnecting))
        assertEquals("Muted", liveVoiceDisplayWords("", isMuted = true, LiveVoiceState.Phase.Active))
        assertEquals("Hello", liveVoiceDisplayWords("Hello", isMuted = true, LiveVoiceState.Phase.Connecting))

        val voices = listOf(LiveVoiceVoice("aoede", "Aoede", "Light and relaxed"))
        assertNull(voiceDisplayName(null, "aoede"))
        assertNull(voiceDisplayName(voices, "fr-fr-voice-3"))
        assertEquals("Aoede", voiceDisplayName(voices, "aoede"))
    }

    @Test fun audioProxyForwardsLateStopWhenStopArrivedDuringStart() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val micOpenLatch = java.util.concurrent.CountDownLatch(1)
            val micStarted = java.util.concurrent.CountDownLatch(1)
            var stopped = 0
            val backingAudio = object : LiveVoiceAudio {
                override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
                    micStarted.countDown()
                    micOpenLatch.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    return AudioStartResult.Started
                }
                override fun setSpeed(speed: Double) = Unit
                override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = Unit
                override fun flushPlayback() = Unit
                override fun stopMicrophone() = Unit
                override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
                override fun stop() { stopped++ }
            }
            val proxy = LiveVoiceAudioProxy { backingAudio }
            val session = LiveVoiceSession(
                scope = scope,
                transport = ScriptedTransport(),
                audio = proxy,
                ioDispatcher = Dispatchers.IO,
            )
            session.start()
            assertTrue(micStarted.await(2, java.util.concurrent.TimeUnit.SECONDS))
            // `end()` calls `proxy.stop()` while `start()` is still opening; the late `proxy.stop()` after `start()` must ALSO reach `backingAudio`.
            session.end(sendEnd = false)
            micOpenLatch.countDown()
            kotlinx.coroutines.delay(150)
            assertFalse(session.state.value.isLive)
            assertTrue("Both mid-start stop and late stop must reach the engine through Store's proxy", stopped >= 2)
        } finally {
            scope.cancel()
        }
    }

    @Test fun audioLifecycleCancelsOpeningStartAndSerializesTeardownOffCallerThread() {
        val lifecycle = AudioLifecycle()
        val callerThread = Thread.currentThread().name

        // 1. Stop arriving while start is opening marks that epoch cancelled.
        val openingEpoch = lifecycle.beginStart()
        assertFalse(lifecycle.isCancelled(openingEpoch))
        val teardownStarted = java.util.concurrent.CountDownLatch(1)
        val releaseTeardown = java.util.concurrent.CountDownLatch(1)
        val teardownFinished = java.util.concurrent.atomic.AtomicBoolean(false)
        val teardownThreadName = java.util.concurrent.atomic.AtomicReference<String>()
        lifecycle.requestStop {
            teardownThreadName.set(Thread.currentThread().name)
            teardownStarted.countDown()
            releaseTeardown.await(5, java.util.concurrent.TimeUnit.SECONDS)
            teardownFinished.set(true)
        }
        assertTrue(lifecycle.isCancelled(openingEpoch))
        assertTrue(teardownStarted.await(2, java.util.concurrent.TimeUnit.SECONDS))
        assertTrue("Teardown must run off the caller thread", teardownThreadName.get() != callerThread)

        // 2. A new start waits for the previous teardown to finish and is NOT cancelled by the earlier stop.
        val nextStartDone = java.util.concurrent.CountDownLatch(1)
        val nextStartSawTeardownDone = java.util.concurrent.atomic.AtomicBoolean(false)
        val nextEpochRef = java.util.concurrent.atomic.AtomicLong(-1L)
        Thread {
            val epoch = lifecycle.beginStart()
            nextStartSawTeardownDone.set(teardownFinished.get())
            nextEpochRef.set(epoch)
            nextStartDone.countDown()
        }.start()
        Thread.sleep(60)
        assertFalse("New start must wait while previous teardown is still running", nextStartDone.count == 0L)
        releaseTeardown.countDown()
        assertTrue(nextStartDone.await(2, java.util.concurrent.TimeUnit.SECONDS))
        assertTrue(nextStartSawTeardownDone.get())
        assertFalse(lifecycle.isCancelled(nextEpochRef.get()))
    }

    @Test fun startingLiveVoiceRunsBeforeStartHookAndStopsActiveVoiceSample() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val order = mutableListOf<String>()
            var sampleStopped = 0
            val stopper: () -> Unit = { sampleStopped++ }
            PluginVoiceCache.registerSampleStopper(stopper)
            val audio = object : LiveVoiceAudio {
                override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
                    order += "audio.start"
                    return AudioStartResult.Failed
                }
                override fun setSpeed(speed: Double) = Unit
                override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = Unit
                override fun flushPlayback() = Unit
                override fun stopMicrophone() = Unit
                override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
                override fun stop() = Unit
            }
            val session = LiveVoiceSession(
                scope = scope,
                transport = ScriptedTransport(),
                audio = audio,
                onBeforeStart = {
                    order += "beforeStart"
                    PluginVoiceCache.stopActiveSample()
                },
                ioDispatcher = Dispatchers.Unconfined,
            )

            session.start(greets = false)
            assertEquals(listOf("beforeStart", "audio.start"), order)
            assertEquals(1, sampleStopped)

            session.start(greets = true)
            assertEquals(listOf("beforeStart", "audio.start", "beforeStart", "audio.start"), order)
            assertEquals(2, sampleStopped)

            // Clearing with a different stopper does not drop the registered one; clearing with the same one does.
            PluginVoiceCache.clearSampleStopper {}
            PluginVoiceCache.stopActiveSample()
            assertEquals(3, sampleStopped)
            PluginVoiceCache.clearSampleStopper(stopper)
            PluginVoiceCache.stopActiveSample()
            assertEquals(3, sampleStopped)
        } finally {
            scope.cancel()
        }
    }

    @Test fun headsetTrackerIgnoresInitialSpeakerCallbackUntilHeadsetConfirmed() {
        val tracker = HeadsetRouteTracker(initialConfirmedHeadset = false)
        // Late first callback reporting speaker while Bluetooth headset is still switching over must NOT end the call.
        assertEquals(LiveVoiceAudioEngine.RouteAction.Keep, tracker.onDeviceChanged(isNowHeadset = false))
        assertFalse(tracker.isOnHeadset)
        // Once Bluetooth headset is confirmed active, tracker follows it and marks headset on.
        assertEquals(LiveVoiceAudioEngine.RouteAction.FollowHeadset, tracker.onDeviceChanged(isNowHeadset = true))
        assertTrue(tracker.isOnHeadset)
        // Only after headset was confirmed does switching back to speaker end the conversation.
        assertEquals(LiveVoiceAudioEngine.RouteAction.End, tracker.onDeviceChanged(isNowHeadset = false))
        assertFalse(tracker.isOnHeadset)
    }

    @Test fun notificationAgeAcceptsFiveSecondsFutureSkewAndRejectsOlderThanMinute() {
        assertTrue(isLiveVoiceNotificationFresh(-5_000L))
        assertFalse(isLiveVoiceNotificationFresh(-5_001L))
        assertTrue(isLiveVoiceNotificationFresh(0L))
        assertTrue(isLiveVoiceNotificationFresh(59_999L))
        assertFalse(isLiveVoiceNotificationFresh(60_000L))
    }

    @Test fun closingBarFreezesLastWordsColorAndMuteStateNeverBlinkingToListening() {
        val liveWithWords = LiveVoiceState(
            phase = LiveVoiceState.Phase.Active,
            speaker = LiveVoiceState.Speaker.Life,
            speaking = LiveVoiceState.Speaker.Life,
            words = "Let me look.",
            isMuted = true,
            level = 0.7f,
        )
        val frozenWhileLive = FrozenLiveBar().updated(liveWithWords)
        assertEquals("Let me look.", liveVoiceDisplayWords(frozenWhileLive.words, frozenWhileLive.isMuted, frozenWhileLive.phase))
        assertEquals(LiveVoiceState.Speaker.Life, frozenWhileLive.speaker)
        assertTrue(frozenWhileLive.isMuted)

        // End resets `LiveVoiceState` to Idle with empty words and speaking = None; the closing bar keeps the last shown snapshot.
        val closedState = LiveVoiceState(phase = LiveVoiceState.Phase.Idle)
        val frozenWhileClosing = frozenWhileLive.updated(closedState)
        assertEquals("Let me look.", liveVoiceDisplayWords(frozenWhileClosing.words, frozenWhileClosing.isMuted, frozenWhileClosing.phase))
        assertEquals(LiveVoiceState.Speaker.Life, frozenWhileClosing.speaker)
        assertTrue(frozenWhileClosing.isMuted)
        assertEquals(LiveVoiceState.Speaker.None, closedState.speaking)

        // Starting a fresh conversation later says "Connecting", and "Listening" only once the voice is ready.
        val freshStart = LiveVoiceState(phase = LiveVoiceState.Phase.Connecting)
        val afterRestart = frozenWhileClosing.updated(freshStart)
        assertEquals("Connecting", liveVoiceDisplayWords(afterRestart.words, afterRestart.isMuted, afterRestart.phase))
        val ready = afterRestart.updated(freshStart.copy(phase = LiveVoiceState.Phase.Active))
        assertEquals("Listening", liveVoiceDisplayWords(ready.words, ready.isMuted, ready.phase))
        assertEquals(LiveVoiceState.Speaker.None, afterRestart.speaker)
        assertFalse(afterRestart.isMuted)
    }

    @Test fun screenSentOnReadyOnlyOnChangeAndRetriesSilentlyAfter500() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio()
            var currentScreen: AskedFrom? = AskedFrom(tab = "thread", visible = listOf("entry_1"))
            val nextScreenTick = java.util.concurrent.atomic.AtomicReference<CompletableDeferred<Unit>?>(null)

            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                readScreenInFront = { currentScreen },
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
                screenSleepMs = {
                    val gate = CompletableDeferred<Unit>()
                    nextScreenTick.set(gate)
                    gate.await()
                },
            )

            suspend fun tickScreen() {
                nextScreenTick.getAndSet(null)?.complete(Unit)
                yield()
            }

            session.start()
            transport.awaitOpen()
            assertEquals("Nothing sent before ready", 0, transport.postedScreens.size)

            // Sent once when `ready` arrives.
            transport.emit(LiveVoiceEvent.Ready("lv_scr", 1.0))
            yield()
            assertEquals(1, transport.postedScreens.size)
            assertEquals(PostedScreen("lv_scr", AskedFrom(tab = "thread", visible = listOf("entry_1"))), transport.postedScreens[0])

            // Unchanged screen on the next 1 s look sends nothing.
            tickScreen()
            assertEquals(1, transport.postedScreens.size)

            // Changed screen with 500 (`Failed`) is silent, does not disturb the session, and retries next tick.
            val cardScreen = AskedFrom(open = "dec_1", visible = listOf("dec_1"))
            currentScreen = cardScreen
            transport.screenResponse = { LiveVoiceScreenResult.Failed }
            tickScreen()
            assertEquals(2, transport.postedScreens.size)
            assertEquals(cardScreen, transport.postedScreens[1].screen)
            assertTrue("500 must never end the conversation", session.state.value.isLive)
            assertNull("500 must stay silent", session.state.value.notice)

            // Next tick retries the same unaccepted screen and succeeds.
            transport.screenResponse = { LiveVoiceScreenResult.Accepted }
            tickScreen()
            assertEquals(3, transport.postedScreens.size)
            assertEquals(cardScreen, transport.postedScreens[2].screen)

            // Once accepted, unchanged screen does not send again.
            tickScreen()
            assertEquals(3, transport.postedScreens.size)

            // Moving off a screen (`null`) sends empty `AskedFrom()` so the server clears the previous screen.
            currentScreen = null
            tickScreen()
            assertEquals(4, transport.postedScreens.size)
            assertEquals(AskedFrom(), transport.postedScreens[3].screen)

            session.end()
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun screenStopsForConversationOn404WithoutDisturbingSession() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport().apply {
                screenResponse = { LiveVoiceScreenResult.Stop }
            }
            val audio = FakeAudio()
            var currentScreen: AskedFrom? = AskedFrom(tab = "thread")
            var screenSleeps = 0

            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                readScreenInFront = { currentScreen },
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
                screenSleepMs = {
                    screenSleeps++
                    CompletableDeferred<Unit>().await()
                },
            )

            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_old", 1.0))
            yield()

            assertEquals(1, transport.postedScreens.size)
            assertEquals("Loop must exit immediately on 404 without scheduling another look", 0, screenSleeps)
            assertTrue("404 must never end the conversation", session.state.value.isLive)
            assertNull("404 must stay silent", session.state.value.notice)

            // Changing the screen afterwards never sends again.
            currentScreen = AskedFrom(open = "matter_1")
            yield()
            assertEquals(1, transport.postedScreens.size)

            session.end()
            transport.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun screenStoppedAtTeardownAndNeverRunsTwoAtOnce() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val transport = ScriptedTransport()
            val audio = FakeAudio()
            var currentScreen: AskedFrom? = AskedFrom(tab = "thread")
            val nextScreenTick = java.util.concurrent.atomic.AtomicReference<CompletableDeferred<Unit>?>(null)

            val session = LiveVoiceSession(
                scope = scope,
                transport = transport,
                audio = audio,
                readScreenInFront = { currentScreen },
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
                screenSleepMs = {
                    val gate = CompletableDeferred<Unit>()
                    nextScreenTick.set(gate)
                    gate.await()
                },
            )

            session.start()
            transport.awaitOpen()
            transport.emit(LiveVoiceEvent.Ready("lv_end", 1.0))
            yield()
            assertEquals(1, transport.postedScreens.size)

            // End cancels the screen loop: changing screen and completing any pending tick sends nothing.
            session.end()
            currentScreen = AskedFrom(open = "person_1")
            nextScreenTick.getAndSet(null)?.complete(Unit)
            yield()
            assertEquals(1, transport.postedScreens.size)
            transport.closeStream()

            // Also verify goodbye drain cancels the screen loop before playback finishes.
            val transport2 = ScriptedTransport()
            val goodbyeGate = CompletableDeferred<Unit>()
            val audio2 = FakeAudio().apply { drainGate = goodbyeGate }
            val session2 = LiveVoiceSession(
                scope = scope,
                transport = transport2,
                audio = audio2,
                readScreenInFront = { currentScreen },
                ioDispatcher = Dispatchers.Unconfined,
                sleepMs = { CompletableDeferred<Unit>().await() },
                screenSleepMs = {
                    val gate = CompletableDeferred<Unit>()
                    nextScreenTick.set(gate)
                    gate.await()
                },
            )
            session2.start()
            transport2.awaitOpen()
            transport2.emit(LiveVoiceEvent.Ready("lv_bye_scr", 1.0))
            yield()
            assertEquals(1, transport2.postedScreens.size)

            transport2.emit(LiveVoiceEvent.Ended("goodbye", "Goodbye."))
            currentScreen = AskedFrom(open = "card_2")
            nextScreenTick.getAndSet(null)?.complete(Unit)
            yield()
            assertEquals("Screen loop must stop when goodbye drain begins", 1, transport2.postedScreens.size)
            goodbyeGate.complete(Unit)
            yield()
            transport2.closeStream()
        } finally {
            scope.cancel()
        }
    }

    @Test fun buildsLiveVoiceScreenBodyWithoutNulls() {
        assertEquals(
            """{"conversation":"lv_1","screen":{}}""",
            buildLiveVoiceScreenBody("lv_1", AskedFrom()),
        )
        assertEquals(
            """{"conversation":"lv_1","screen":{"open":"dec_1","tab":"thread","visible":["dec_1"]}}""",
            buildLiveVoiceScreenBody("lv_1", AskedFrom(open = "dec_1", tab = "thread", visible = listOf("dec_1"))),
        )
    }

    @Test fun wordsGrowInPlaceAndOtherWordsAreAnotherRun() {
        val his = Color(0xFFFFFFFF)
        val life = Color(0xFF8AB4F8)
        val first = LiveVoiceRun(0, "We leave early", his)
        val long = "We leave early " + "and stop for lunch by the lake ".repeat(40)
        assertEquals(LiveVoiceRun(0, "We leave early and stop", his), first.then("We leave early and stop", his))
        // So many at once that nothing in sight stays: the old words fade as the new end comes in.
        assertEquals(LiveVoiceRun(1, long, his), first.then(long, his))
        // The transcriber heard the last word better.
        assertEquals(0, first.then("We leave earlier on Friday", his).id)
        assertEquals(1, first.then("Is it far?", his).id)
        assertEquals(1, first.then("We leave early too", life).id)
        assertEquals(14, keptWords("We leave early", long))
        assertEquals(0, keptWords("", long))
    }

    @Test fun aChunkFadesInOnlyFromWhereItIsInSight() {
        val words = NewWords()
        words.grew(1_300, 0L, from = 1_150)
        assertEquals(listOf(1_150 to 1_300), words.fresh.map { it.from to it.to })
        assertTrue(words.fresh.single().ends <= NewWords.SWEEP)
    }

    @Test fun decodesThreadEntriesWithAndWithoutVoiceExchange() {
        val page = LifeAPI.parseThread(
            """
            {
              "items": [
                {
                  "kind": "entry",
                  "id": 10,
                  "at": "2026-12-29T09:00:00Z",
                  "words": "What is on today?",
                  "answer": "Lunch with Ines at 13:00.",
                  "answeredAt": "2026-12-29T09:00:02Z"
                },
                {
                  "kind": "entry",
                  "id": 11,
                  "at": "2026-12-29T09:05:00Z",
                  "words": null,
                  "answer": "You're welcome! Have a good afternoon.",
                  "answeredAt": "2026-12-29T09:05:01Z",
                  "voiceExchange": { "heard": "Thanks, you too" }
                }
              ]
            }
            """.trimIndent(),
        )
        assertEquals(2, page.entries.size)

        val ordinary = ThreadEntry.of(page.entries[0], "e_10")
        assertNull(page.entries[0].voiceExchange)
        assertNull(ordinary.voiceExchange)
        assertEquals("What is on today?", ordinary.words)
        assertTrue(ordinary.isAsked)

        val voiced = ThreadEntry.of(page.entries[1], "e_11")
        assertEquals(VoiceExchange(heard = "Thanks, you too"), page.entries[1].voiceExchange)
        assertEquals(VoiceExchange(heard = "Thanks, you too"), voiced.voiceExchange)
        assertNull(page.entries[1].words)
        assertEquals("", voiced.words)
        assertFalse("Voice exchange must not count as an owner ask", voiced.isAsked)
        assertEquals("You're welcome! Have a good afternoon.", voiced.answer)
        assertEquals(ThreadEntry.Phase.Answered, voiced.phase)
    }
}
