package com.ericedouard.life.voice

import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Persists the owner's remembered playback speed (`playback.clipSpeed`). */
interface SpeedPreference {
    var speed: Float
}

/** Platform audio playback backend swapped out in JVM tests. */
interface AudioBackend {
    val positionSeconds: Double
    val durationSeconds: Double?
    val isPlaying: Boolean
    val outputLatencySeconds: Double

    fun loadBytes(bytes: ByteArray, rate: Float, onCompleted: () -> Unit): Boolean
    fun loadFile(file: File, startSeconds: Double, lengthSeconds: Double?, rate: Float, onCompleted: () -> Unit): Boolean
    fun start(): Boolean
    fun pause()
    fun seekTo(seconds: Double)
    fun setRate(rate: Float)
    fun setFocusLost(onLost: () -> Unit) {}
    fun release()
}

/** Watches audio output routes (speaker, wired headphones, Bluetooth class). */
interface AudioRouteMonitor {
    fun outputs(): List<OutputPort>
    fun watch(onChanged: () -> Unit): () -> Unit
}

/**
 * The app's one shared audio player (ported from `PlaybackStore.swift`): replaces `ClipPlayer` and will be reused by
 * cited recordings (T6b), voices to name (T6c), owner voice confirmation (T6d), and chat voice notes (M2).
 *
 * Guarantees:
 * - One sound at a time app-wide (transient audio focus).
 * - Out-loud playback writes its padded quiet range **before** audio starts (aborts on save failure or pairing change).
 * - Renews quiet reservations every 15 s (30 s window) and stops if the reservation expires.
 * - Closes and sends padded spans in <= 10-minute pieces with deterministic idempotent UUIDs.
 * - Pairing change stops playback immediately and clears quiet state.
 */
class PlaybackStore(
    private val backend: AudioBackend,
    private val routes: AudioRouteMonitor,
    private val quietWriter: QuietRangeWriter,
    private val pairingId: () -> String?,
    private val scope: CoroutineScope,
    private val speeds: SpeedPreference = MemorySpeedPreference(),
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleepMs: suspend (Long) -> Unit = { delay(it) },
) {
    /** Whether audio is actively playing right now. */
    var isPlaying by mutableStateOf(false)
        private set

    /** The caller's id for the active sound; null once stopped. */
    var playingID by mutableStateOf<String?>(null)
        private set

    /** Active item length in seconds when known. */
    var duration by mutableStateOf<Double?>(null)
        private set

    /** Player clock in seconds; keeps its split when paused. */
    var position by mutableDoubleStateOf(0.0)
        private set

    /** Player position minus output latency, clamped to `seekStart`, so highlighted words match what is heard. */
    val heardPosition: Double get() = maxOf(position - backend.outputLatencySeconds, seekStart)

    /** Active item's rate (reset to 1× on stop or switching recording). */
    var rate by mutableFloatStateOf(1f)
        private set

    /** Remembered speed preference across clips (`playback.clipSpeed`). */
    val preferredSpeed: Float get() = speeds.speed

    /** Whether the Pendant currently hears this phone's playback. */
    val isHeardByPendant: Boolean get() = quiet.openedAt != null

    private var seekStart = 0.0
    private var onEnded: (() -> Unit)? = null
    private var quiet = PlaybackQuiet()
    private var quietScopeId = ""
    private var quietPairing: String? = null
    private var refreshJob: Job? = null
    private var positionJob: Job? = null
    private var quietJob: Job? = null
    private var generation = 0L
    private val deadline = SpeechDeadline(scope, nowMs, sleepMs)
    private val stopWatchingRoutes: () -> Unit = routes.watch(::onRouteChanged)

    init {
        backend.setFocusLost(::stop)
    }

    /** Plays in-memory audio bytes (e.g. an owner-voice WAV clip or chat voice note); nothing is written to disk. */
    suspend fun playBytes(
        id: String,
        bytes: ByteArray,
        applyPreferredSpeed: Boolean = false,
        onEnd: (() -> Unit)? = null,
    ): Boolean = begin(id, applyPreferredSpeed, onEnd) { activeRate, done ->
        backend.loadBytes(bytes, activeRate, done)
    }

    /** Plays a file span from `startSeconds` for `lengthSeconds` (optional). */
    suspend fun playFile(
        id: String,
        file: File,
        startSeconds: Double = 0.0,
        lengthSeconds: Double? = null,
        applyPreferredSpeed: Boolean = false,
        onEnd: (() -> Unit)? = null,
    ): Boolean = begin(id, applyPreferredSpeed, onEnd) { activeRate, done ->
        backend.loadFile(file, startSeconds, lengthSeconds, activeRate, done).also {
            if (it) {
                position = startSeconds
                seekStart = startSeconds
            }
        }
    }

    private suspend fun begin(
        id: String,
        applyPreferredSpeed: Boolean,
        onEnd: (() -> Unit)?,
        load: (Float, () -> Unit) -> Boolean,
    ): Boolean {
        val currentPairing = pairingId()
        val isSame = playingID == id
        val previousRate = rate
        stop()
        val mine = ++generation
        val targetRate = if (isSame) previousRate else if (applyPreferredSpeed) SpeedPill.normalized(speeds.speed) else 1f
        val outLoud = PlaybackQuiet.isOutLoud(routes.outputs())
        // Quiet range MUST be persisted before a single sample leaves the speaker.
        if (outLoud) {
            if (!openQuietBeforeStart(mine, currentPairing)) return false
        }
        val loaded = load(targetRate) { completeNaturally(mine) }
        if (!loaded || mine != generation || (currentPairing != null && pairingId() != currentPairing)) {
            if (loaded) backend.release()
            closeQuietIfOpen()
            return false
        }
        rate = targetRate
        playingID = id
        duration = backend.durationSeconds
        onEnded = onEnd
        if (!backend.start()) {
            stop()
            return false
        }
        isPlaying = true
        if (outLoud && quiet.openedAt != null) startQuietRefresh(mine)
        startPositionWatch(mine)
        return true
    }

    /** Holds playback where it is: `playingID`, `position`, and `rate` stay. Closes any open quiet span. */
    fun pause() {
        if (!isPlaying) return
        backend.pause()
        isPlaying = false
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        closeQuietIfOpen()
    }

    /** Resumes from where `pause()` held it; if out loud, writes the quiet range before audio resumes. */
    suspend fun resume(): Boolean {
        val id = playingID ?: return false
        if (isPlaying) return true
        val mine = generation
        val currentPairing = pairingId()
        val outLoud = PlaybackQuiet.isOutLoud(routes.outputs())
        if (outLoud && !openQuietBeforeStart(mine, currentPairing)) return false
        if (mine != generation || playingID != id) {
            closeQuietIfOpen()
            return false
        }
        if (!backend.start()) {
            closeQuietIfOpen()
            return false
        }
        isPlaying = true
        if (outLoud && quiet.openedAt != null) startQuietRefresh(mine)
        startPositionWatch(mine)
        return true
    }

    /** Exact seek: updates `position` and `seekStart` before the player lands so highlighted words never jump back. */
    fun seek(toSeconds: Double) {
        val clamped = maxOf(0.0, toSeconds)
        position = clamped
        seekStart = clamped
        backend.seekTo(clamped)
    }

    /** Sets playback speed for the active recording and saves it as the preferred speed (`playback.clipSpeed`). */
    fun setRate(newRate: Float) {
        val normalized = SpeedPill.normalized(newRate)
        speeds.speed = normalized
        rate = normalized
        if (playingID != null) backend.setRate(normalized)
    }

    /** Stops playback immediately, resets state and rate, releases audio focus, and closes any open quiet span. */
    fun stop() {
        generation++
        onEnded = null
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        backend.release()
        isPlaying = false
        playingID = null
        duration = null
        position = 0.0
        seekStart = 0.0
        rate = 1f
        closeQuietIfOpen()
    }

    /** Called on pairing change or unpair: stops audio and drops quiet state without sending to the new pairing. */
    fun forget() {
        generation++
        onEnded = null
        positionJob?.cancel()
        positionJob = null
        refreshJob?.cancel()
        refreshJob = null
        deadline.cancel()
        quietJob?.cancel()
        quietJob = null
        backend.release()
        isPlaying = false
        playingID = null
        duration = null
        position = 0.0
        seekStart = 0.0
        rate = 1f
        quiet.reset()
        quietPairing = null
        quietScopeId = ""
    }

    /** Call when the route monitor is no longer needed (tests / teardown). */
    fun close() {
        stop()
        stopWatchingRoutes()
    }

    /** Responds immediately to route changes mid-playback (speaker <-> headphones). */
    fun onRouteChanged() {
        if (!isPlaying) return
        val outLoud = PlaybackQuiet.isOutLoud(routes.outputs())
        if (outLoud && quiet.openedAt == null) {
            val mine = generation
            val currentPairing = pairingId()
            // Pause briefly until the new out-loud quiet span is confirmed on disk/server.
            backend.pause()
            scope.launch {
                val ok = openQuietBeforeStart(mine, currentPairing)
                if (mine != generation || !isPlaying) return@launch
                if (!PlaybackQuiet.isOutLoud(routes.outputs())) {
                    closeQuietIfOpen()
                    if (!backend.start()) stop()
                    return@launch
                }
                if (ok && backend.start()) {
                    if (quiet.openedAt != null) startQuietRefresh(mine)
                } else {
                    stop()
                }
            }
        } else if (!outLoud && quiet.openedAt != null) {
            refreshJob?.cancel()
            refreshJob = null
            deadline.cancel()
            closeQuietIfOpen()
        }
    }

    private fun completeNaturally(mine: Long) {
        if (mine != generation) return
        val done = onEnded
        stop()
        done?.invoke()
    }

    private suspend fun openQuietBeforeStart(mine: Long, expectedPairing: String?): Boolean {
        if (expectedPairing == null) return true
        val now = nowMs()
        val update = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = now) ?: return true
        val scopeId = UUID.randomUUID().toString().lowercase()
        quietScopeId = scopeId
        quietPairing = expectedPairing
        val saved = writeQuietPieces(scopeId, update.span, expectedPairing)
        if (quietScopeId != scopeId) return false
        if (!saved || mine != generation || pairingId() != expectedPairing) {
            quiet.reset()
            quietPairing = null
            quietScopeId = ""
            return false
        }
        val stopAt = update.span.endMs - PlaybackQuiet.PADDING_MS
        deadline.saved(stopAt) { if (mine == generation) stop() }
        return true
    }

    private fun startQuietRefresh(mine: Long) {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            while (mine == generation && isPlaying && quiet.openedAt != null) {
                sleepMs(PlaybackQuiet.REFRESH_MS)
                if (mine != generation || !isPlaying || quiet.openedAt == null) break
                val now = nowMs()
                val update = quiet.update(outLoud = true, isPlaying = true, isSpeaking = false, atMs = now) ?: continue
                val targetPairing = quietPairing ?: continue
                val saved = writeQuietPieces(quietScopeId, update.span, targetPairing)
                if (mine != generation || !isPlaying || quiet.openedAt == null) break
                if (saved && pairingId() == targetPairing) {
                    val stopAt = update.span.endMs - PlaybackQuiet.PADDING_MS
                    deadline.saved(stopAt) { if (mine == generation) stop() }
                }
            }
        }
    }

    private fun closeQuietIfOpen() {
        val update = quiet.update(outLoud = false, isPlaying = false, isSpeaking = false, atMs = nowMs()) ?: return
        val scopeId = quietScopeId
        val targetPairing = quietPairing
        quietScopeId = ""
        quietPairing = null
        if (targetPairing == null || scopeId.isEmpty()) return
        val previous = quietJob
        quietJob = scope.launch {
            previous?.join()
            if (pairingId() != targetPairing) return@launch
            writeQuietPieces(scopeId, update.span, targetPairing)
        }
    }

    private suspend fun writeQuietPieces(scopeId: String, span: QuietSpan, targetPairing: String): Boolean {
        for (piece in PlaybackQuiet.pieces(span)) {
            val id = PlaybackQuiet.pieceId(scopeId, piece)
            val ok = try {
                quietWriter.write(id, piece, targetPairing)
            } catch (_: LifeError) {
                false
            }
            if (!ok) return false
        }
        return true
    }

    private fun startPositionWatch(mine: Long) {
        positionJob?.cancel()
        positionJob = scope.launch {
            while (mine == generation && isPlaying) {
                position = maxOf(backend.positionSeconds, seekStart)
                if (duration == null) duration = backend.durationSeconds
                sleepMs(POSITION_POLL_MS)
            }
        }
    }

    companion object {
        private const val POSITION_POLL_MS = 33L
    }
}

private class MemorySpeedPreference : SpeedPreference {
    override var speed: Float = 1f
}

/** SharedPreferences-backed speed preference using the iPhone's `SpeedPill.key` (`playback.clipSpeed`). */
class PrefsSpeedPreference(private val prefs: SharedPreferences) : SpeedPreference {
    override var speed: Float
        get() = SpeedPill.normalized(prefs.getFloat(SpeedPill.KEY, 1f))
        set(value) { prefs.edit().putFloat(SpeedPill.KEY, SpeedPill.normalized(value)).apply() }
}

/** Android `MediaPlayer` backend with transient speech audio focus; plays bytes from memory without touching disk. */
class MediaPlayerBackend(context: Context) : AudioBackend {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { change -> if (change < 0) onFocusLost() }
        .build()
    private var player: MediaPlayer? = null
    private var pendingRate: Float = 1f
    private var onFocusLost: () -> Unit = {}

    override fun setFocusLost(onLost: () -> Unit) {
        onFocusLost = onLost
    }

    override val positionSeconds: Double get() = (player?.currentPosition ?: 0) / 1000.0
    override val durationSeconds: Double? get() = player?.duration?.takeIf { it > 0 }?.let { it / 1000.0 }
    override val isPlaying: Boolean get() = try { player?.isPlaying == true } catch (_: IllegalStateException) { false }
    override val outputLatencySeconds: Double get() = 0.0

    override fun loadBytes(bytes: ByteArray, rate: Float, onCompleted: () -> Unit): Boolean =
        prepare(rate, onCompleted) { it.setDataSource(ByteSource(bytes)) }

    override fun loadFile(file: File, startSeconds: Double, lengthSeconds: Double?, rate: Float, onCompleted: () -> Unit): Boolean {
        val ok = prepare(rate, onCompleted) { it.setDataSource(file.path) }
        if (ok && startSeconds > 0.0) seekTo(startSeconds)
        return ok
    }

    private fun prepare(rate: Float, onCompleted: () -> Unit, source: (MediaPlayer) -> Unit): Boolean {
        release()
        if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        val mp = MediaPlayer()
        player = mp
        pendingRate = rate
        return try {
            mp.setAudioAttributes(attributes)
            source(mp)
            mp.setOnCompletionListener { onCompleted() }
            // Errors release without invoking `onCompleted` (natural completion only).
            mp.setOnErrorListener { _, _, _ -> onFocusLost(); true }
            mp.prepare()
            true
        } catch (_: Exception) {
            release()
            false
        }
    }

    override fun start(): Boolean = try {
        val mp = player ?: return false
        mp.start()
        if (pendingRate != 1f) applyRate(mp, pendingRate)
        true
    } catch (_: IllegalStateException) {
        false
    }

    override fun pause() {
        try { player?.takeIf { it.isPlaying }?.pause() } catch (_: IllegalStateException) {}
    }

    override fun seekTo(seconds: Double) {
        try { player?.seekTo((seconds * 1000.0).toInt().coerceAtLeast(0)) } catch (_: IllegalStateException) {}
    }

    override fun setRate(rate: Float) {
        pendingRate = rate
        player?.takeIf { it.isPlaying }?.let { applyRate(it, rate) }
    }

    private fun applyRate(mp: MediaPlayer, rate: Float) {
        try {
            mp.playbackParams = mp.playbackParams.setSpeed(rate)
        } catch (_: Exception) {
        }
    }

    override fun release() {
        player?.release()
        player = null
        audio.abandonAudioFocusRequest(focus)
    }

    private class ByteSource(private val bytes: ByteArray) : MediaDataSource() {
        override fun getSize() = bytes.size.toLong()
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= bytes.size) return -1
            val length = minOf(size, bytes.size - position.toInt())
            bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + length)
            return length
        }
        override fun close() {}
    }
}

/** Reads Android output routes and Bluetooth device class without adding any manifest permission (unknown -> out loud). */
class AndroidAudioRouteMonitor(private val context: Context) : AudioRouteMonitor {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val bluetooth = context.getSystemService(BluetoothManager::class.java)

    override fun outputs(): List<OutputPort> = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { info ->
        val kind = when (info.type) {
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BLE_SPEAKER -> OutputPort.Kind.SPEAKER
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> OutputPort.Kind.EARPIECE
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> OutputPort.Kind.HEADPHONES
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> OutputPort.Kind.HEADSET
            AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_HDMI_EARC -> OutputPort.Kind.HDMI
            AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL -> OutputPort.Kind.LINE_OUT
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> OutputPort.Kind.BLUETOOTH_A2DP
            AudioDeviceInfo.TYPE_BLE_BROADCAST -> OutputPort.Kind.BLUETOOTH_LE
            else -> OutputPort.Kind.OTHER
        }
        val btClass = if (kind == OutputPort.Kind.BLUETOOTH_A2DP) bluetoothClassOf(info.address) else null
        OutputPort(kind, bluetoothClass = btClass, name = info.productName?.toString().orEmpty())
    }

    override fun watch(onChanged: () -> Unit): () -> Unit {
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) = onChanged()
            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) = onChanged()
        }
        audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
        return { audio.unregisterAudioDeviceCallback(callback) }
    }

    private fun bluetoothClassOf(address: String?): Int? {
        if (address.isNullOrBlank()) return null
        return try {
            bluetooth?.adapter?.bondedDevices?.firstOrNull { it.address == address }?.bluetoothClass?.deviceClass
        } catch (_: SecurityException) {
            // Missing BLUETOOTH_CONNECT: treated as unknown -> out loud (never silently un-muted).
            null
        }
    }
}
