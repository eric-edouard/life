package com.ericedouard.life.livevoice

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.AskedFrom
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
    /** `resume`: the conversation whose connection was lost. `ready` says whether the computer still held it. */
    suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit)
    /** Returns true on 200, false on 409 (conversation over); throws on network or server errors. */
    suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray? = null, text: String? = null): Boolean
    /** Sends what is on screen (`POST /live-voice/screen`). */
    suspend fun sendScreen(conversation: String, screen: AskedFrom): LiveVoiceScreenResult = LiveVoiceScreenResult.Accepted
    /** `byDevice`: the phone's own sound ended it, not the owner's End. */
    suspend fun endConversation(conversation: String, byDevice: Boolean)
}

/** Real transport backed by [LifeAPI] over the Mac link. */
class LifeLiveVoiceTransport(private val api: () -> LifeAPI?) : LiveVoiceTransport {
    override suspend fun checkAvailable(): LiveVoiceInfo? = api()?.readLiveVoice()

    override suspend fun openConversation(greets: Boolean, resume: String?, onEvent: (LiveVoiceEvent) -> Unit) {
        val current = api() ?: throw LifeError.NotPaired
        current.watchLiveVoiceConversation(greets, resume, onEvent)
    }

    override suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray?, text: String?): Boolean {
        val current = api() ?: throw LifeError.NotPaired
        return current.sendLiveVoiceInput(conversation, n, pcm = pcm, text = text)
    }

    override suspend fun sendScreen(conversation: String, screen: AskedFrom): LiveVoiceScreenResult =
        api()?.sendLiveVoiceScreen(conversation, screen) ?: LiveVoiceScreenResult.Failed

    override suspend fun endConversation(conversation: String, byDevice: Boolean) {
        api()?.endLiveVoice(conversation, byDevice)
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
    /** The one step that settles what `notice` says, when it is known. */
    val step: LiveVoiceStep? = null,
    /** Typed words never sent, or never answered over a lost connection, restored to the field once. */
    val returnedDraft: String? = null,
) {
    enum class Phase {
        Idle,
        Connecting,
        Active,

        /** The connection was lost: the microphone stays open and the conversation is asked for again. */
        Reconnecting,
    }

    enum class Speaker { None, Owner, Life }

    val isAvailable: Boolean get() = info != null
    val isLive: Boolean get() = phase != Phase.Idle
}

/**
 * Plain Kotlin state machine for a live voice conversation.
 * - Opens the microphone at tap and keeps the newest 4 s of 16 kHz PCM not sent yet.
 * - Takes a lost connection up again by itself with the microphone still open, five minutes at most.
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
    private val reconnectSleepMs: suspend (Long) -> Unit = { delay(it) },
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
    private class Post(val n: Int, val pcm: ByteArray?, val text: String?)
    /** The post on its way: sent again with its own number if the same conversation comes back. */
    private var unanswered: Post? = null
    /** Since when no post was answered over a lost connection, and how often it was asked for again. */
    private var lostAtMs: Long? = null
    private var reconnects = 0
    /** Which stream is the newest: a late event or end of an older one changes nothing. */
    private var streamAttempt = 0
    private var streamJob: Job? = null
    private var senderJob: Job? = null
    private var screenJob: Job? = null
    private var drainJob: Job? = null
    private var startJob: Job? = null

    /** Checks `GET /live-voice` alongside thread refreshes; errors change nothing. */
    suspend fun refreshAvailability() {
        val seen = _state.value
        val loaded = try {
            withContext(ioDispatcher) { transport.checkAvailable() }
        } catch (_: CancellationException) {
            throw CancellationException()
        } catch (_: Throwable) {
            return
        }
        onPresenceChanged(loaded)
        _state.update {
            val isSettled = loaded != null && it.step == seen.step && it.step.isSettledBy(loaded)
            if (isSettled) it.copy(info = loaded, notice = null, step = null) else it.copy(info = loaded)
        }
    }

    /** A voice is ready on his computer: what it lacked is there. A refused key still counts as one, so only another
     * company's voice settles that. */
    private fun LiveVoiceStep?.isSettledBy(info: LiveVoiceInfo): Boolean {
        val setup = (this as? LiveVoiceStep.Setup)?.setup ?: return false
        return setup.need != LiveVoiceSetup.Need.RefusedKey || (setup.provider != null && setup.provider != info.id)
    }

    /** `provider` took a new key. */
    fun keyTaken(provider: String) {
        _state.update {
            val setup = (it.step as? LiveVoiceStep.Setup)?.setup
            val isSettled = setup != null && setup.need != LiveVoiceSetup.Need.Off && (setup.provider == null || setup.provider == provider)
            if (isSettled) it.copy(notice = null, step = null) else it
        }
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
            unanswered = null
            lostAtMs = null
            reconnects = 0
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
                step = null,
            )
        }
        startJob = scope.launch {
            val audioResult = withContext(ioDispatcher) {
                opening.withLock {
                    if (isStale(gen)) return@withLock AudioStartResult.Failed
                    audio.start(
                        onPcm = { chunk, rms -> onMicChunk(gen, chunk, rms) },
                        onSystemEnd = { finish(gen, notice = null, notifyServer = true, byDevice = true) },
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
            openStream(gen, greets, afterMs = 0)
        }
    }

    private fun openStream(gen: Long, greets: Boolean, afterMs: Long) {
        val attempt: Int
        val resume: String?
        synchronized(lock) {
            if (generation != gen) return
            attempt = ++streamAttempt
            resume = conversationId
        }
        val isNewest = { synchronized(lock) { generation == gen && streamAttempt == attempt } }
        val next = scope.launch {
            val failure = try {
                if (afterMs > 0) reconnectSleepMs(afterMs)
                withContext(ioDispatcher) {
                    transport.openConversation(greets, resume) { event -> if (isNewest()) handleEvent(gen, event) }
                }
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                e
            }
            connectionLost(gen, attempt, failure)
        }
        synchronized(lock) { if (isNewest()) streamJob = next else next.cancel() }
    }

    /** Takes the conversation up again by itself, unless it never began, this phone was signed out, or the limit passed. */
    private fun connectionLost(gen: Long, attempt: Int, error: Throwable?) {
        val isSignOut = error.isSignOut
        val afterMs: Long
        val lost: List<Job?>
        synchronized(lock) {
            if (generation != gen || streamAttempt != attempt || isDrainingGoodbye) return
            val now = nowMs()
            val since = lostAtMs ?: now
            if (conversationId == null || isSignOut || now - since >= RECONNECT_LIMIT_MS) {
                afterMs = -1
                lost = emptyList()
            } else {
                // The stream and a post can fail at once: the first to come here takes it up.
                streamAttempt++
                lostAtMs = since
                afterMs = RECONNECT_DELAYS_MS[reconnects.coerceAtMost(RECONNECT_DELAYS_MS.lastIndex)]
                reconnects++
                lost = listOf(senderJob, screenJob, streamJob)
                senderJob = null
                screenJob = null
                streamJob = null
            }
        }
        if (afterMs < 0) {
            finishLost(gen, error)
            return
        }
        lost.forEach { it?.cancel() }
        audio.flushPlayback()
        _state.update {
            if (!it.isLive) it
            else it.copy(phase = LiveVoiceState.Phase.Reconnecting, speaking = LiveVoiceState.Speaker.None, level = 0f)
        }
        openStream(gen, greets = false, afterMs = afterMs)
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
        _state.update { it.copy(notice = null, isPermissionRefused = false, step = null) }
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
                // Keep the newest 4 s while it can't be sent.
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
                var returned: String? = null
                synchronized(lock) {
                    if (generation != gen) return
                    if (conversationId != event.conversation) {
                        // A new conversation counts from 1. Words the last one may have had go back to the field, never sent twice.
                        nextSeq = 1
                        returned = unanswered?.text
                        unanswered = null
                    }
                    conversationId = event.conversation
                    lastSentAtMs = nowMs()
                }
                audio.setSpeed(event.speed)
                _state.update {
                    it.copy(phase = LiveVoiceState.Phase.Active, returnedDraft = returned ?: it.returnedDraft)
                }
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
                        if (st.phase != LiveVoiceState.Phase.Active) st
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
                } else if (event.setup?.need == LiveVoiceSetup.Need.Unpaired && !event.message.isNullOrBlank()) {
                    finishLost(gen, LifeError.UnknownPhone)
                } else {
                    finish(gen, notice = event.message, notifyServer = false, step = event.setup?.let(LiveVoiceStep::Setup))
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
        val attempt = synchronized(lock) { streamAttempt }
        val next = scope.launch {
            while (isActive) {
                if (synchronized(lock) { generation != gen || streamAttempt != attempt }) return@launch
                val again = synchronized(lock) { unanswered }
                if (again != null) {
                    if (!postWithOneRetry(gen, attempt, conversation, again)) return@launch
                    continue
                }
                val text = synchronized(lock) { pendingTexts.removeFirstOrNull() }
                if (text != null) {
                    if (!postWithOneRetry(gen, attempt, conversation, numbered(text = text))) return@launch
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
                    if (!postWithOneRetry(gen, attempt, conversation, numbered(pcm = pcmChunk))) return@launch
                    continue
                }
                val isMuted = _state.value.isMuted
                if (isMuted && nowMs() - lastSentAtMs >= MUTE_HEARTBEAT_MS) {
                    if (!postWithOneRetry(gen, attempt, conversation, numbered())) return@launch
                    continue
                }
                sleepMs(SENDER_POLL_MS)
            }
        }
        synchronized(lock) {
            if (generation != gen || isDrainingGoodbye || streamAttempt != attempt) {
                next.cancel()
            } else {
                senderJob?.cancel()
                senderJob = next
            }
        }
    }

    private fun numbered(pcm: ByteArray? = null, text: String? = null): Post =
        synchronized(lock) { Post(nextSeq++, pcm, text).also { unanswered = it } }

    private suspend fun postWithOneRetry(gen: Long, attempt: Int, conversation: String, post: Post): Boolean {
        var tries = 0
        while (tries < 2) {
            tries++
            try {
                val accepted = withContext(ioDispatcher) {
                    transport.sendInput(conversation, post.n, pcm = post.pcm, text = post.text)
                }
                synchronized(lock) {
                    if (generation != gen || streamAttempt != attempt) return false
                    unanswered = null
                    if (accepted) {
                        lostAtMs = null
                        reconnects = 0
                        lastSentAtMs = nowMs()
                    } else if (post.text != null) {
                        pendingTexts.addFirst(post.text)
                    }
                }
                if (!accepted) {
                    // 409: this conversation is over and took none of it. The computer knows whether he ended it or its voice
                    // was lost: asked to take it up again, it says so or starts another.
                    connectionLost(gen, attempt, null)
                    return false
                }
                return true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                val retryable = e is IOException || e is LifeError.Unreachable || e is LifeError.StreamDropped || e is LifeError.TimedOut ||
                    e is LifeError.Failed && e.isGateways
                if (retryable && tries < 2) continue
                if (retryable) {
                    connectionLost(gen, attempt, e)
                } else {
                    finishLost(gen, e)
                }
                return false
            }
        }
        return false
    }

    private fun isStale(gen: Long) = synchronized(lock) { generation != gen }

    private val Throwable?.isSignOut get() = this is LifeError.NotPaired || this is LifeError.UnknownPhone

    /** Only a pairing proven gone offers to pair again. */
    private fun finishLost(gen: Long, error: Throwable?) {
        if (error is LifeError && error.isSignOut) finish(gen, notice = error.reason, notifyServer = false, step = LiveVoiceStep.Pair)
        else finish(gen, notice = CONNECTION_LOST_NOTICE, notifyServer = false)
    }

    private fun finish(
        gen: Long,
        notice: String?,
        notifyServer: Boolean,
        byDevice: Boolean = false,
        step: LiveVoiceStep? = null,
    ) {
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
            // Lost on the way and never answered: his again, rather than gone.
            val lost = unanswered?.text.takeIf { _state.value.phase == LiveVoiceState.Phase.Reconnecting }
            unsent = listOfNotNull(lost) + pendingTexts
            unanswered = null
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
                step = step.takeIf { _ -> !notice.isNullOrBlank() },
                returnedDraft = returned ?: it.returnedDraft,
            )
        }
        if (notifyServer && activeConversation != null) {
            scope.launch(ioDispatcher + NonCancellable) {
                runCatching { transport.endConversation(activeConversation, byDevice) }
            }
        }
    }

    companion object {
        /** 160 ms of 16 kHz mono signed 16-bit PCM = 5,120 bytes. */
        const val MIN_PCM_POST_BYTES = 5_120
        /** 4 seconds of sound not sent yet at 16 kHz mono PCM16. */
        const val MAX_BUFFERED_PCM_BYTES = 16_000 * 2 * 4
        const val MUTE_HEARTBEAT_MS = 3_000L
        const val SCREEN_POLL_MS = 1_000L
        /** Maximum time to let queued playback finish after `ended` with reason `goodbye`. */
        const val GOODBYE_DRAIN_MAX_MS = 10_000L
        /** Microphone RMS floor above which the owner counts as speaking for the level bars. */
        const val MIC_NOISE_FLOOR = 0.06f
        private const val SENDER_POLL_MS = 40L
        private val RECONNECT_DELAYS_MS = listOf(1_000L, 2_000L, 4_000L)
        const val RECONNECT_LIMIT_MS = 5 * 60_000L
        const val PERMISSION_NOTICE = "Allow microphone access in Settings to talk with Life."
        const val MIC_BUSY_NOTICE = "The microphone is busy. Try again in a moment."
        const val CONNECTION_LOST_NOTICE = "The connection to your computer was lost."
    }
}
