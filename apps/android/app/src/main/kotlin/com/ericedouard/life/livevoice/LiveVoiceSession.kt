package com.ericedouard.life.livevoice

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.thread.AskedFrom
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Network contract for live voice, kept narrow so JVM unit tests run with a scripted transport. */
interface LiveVoiceTransport {
    suspend fun checkAvailable(): LiveVoiceInfo?
    suspend fun openConversation(greets: Boolean, onEvent: (LiveVoiceEvent) -> Unit)
    /** Returns true on 200, false on 409 (conversation over); throws on network or server errors. */
    suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray? = null, text: String? = null): Boolean
    /** Sends what is on screen (`POST /live-voice/screen`). */
    suspend fun sendScreen(conversation: String, screen: AskedFrom): LiveVoiceScreenResult = LiveVoiceScreenResult.Accepted
    suspend fun endConversation(conversation: String)
}

/** Real transport backed by [LifeAPI] over the Mac link. */
class LifeLiveVoiceTransport(private val api: () -> LifeAPI?) : LiveVoiceTransport {
    override suspend fun checkAvailable(): LiveVoiceInfo? = api()?.readLiveVoice()

    override suspend fun openConversation(greets: Boolean, onEvent: (LiveVoiceEvent) -> Unit) {
        val current = api() ?: throw LifeError.NotPaired
        current.watchLiveVoiceConversation(greets, onEvent)
    }

    override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?): Boolean {
        val current = api() ?: throw LifeError.NotPaired
        return current.sendLiveVoiceInput(conversation, n, pcm = pcm, text = text)
    }

    override suspend fun sendScreen(conversation: String, screen: AskedFrom): LiveVoiceScreenResult =
        api()?.sendLiveVoiceScreen(conversation, screen) ?: LiveVoiceScreenResult.Failed

    override suspend fun endConversation(conversation: String) {
        api()?.endLiveVoice(conversation)
    }
}

sealed interface AudioStartResult {
    data object Started : AudioStartResult
    data object PermissionRefused : AudioStartResult
    data object Failed : AudioStartResult
}

/** Audio hardware contract for live voice, kept narrow so JVM tests and emulator pictures need no microphone. */
interface LiveVoiceAudio {
    fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult
    fun setSpeed(speed: Double)
    /** Plays 24 kHz PCM; invokes `onLevel` with RMS while playing and `0f` once playback goes idle. */
    fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit)
    fun flushPlayback()
    /** Closes the microphone immediately while letting already-queued playback finish. */
    fun stopMicrophone()
    /** Suspends until queued playback finishes or `maxWaitMs` elapses. */
    suspend fun awaitPlaybackDrain(maxWaitMs: Long)
    fun stop()
}

/** Stateless delegating proxy so `stop()` called during `start()` always reaches the live engine. */
internal class LiveVoiceAudioProxy(private val resolve: () -> LiveVoiceAudio) : LiveVoiceAudio {
    override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult =
        resolve().start(onPcm, onSystemEnd)
    override fun setSpeed(speed: Double) = resolve().setSpeed(speed)
    override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = resolve().play(pcm24k, onLevel)
    override fun flushPlayback() = resolve().flushPlayback()
    override fun stopMicrophone() = resolve().stopMicrophone()
    override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = resolve().awaitPlaybackDrain(maxWaitMs)
    override fun stop() = resolve().stop()
}

/** Whether a tapped answer notification's entry is fresh enough to start live voice (-5 s to +60 s, matching iOS). */
internal fun isLiveVoiceNotificationFresh(ageMs: Long): Boolean =
    ageMs >= -LIVE_VOICE_NOTIFICATION_SKEW_MS && ageMs < LIVE_VOICE_NOTIFICATION_WINDOW_MS

private const val LIVE_VOICE_NOTIFICATION_SKEW_MS = 5_000L
private const val LIVE_VOICE_NOTIFICATION_WINDOW_MS = 60_000L

data class LiveVoiceState(
    val info: LiveVoiceInfo? = null,
    val phase: Phase = Phase.Idle,
    /** Whose words are currently shown in the transcript (`words`). */
    val speaker: Speaker = Speaker.None,
    /** Who is actually producing sound right now (mic above noise floor or audio playing), driving the level bars. */
    val speaking: Speaker = Speaker.None,
    val words: String = "",
    val isMuted: Boolean = false,
    val isDrainingGoodbye: Boolean = false,
    val level: Float = 0f,
    val notice: String? = null,
    val isPermissionRefused: Boolean = false,
    /** Typed words queued while live that were never sent before the conversation ended, restored to the field once. */
    val returnedDraft: String? = null,
) {
    enum class Phase { Idle, Connecting, Active }
    enum class Speaker { None, Owner, Life }

    val isAvailable: Boolean get() = info != null
    val isLive: Boolean get() = phase != Phase.Idle
}

/**
 * Plain Kotlin state machine for a live voice conversation.
 * - Opens the microphone at tap and buffers up to 4 s of 16 kHz PCM until `ready`.
 * - Sends numbered posts (`n = 1, 2, ...`), one in flight, at least 160 ms of PCM each, retrying the same `n` once on a lost reply.
 * - While muted, sends an empty heartbeat post every 3 s.
 * - Never plays late sound arriving after end; `interrupted` flushes playback immediately.
 * - Refreshes the thread on `asked` and `answered`.
 */
class LiveVoiceSession(
    private val scope: CoroutineScope,
    private val transport: LiveVoiceTransport,
    private val audio: LiveVoiceAudio,
    private val onRefreshThread: () -> Unit = {},
    private val onPresenceChanged: (LiveVoiceInfo?) -> Unit = {},
    private val onActiveChanged: (Boolean) -> Unit = {},
    private val onBeforeStart: () -> Unit = {},
    private val readScreenInFront: () -> AskedFrom? = { null },
    initialInfo: LiveVoiceInfo? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleepMs: suspend (Long) -> Unit = { delay(it) },
    private val screenSleepMs: suspend (Long) -> Unit = { delay(it) },
) {
    private val _state = MutableStateFlow(LiveVoiceState(info = initialInfo))
    val state: StateFlow<LiveVoiceState> = _state.asStateFlow()

    /** The phone's microphone is this conversation's: what the pendant hears meanwhile goes to no other ask. */
    val isHearing: Boolean get() = _state.value.run { isLive && !isDrainingGoodbye }

    private val lock = Any()
    /** One microphone opens at a time: a quick End then Start waits until the first has closed. */
    private val opening = Mutex()
    private val pendingPcm = ByteArrayOutputStream()
    private val pendingTexts = ArrayDeque<String>()
    private var conversationId: String? = null
    private var nextSeq = 1
    private var generation = 0L
    private var lastSentAtMs = 0L
    private var isDrainingGoodbye = false
    private var streamJob: Job? = null
    private var senderJob: Job? = null
    private var screenJob: Job? = null
    private var drainJob: Job? = null
    private var startJob: Job? = null

    /** Checks `GET /live-voice` alongside thread refreshes; errors change nothing. */
    suspend fun refreshAvailability() {
        val loaded = try {
            withContext(ioDispatcher) { transport.checkAvailable() }
        } catch (_: CancellationException) {
            throw CancellationException()
        } catch (_: Throwable) {
            return
        }
        onPresenceChanged(loaded)
        _state.update { it.copy(info = loaded) }
    }

    /** Starts a live voice conversation. Opens the mic immediately so early words are buffered until `ready`. */
    fun start(greets: Boolean = false) {
        if (_state.value.isLive) return
        onBeforeStart()
        val gen: Long
        synchronized(lock) {
            gen = ++generation
            pendingPcm.reset()
            pendingTexts.clear()
            conversationId = null
            nextSeq = 1
            lastSentAtMs = nowMs()
            isDrainingGoodbye = false
        }
        _state.update {
            it.copy(
                phase = LiveVoiceState.Phase.Connecting,
                speaker = LiveVoiceState.Speaker.None,
                speaking = LiveVoiceState.Speaker.None,
                words = "",
                isMuted = false,
                isDrainingGoodbye = false,
                level = 0f,
                notice = null,
                isPermissionRefused = false,
            )
        }
        startJob = scope.launch {
            val audioResult = withContext(ioDispatcher) {
                opening.withLock {
                    if (isStale(gen)) return@withLock AudioStartResult.Failed
                    audio.start(
                        onPcm = { chunk, rms -> onMicChunk(gen, chunk, rms) },
                        onSystemEnd = { finish(gen, notice = null, notifyServer = true) },
                    ).also { result ->
                        // `end()` while the microphone was still opening cancels this job, so nothing after this block runs:
                        // the late microphone is closed here.
                        if (isStale(gen) && result == AudioStartResult.Started) audio.stop()
                    }
                }
            }
            if (isStale(gen)) return@launch
            when (audioResult) {
                AudioStartResult.PermissionRefused -> {
                    synchronized(lock) { if (generation == gen) generation++ }
                    _state.update {
                        it.copy(
                            phase = LiveVoiceState.Phase.Idle,
                            notice = PERMISSION_NOTICE,
                            isPermissionRefused = true,
                        )
                    }
                    return@launch
                }
                AudioStartResult.Failed -> {
                    synchronized(lock) { if (generation == gen) generation++ }
                    _state.update {
                        it.copy(
                            phase = LiveVoiceState.Phase.Idle,
                            notice = MIC_BUSY_NOTICE,
                            isPermissionRefused = false,
                        )
                    }
                    return@launch
                }
                AudioStartResult.Started -> Unit
            }
            onActiveChanged(true)
            streamJob = scope.launch {
                try {
                    withContext(ioDispatcher) {
                        transport.openConversation(greets) { event -> handleEvent(gen, event) }
                    }
                    // Stream closed cleanly without an explicit ended event (unless goodbye drain owns closing).
                    val draining = synchronized(lock) { generation == gen && isDrainingGoodbye }
                    if (!draining) finish(gen, notice = CONNECTION_LOST_NOTICE, notifyServer = false)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    val isSignOut = e is LifeError.NotPaired || e is LifeError.UnknownPhone
                    finish(gen, notice = if (isSignOut) null else CONNECTION_LOST_NOTICE, notifyServer = false)
                }
            }
        }
    }

    /** Queues typed words to go into the open conversation via `POST /live-voice/input` as `text`.
     * Returns false while idle or draining a goodbye so typed words go the ordinary way instead. */
    fun sendText(raw: String): Boolean {
        val text = raw.trim()
        if (text.isEmpty() || !_state.value.isLive) return false
        synchronized(lock) {
            if (isDrainingGoodbye) return false
            pendingTexts.addLast(text)
        }
        return true
    }

    /** Clears `returnedDraft` once the composer has restored the unsent text into the field. */
    fun consumeReturnedDraft() {
        _state.update { it.copy(returnedDraft = null) }
    }

    /** Toggles microphone mute. When muted, mic audio is dropped and empty heartbeats keep the conversation alive. */
    fun toggleMute() {
        if (!_state.value.isLive) return
        _state.update { current ->
            val muted = !current.isMuted
            if (muted) synchronized(lock) { pendingPcm.reset() }
            current.copy(
                isMuted = muted,
                speaking = if (muted && current.speaking == LiveVoiceState.Speaker.Owner) LiveVoiceState.Speaker.None else current.speaking,
                level = if (muted && current.speaking == LiveVoiceState.Speaker.Owner) 0f else current.level,
            )
        }
    }

    /** Ends the active conversation at once, stopping playback immediately. */
    fun end(sendEnd: Boolean = true) {
        val gen = synchronized(lock) { generation }
        finish(gen, notice = null, notifyServer = sendEnd)
    }

    fun dismissNotice() {
        _state.update { it.copy(notice = null, isPermissionRefused = false) }
    }

    /** Pairing changed or unpaired: ends any live conversation and clears remembered presence. */
    fun onPairingChanged(initialInfo: LiveVoiceInfo? = null) {
        end(sendEnd = false)
        _state.value = LiveVoiceState(info = initialInfo)
    }

    private fun onMicChunk(gen: Long, chunk: ByteArray, rms: Float) {
        val current = _state.value
        if (!current.isLive || current.isMuted) return
        synchronized(lock) {
            if (generation != gen || isDrainingGoodbye) return
            if (pendingPcm.size() + chunk.size <= MAX_BUFFERED_PCM_BYTES) {
                pendingPcm.write(chunk)
            } else {
                // Keep the newest audio if buffering before `ready` exceeds 4 s.
                val existing = pendingPcm.toByteArray()
                pendingPcm.reset()
                val keepFrom = (existing.size + chunk.size - MAX_BUFFERED_PCM_BYTES).coerceAtLeast(0)
                if (keepFrom < existing.size) pendingPcm.write(existing, keepFrom, existing.size - keepFrom)
                pendingPcm.write(chunk)
            }
        }
        val aboveFloor = rms >= MIC_NOISE_FLOOR
        _state.update { st ->
            // The bars rest until the voice is there to hear him; his words are kept for it meanwhile.
            if (st.phase != LiveVoiceState.Phase.Active || st.isMuted) st
            // While Life's sound is playing, echo in the mic must not steal the bars; `interrupted` or playback silence hands them over.
            else if (st.speaking == LiveVoiceState.Speaker.Life) st
            else if (aboveFloor) {
                st.copy(speaking = LiveVoiceState.Speaker.Owner, level = rms.coerceIn(0f, 1f))
            } else if (st.speaking == LiveVoiceState.Speaker.Owner) {
                st.copy(speaking = LiveVoiceState.Speaker.None, level = 0f)
            } else {
                st
            }
        }
    }

    private fun handleEvent(gen: Long, event: LiveVoiceEvent) {
        val active = synchronized(lock) { generation == gen && !isDrainingGoodbye }
        if (!active) return
        when (event) {
            is LiveVoiceEvent.Ready -> {
                synchronized(lock) {
                    if (generation != gen) return
                    conversationId = event.conversation
                    lastSentAtMs = nowMs()
                }
                audio.setSpeed(event.speed)
                _state.update { it.copy(phase = LiveVoiceState.Phase.Active) }
                startSenderLoop(gen, event.conversation)
                startScreenLoop(gen, event.conversation)
            }
            LiveVoiceEvent.Alive -> Unit
            is LiveVoiceEvent.Heard -> {
                _state.update {
                    if (!it.isLive) it
                    else it.copy(
                        speaker = LiveVoiceState.Speaker.Owner,
                        words = event.text,
                    )
                }
            }
            is LiveVoiceEvent.Said -> {
                _state.update {
                    if (!it.isLive) it
                    else it.copy(
                        speaker = LiveVoiceState.Speaker.Life,
                        words = event.text,
                    )
                }
            }
            is LiveVoiceEvent.Sound -> {
                // Drop late sound if the conversation already ended or started draining goodbye.
                if (synchronized(lock) { generation != gen || isDrainingGoodbye }) return
                audio.play(event.pcm) { rms ->
                    _state.update { st ->
                        if (!st.isLive) st
                        else if (rms > 0f) st.copy(speaking = LiveVoiceState.Speaker.Life, level = rms.coerceIn(0f, 1f))
                        else if (st.speaking == LiveVoiceState.Speaker.Life) st.copy(speaking = LiveVoiceState.Speaker.None, level = 0f)
                        else st
                    }
                }
            }
            LiveVoiceEvent.Interrupted -> {
                audio.flushPlayback()
                _state.update {
                    if (!it.isLive) it
                    else if (it.speaking == LiveVoiceState.Speaker.Life) {
                        it.copy(speaking = LiveVoiceState.Speaker.None, level = 0f)
                    } else it
                }
            }
            is LiveVoiceEvent.Asked -> onRefreshThread()
            is LiveVoiceEvent.Step -> Unit
            is LiveVoiceEvent.Answered -> onRefreshThread()
            is LiveVoiceEvent.Ended -> {
                if (event.reason == "goodbye") {
                    beginGoodbyeDrain(gen, notice = event.message)
                } else {
                    finish(gen, notice = event.message, notifyServer = false)
                }
            }
        }
    }

    /** On `ended` with `goodbye`, closes the mic immediately and lets queued playback finish (10 s max) before closing the bar. */
    private fun beginGoodbyeDrain(gen: Long, notice: String?) {
        val sJob: Job?
        val pJob: Job?
        val scJob: Job?
        val unsent: List<String>
        synchronized(lock) {
            if (generation != gen || isDrainingGoodbye) return
            isDrainingGoodbye = true
            pendingPcm.reset()
            unsent = pendingTexts.toList()
            pendingTexts.clear()
            sJob = streamJob
            streamJob = null
            pJob = senderJob
            senderJob = null
            scJob = screenJob
            screenJob = null
        }
        audio.stopMicrophone()
        scJob?.cancel()
        pJob?.cancel()
        sJob?.cancel()
        val returned = unsent.joinToString("\n").takeIf { it.isNotEmpty() }
        _state.update { st ->
            st.copy(
                isDrainingGoodbye = true,
                speaking = if (st.speaking == LiveVoiceState.Speaker.Owner) LiveVoiceState.Speaker.None else st.speaking,
                level = if (st.speaking == LiveVoiceState.Speaker.Owner) 0f else st.level,
                returnedDraft = returned ?: st.returnedDraft,
            )
        }
        drainJob = scope.launch {
            withContext(ioDispatcher) { audio.awaitPlaybackDrain(GOODBYE_DRAIN_MAX_MS) }
            finish(gen, notice = notice, notifyServer = false)
        }
    }

    /** Sends what is on screen once on `ready`, then once a second only when it differs from the last accepted one.
     * Stops for this conversation on 404/409; any other failure is silent and retried on the next look. */
    private fun startScreenLoop(gen: Long, conversation: String) {
        val next = scope.launch {
            var lastAccepted: AskedFrom? = null
            while (isActive) {
                if (synchronized(lock) { generation != gen || isDrainingGoodbye }) return@launch
                val current = runCatching { readScreenInFront() }.getOrNull() ?: AskedFrom()
                if (current != lastAccepted) {
                    val result = try {
                        withContext(ioDispatcher) { transport.sendScreen(conversation, current) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        LiveVoiceScreenResult.Failed
                    }
                    when (result) {
                        LiveVoiceScreenResult.Accepted -> lastAccepted = current
                        LiveVoiceScreenResult.Stop -> return@launch
                        LiveVoiceScreenResult.Failed -> Unit
                    }
                }
                screenSleepMs(SCREEN_POLL_MS)
            }
        }
        synchronized(lock) {
            if (generation != gen || isDrainingGoodbye) {
                next.cancel()
            } else {
                screenJob?.cancel()
                screenJob = next
            }
        }
    }

    private fun startSenderLoop(gen: Long, conversation: String) {
        senderJob?.cancel()
        senderJob = scope.launch {
            while (isActive) {
                if (synchronized(lock) { generation != gen }) return@launch
                val text = synchronized(lock) { pendingTexts.removeFirstOrNull() }
                if (text != null) {
                    if (!postWithOneRetry(gen, conversation, pcm = null, text = text)) return@launch
                    continue
                }
                val pcmChunk = synchronized(lock) {
                    if (pendingPcm.size() >= MIN_PCM_POST_BYTES) {
                        val all = pendingPcm.toByteArray()
                        pendingPcm.reset()
                        if (all.size <= LIVE_VOICE_MAX_PCM_BYTES) {
                            all
                        } else {
                            pendingPcm.write(all, LIVE_VOICE_MAX_PCM_BYTES, all.size - LIVE_VOICE_MAX_PCM_BYTES)
                            all.copyOfRange(0, LIVE_VOICE_MAX_PCM_BYTES)
                        }
                    } else null
                }
                if (pcmChunk != null) {
                    if (!postWithOneRetry(gen, conversation, pcm = pcmChunk, text = null)) return@launch
                    continue
                }
                val isMuted = _state.value.isMuted
                if (isMuted && nowMs() - lastSentAtMs >= MUTE_HEARTBEAT_MS) {
                    if (!postWithOneRetry(gen, conversation, pcm = null, text = null)) return@launch
                    continue
                }
                sleepMs(SENDER_POLL_MS)
            }
        }
    }

    private suspend fun postWithOneRetry(gen: Long, conversation: String, pcm: ByteArray?, text: String?): Boolean {
        val seq = synchronized(lock) {
            if (generation != gen) return false
            nextSeq++
        }
        var attempt = 0
        while (attempt < 2) {
            attempt++
            try {
                val accepted = withContext(ioDispatcher) {
                    transport.sendInput(conversation, seq, pcm = pcm, text = text)
                }
                lastSentAtMs = nowMs()
                if (!accepted) {
                    // 409 means the server ended before taking this text; return it so it is never lost.
                    if (text != null) synchronized(lock) { pendingTexts.addFirst(text) }
                    finish(gen, notice = null, notifyServer = false)
                    return false
                }
                return true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                val retryable = e is IOException || e is LifeError.Unreachable || e is LifeError.StreamDropped || e is LifeError.TimedOut
                if (!retryable || attempt >= 2) {
                    val isSignOut = e is LifeError.NotPaired || e is LifeError.UnknownPhone
                    finish(gen, notice = if (isSignOut) null else CONNECTION_LOST_NOTICE, notifyServer = false)
                    return false
                }
            }
        }
        return false
    }

    private fun isStale(gen: Long) = synchronized(lock) { generation != gen }

    private fun finish(gen: Long, notice: String?, notifyServer: Boolean) {
        val activeConversation: String?
        val stJob: Job?
        val sJob: Job?
        val pJob: Job?
        val scJob: Job?
        val dJob: Job?
        val unsent: List<String>
        synchronized(lock) {
            if (generation != gen) return
            generation++
            isDrainingGoodbye = false
            activeConversation = conversationId
            conversationId = null
            pendingPcm.reset()
            unsent = pendingTexts.toList()
            pendingTexts.clear()
            stJob = startJob
            startJob = null
            sJob = streamJob
            streamJob = null
            pJob = senderJob
            senderJob = null
            scJob = screenJob
            screenJob = null
            dJob = drainJob
            drainJob = null
        }
        audio.flushPlayback()
        audio.stop()
        dJob?.cancel()
        scJob?.cancel()
        pJob?.cancel()
        sJob?.cancel()
        stJob?.cancel()
        onActiveChanged(false)
        val returned = unsent.joinToString("\n").takeIf { it.isNotEmpty() }
        _state.update {
            it.copy(
                phase = LiveVoiceState.Phase.Idle,
                speaker = LiveVoiceState.Speaker.None,
                speaking = LiveVoiceState.Speaker.None,
                words = "",
                isMuted = false,
                isDrainingGoodbye = false,
                level = 0f,
                notice = notice?.takeIf { msg -> msg.isNotBlank() },
                isPermissionRefused = false,
                returnedDraft = returned ?: it.returnedDraft,
            )
        }
        if (notifyServer && activeConversation != null) {
            scope.launch(ioDispatcher + NonCancellable) {
                runCatching { transport.endConversation(activeConversation) }
            }
        }
    }

    companion object {
        /** 160 ms of 16 kHz mono signed 16-bit PCM = 5,120 bytes. */
        const val MIN_PCM_POST_BYTES = 5_120
        /** 4 seconds of pre-`ready` audio buffer at 16 kHz mono PCM16. */
        const val MAX_BUFFERED_PCM_BYTES = 16_000 * 2 * 4
        const val MUTE_HEARTBEAT_MS = 3_000L
        const val SCREEN_POLL_MS = 1_000L
        /** Maximum time to let queued playback finish after `ended` with reason `goodbye`. */
        const val GOODBYE_DRAIN_MAX_MS = 10_000L
        /** Microphone RMS floor above which the owner counts as speaking for the level bars. */
        const val MIC_NOISE_FLOOR = 0.06f
        private const val SENDER_POLL_MS = 40L
        const val PERMISSION_NOTICE = "Allow microphone access in Settings to talk with Life."
        const val MIC_BUSY_NOTICE = "The microphone is busy. Try again in a moment."
        const val CONNECTION_LOST_NOTICE = "The connection to your computer was lost."
    }
}
