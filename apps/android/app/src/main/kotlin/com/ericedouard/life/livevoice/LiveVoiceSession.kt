package com.ericedouard.life.livevoice

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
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
import kotlinx.coroutines.withContext

/** Network contract for live voice, kept narrow so JVM unit tests run with a scripted transport. */
interface LiveVoiceTransport {
    suspend fun checkAvailable(): LiveVoiceInfo?
    suspend fun openConversation(greets: Boolean, onEvent: (LiveVoiceEvent) -> Unit)
    /** Returns true on 200, false on 409 (conversation over); throws on network or server errors. */
    suspend fun sendInput(conversation: String, n: Int, pcm: ByteArray? = null, text: String? = null): Boolean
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
    fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit)
    fun flushPlayback()
    fun stop()
}

data class LiveVoiceState(
    val info: LiveVoiceInfo? = null,
    val phase: Phase = Phase.Idle,
    val speaker: Speaker = Speaker.None,
    val words: String = "",
    val isMuted: Boolean = false,
    val level: Float = 0f,
    val notice: String? = null,
    val isPermissionRefused: Boolean = false,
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
    initialInfo: LiveVoiceInfo? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleepMs: suspend (Long) -> Unit = { delay(it) },
) {
    private val _state = MutableStateFlow(LiveVoiceState(info = initialInfo))
    val state: StateFlow<LiveVoiceState> = _state.asStateFlow()

    val isConversationActive: Boolean get() = _state.value.isLive

    private val lock = Any()
    private val pendingPcm = ByteArrayOutputStream()
    private val pendingTexts = ArrayDeque<String>()
    private var conversationId: String? = null
    private var nextSeq = 1
    private var generation = 0L
    private var lastSentAtMs = 0L
    private var streamJob: Job? = null
    private var senderJob: Job? = null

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
        val gen: Long
        synchronized(lock) {
            gen = ++generation
            pendingPcm.reset()
            pendingTexts.clear()
            conversationId = null
            nextSeq = 1
            lastSentAtMs = nowMs()
        }
        _state.update {
            it.copy(
                phase = LiveVoiceState.Phase.Connecting,
                speaker = LiveVoiceState.Speaker.None,
                words = "",
                isMuted = false,
                level = 0f,
                notice = null,
                isPermissionRefused = false,
            )
        }
        val audioResult = audio.start(
            onPcm = { chunk, rms -> onMicChunk(gen, chunk, rms) },
            onSystemEnd = { end(sendEnd = true) },
        )
        when (audioResult) {
            AudioStartResult.PermissionRefused -> {
                synchronized(lock) { generation++ }
                _state.update {
                    it.copy(
                        phase = LiveVoiceState.Phase.Idle,
                        notice = PERMISSION_NOTICE,
                        isPermissionRefused = true,
                    )
                }
                return
            }
            AudioStartResult.Failed -> {
                synchronized(lock) { generation++ }
                _state.update { it.copy(phase = LiveVoiceState.Phase.Idle) }
                return
            }
            AudioStartResult.Started -> Unit
        }
        onActiveChanged(true)
        streamJob = scope.launch {
            try {
                withContext(ioDispatcher) {
                    transport.openConversation(greets) { event -> handleEvent(gen, event) }
                }
                // Stream closed cleanly without an explicit ended event.
                finish(gen, notice = null, notifyServer = false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                finish(gen, notice = null, notifyServer = false)
            }
        }
    }

    /** Queues typed words to go into the open conversation via `POST /live-voice/input` as `text`. */
    fun sendText(raw: String): Boolean {
        val text = raw.trim()
        if (text.isEmpty() || !_state.value.isLive) return false
        synchronized(lock) { pendingTexts.addLast(text) }
        return true
    }

    /** Toggles microphone mute. When muted, mic audio is dropped and empty heartbeats keep the conversation alive. */
    fun toggleMute() {
        if (!_state.value.isLive) return
        _state.update { current ->
            val muted = !current.isMuted
            if (muted) synchronized(lock) { pendingPcm.reset() }
            current.copy(
                isMuted = muted,
                level = if (muted && current.speaker == LiveVoiceState.Speaker.Owner) 0f else current.level,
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
            if (generation != gen) return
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
        if (current.speaker == LiveVoiceState.Speaker.Owner) {
            _state.update { if (it.isLive && !it.isMuted && it.speaker == LiveVoiceState.Speaker.Owner) it.copy(level = rms.coerceIn(0f, 1f)) else it }
        }
    }

    private fun handleEvent(gen: Long, event: LiveVoiceEvent) {
        val active = synchronized(lock) { generation == gen }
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
            }
            LiveVoiceEvent.Alive -> Unit
            is LiveVoiceEvent.Heard -> {
                _state.update {
                    if (!it.isLive) it
                    else it.copy(
                        speaker = LiveVoiceState.Speaker.Owner,
                        words = event.text,
                        level = if (it.isMuted) 0f else maxOf(it.level, 0.35f),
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
                // Drop late sound if the conversation already ended.
                if (synchronized(lock) { generation != gen }) return
                audio.play(event.pcm) { rms ->
                    _state.update {
                        if (it.isLive && it.speaker == LiveVoiceState.Speaker.Life) it.copy(level = rms.coerceIn(0f, 1f))
                        else it
                    }
                }
                _state.update {
                    if (!it.isLive) it
                    else it.copy(speaker = LiveVoiceState.Speaker.Life, level = maxOf(it.level, 0.35f))
                }
            }
            LiveVoiceEvent.Interrupted -> {
                audio.flushPlayback()
                _state.update {
                    if (!it.isLive) it
                    else it.copy(level = if (it.speaker == LiveVoiceState.Speaker.Life) 0f else it.level)
                }
            }
            is LiveVoiceEvent.Asked -> onRefreshThread()
            is LiveVoiceEvent.Step -> Unit
            is LiveVoiceEvent.Answered -> onRefreshThread()
            is LiveVoiceEvent.Ended -> {
                finish(gen, notice = event.message, notifyServer = false)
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
                    finish(gen, notice = null, notifyServer = false)
                    return false
                }
                return true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                val retryable = e is IOException || e is LifeError.Unreachable || e is LifeError.StreamDropped || e is LifeError.TimedOut
                if (!retryable || attempt >= 2) {
                    finish(gen, notice = null, notifyServer = false)
                    return false
                }
            }
        }
        return false
    }

    private fun finish(gen: Long, notice: String?, notifyServer: Boolean) {
        val activeConversation: String?
        val sJob: Job?
        val pJob: Job?
        synchronized(lock) {
            if (generation != gen) return
            generation++
            activeConversation = conversationId
            conversationId = null
            pendingPcm.reset()
            pendingTexts.clear()
            sJob = streamJob
            streamJob = null
            pJob = senderJob
            senderJob = null
        }
        audio.flushPlayback()
        audio.stop()
        pJob?.cancel()
        sJob?.cancel()
        onActiveChanged(false)
        _state.update {
            it.copy(
                phase = LiveVoiceState.Phase.Idle,
                speaker = LiveVoiceState.Speaker.None,
                words = "",
                isMuted = false,
                level = 0f,
                notice = notice?.takeIf { msg -> msg.isNotBlank() },
                isPermissionRefused = false,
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
        private const val SENDER_POLL_MS = 40L
        const val PERMISSION_NOTICE = "Allow microphone access in Settings to talk with Life."
    }
}
