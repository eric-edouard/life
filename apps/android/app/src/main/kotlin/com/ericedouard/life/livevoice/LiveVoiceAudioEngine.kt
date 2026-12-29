package com.ericedouard.life.livevoice

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.PlaybackParams
import android.media.audiofx.AcousticEchoCanceler
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.OutputPort
import com.ericedouard.life.voice.PlaybackQuiet
import com.ericedouard.life.voice.QuietRangeEntry
import com.ericedouard.life.voice.QuietRangeOutbox
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.sqrt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Full-duplex audio engine for live voice:
 * - Captures 16 kHz mono Int16 PCM via `AudioRecord(VOICE_COMMUNICATION)` with system `AcousticEchoCanceler`.
 * - Plays 24 kHz mono Int16 PCM via `AudioTrack(USAGE_VOICE_COMMUNICATION)` with `PlaybackParams` speed at pitch 1.0.
 * - Routes communication audio to Bluetooth headsets when connected, and ends on phone call, focus loss, or unplugged headset.
 * - Reserves quiet ranges in [QuietRangeOutbox] so the pendant leaves live voice stretches out.
 */
class LiveVoiceAudioEngine(
    private val context: Context,
    private val scope: CoroutineScope,
    private val quietOutbox: QuietRangeOutbox,
    private val voicePairingId: () -> String?,
    private val sessionId: String = FileQuietRangeOutbox.PROCESS_SESSION_ID,
    private val nowMs: () -> Long = System::currentTimeMillis,
) : LiveVoiceAudio {
    private val running = AtomicBoolean(false)
    private val micRunning = AtomicBoolean(false)
    private val isWritingPlayback = AtomicBoolean(false)
    private val framesWrittenSinceFlush = AtomicLong(0L)
    private val playbackQueue = LinkedBlockingQueue<Pair<ByteArray, (Float) -> Unit>>()
    private val audioLock = Any()

    private var record: AudioRecord? = null
    private var echoCanceler: AcousticEchoCanceler? = null
    private var track: AudioTrack? = null
    private var readerThread: Thread? = null
    private var playerThread: Thread? = null
    private var focusRequest: AudioFocusRequest? = null
    private var noisyReceiver: BroadcastReceiver? = null
    private var deviceListener: AudioManager.OnCommunicationDeviceChangedListener? = null
    private var previousAudioMode: Int? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val playbackQuietLock = Any()
    private val playbackQuiet = PlaybackQuiet()
    private var quietRenewJob: Job? = null
    private var activeQuietId: String? = null
    private var activeQuietPairing: String? = null
    @Volatile private var playbackSpeed: Float = 1.0f

    @SuppressLint("MissingPermission")
    override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit): AudioStartResult {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return AudioStartResult.PermissionRefused
        }
        val audioManager = context.getSystemService(AudioManager::class.java) ?: return AudioStartResult.Failed
        val minRecordBuf = AudioRecord.getMinBufferSize(CAPTURE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val minTrackBuf = AudioTrack.getMinBufferSize(PLAYBACK_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minRecordBuf <= 0 || minTrackBuf <= 0) return AudioStartResult.Failed

        val rec = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                CAPTURE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minRecordBuf * 2, READ_BYTES * 4),
            )
        }.getOrNull() ?: return AudioStartResult.Failed
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { rec.release() }
            return AudioStartResult.Failed
        }

        val aec = if (AcousticEchoCanceler.isAvailable()) {
            runCatching { AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true } }.getOrNull()
        } else null

        val outTrack = runCatching {
            AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(PLAYBACK_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .build(),
                )
                .setBufferSizeInBytes(maxOf(minTrackBuf * 2, PLAYBACK_RATE * 2 / 4))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
        }.getOrNull()
        if (outTrack == null || outTrack.state != AudioTrack.STATE_INITIALIZED) {
            runCatching { aec?.release() }
            runCatching { rec.release() }
            runCatching { outTrack?.release() }
            return AudioStartResult.Failed
        }

        val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                    onSystemEnd()
                }
            }
            .build()

        if (audioManager.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            runCatching { aec?.release() }
            runCatching { rec.release() }
            runCatching { outTrack.release() }
            return AudioStartResult.Failed
        }

        previousAudioMode = audioManager.mode
        runCatching { audioManager.mode = AudioManager.MODE_IN_COMMUNICATION }
        val preferredDevice = audioManager.availableCommunicationDevices.firstOrNull(::isHeadsetDevice)
        var onHeadset = preferredDevice != null
        if (preferredDevice != null) {
            runCatching { audioManager.setCommunicationDevice(preferredDevice) }
        }

        val deviceChanged = AudioManager.OnCommunicationDeviceChangedListener { device ->
            if (!running.get()) return@OnCommunicationDeviceChangedListener
            val isNowHeadset = device != null && isHeadsetDevice(device)
            when (routeChangeAction(wasHeadset = onHeadset, isNowHeadset = isNowHeadset)) {
                RouteAction.FollowHeadset -> {
                    onHeadset = true
                    if (device != null) runCatching { audioManager.setCommunicationDevice(device) }
                }
                RouteAction.End -> {
                    onHeadset = false
                    onSystemEnd()
                }
                RouteAction.Keep -> Unit
            }
        }
        runCatching { audioManager.addOnCommunicationDeviceChangedListener(context.mainExecutor, deviceChanged) }

        val noisy = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && running.get()) {
                    onSystemEnd()
                }
            }
        }
        runCatching {
            ContextCompat.registerReceiver(
                context,
                noisy,
                IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
        }

        val wl = context.getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:live-voice")
        runCatching { wl?.acquire(MAX_SESSION_MS) }

        synchronized(audioLock) {
            record = rec
            echoCanceler = aec
            track = outTrack
            focusRequest = focus
            noisyReceiver = noisy
            deviceListener = deviceChanged
            wakeLock = wl
            playbackSpeed = 1.0f
            framesWrittenSinceFlush.set(0L)
            playbackQueue.clear()
        }

        running.set(true)
        micRunning.set(true)
        try {
            rec.startRecording()
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                stop()
                return AudioStartResult.Failed
            }
            outTrack.play()
        } catch (_: Throwable) {
            stop()
            return AudioStartResult.Failed
        }

        readerThread = Thread({
            val buf = ByteArray(READ_BYTES)
            while (running.get() && micRunning.get()) {
                val n = try {
                    rec.read(buf, 0, buf.size)
                } catch (_: IllegalStateException) {
                    break
                }
                if (n > 0) {
                    val copy = buf.copyOf(n)
                    onPcm(copy, rmsOf(copy, n))
                } else if (n < 0) {
                    break
                }
            }
        }, "life-live-voice-mic").apply { start() }

        playerThread = Thread({
            var lastLevelCallback: ((Float) -> Unit)? = null
            while (running.get()) {
                val item = try {
                    val polled = playbackQueue.poll(180L, java.util.concurrent.TimeUnit.MILLISECONDS)
                    if (polled == null) {
                        if (lastLevelCallback != null) {
                            lastLevelCallback?.invoke(0f)
                            lastLevelCallback = null
                            updatePlaybackQuiet(isPlaying = false)
                        }
                        continue
                    }
                    polled
                } catch (_: InterruptedException) {
                    break
                }
                if (!running.get()) break
                val (pcm, onLevel) = item
                lastLevelCallback = onLevel
                isWritingPlayback.set(true)
                updatePlaybackQuiet(isPlaying = true)
                try {
                    onLevel(rmsOf(pcm, pcm.size))
                    val currentTrack = synchronized(audioLock) { track } ?: break
                    val written = runCatching {
                        currentTrack.write(pcm, 0, pcm.size, AudioTrack.WRITE_BLOCKING)
                    }.getOrDefault(0)
                    if (written > 0) {
                        framesWrittenSinceFlush.addAndGet((written / BYTES_PER_FRAME).toLong())
                    }
                } finally {
                    isWritingPlayback.set(false)
                }
            }
        }, "life-live-voice-play").apply { start() }

        return AudioStartResult.Started
    }

    override fun setSpeed(speed: Double) {
        val clamped = speed.coerceIn(LIVE_VOICE_MIN_SPEED, LIVE_VOICE_MAX_SPEED).toFloat()
        playbackSpeed = clamped
        val currentTrack = synchronized(audioLock) { track } ?: return
        runCatching {
            val params = PlaybackParams().setSpeed(clamped).setPitch(1.0f)
            currentTrack.playbackParams = params
        }
    }

    override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) {
        if (!running.get() || pcm24k.isEmpty()) return
        playbackQueue.offer(pcm24k to onLevel)
    }

    override fun flushPlayback() {
        playbackQueue.clear()
        framesWrittenSinceFlush.set(0L)
        updatePlaybackQuiet(isPlaying = false)
        val currentTrack = synchronized(audioLock) { track } ?: return
        runCatching {
            currentTrack.pause()
            currentTrack.flush()
            if (running.get()) {
                currentTrack.play()
                val params = PlaybackParams().setSpeed(playbackSpeed).setPitch(1.0f)
                currentTrack.playbackParams = params
            }
        }
    }

    override fun stopMicrophone() {
        micRunning.set(false)
        val rec: AudioRecord?
        val aec: AcousticEchoCanceler?
        val rThread: Thread?
        synchronized(audioLock) {
            rec = record; record = null
            aec = echoCanceler; echoCanceler = null
            rThread = readerThread; readerThread = null
        }
        runCatching { rec?.stop() }
        runCatching { rThread?.join(500L) }
        runCatching { aec?.release() }
        runCatching { rec?.release() }
    }

    override suspend fun awaitPlaybackDrain(maxWaitMs: Long) {
        val deadline = SystemClock.elapsedRealtime() + maxWaitMs
        while (running.get() && SystemClock.elapsedRealtime() < deadline) {
            if (playbackQueue.isEmpty() && !isWritingPlayback.get()) {
                val currentTrack = synchronized(audioLock) { track }
                if (currentTrack == null) break
                val headFrames = runCatching { currentTrack.playbackHeadPosition.toUInt().toLong() }.getOrDefault(Long.MAX_VALUE)
                if (isPlaybackHeadDrained(headFrames, framesWrittenSinceFlush.get())) break
            }
            delay(50L)
        }
    }

    override fun stop() {
        val wasRunning = running.getAndSet(false)
        micRunning.set(false)
        playbackQueue.clear()
        val rec: AudioRecord?
        val aec: AcousticEchoCanceler?
        val outTrack: AudioTrack?
        val focus: AudioFocusRequest?
        val noisy: BroadcastReceiver?
        val listener: AudioManager.OnCommunicationDeviceChangedListener?
        val prevMode: Int?
        val wl: PowerManager.WakeLock?
        val rThread: Thread?
        val pThread: Thread?
        synchronized(audioLock) {
            rec = record; record = null
            aec = echoCanceler; echoCanceler = null
            outTrack = track; track = null
            focus = focusRequest; focusRequest = null
            noisy = noisyReceiver; noisyReceiver = null
            listener = deviceListener; deviceListener = null
            prevMode = previousAudioMode; previousAudioMode = null
            wl = wakeLock; wakeLock = null
            rThread = readerThread; readerThread = null
            pThread = playerThread; playerThread = null
        }

        if (wasRunning || rec != null || outTrack != null) {
            updatePlaybackQuiet(isPlaying = false)
        }

        runCatching { rec?.stop() }
        pThread?.interrupt()
        runCatching { rThread?.join(500L) }
        runCatching { pThread?.join(500L) }
        runCatching { aec?.release() }
        runCatching { rec?.release() }
        runCatching { outTrack?.pause(); outTrack?.flush(); outTrack?.stop(); outTrack?.release() }

        val audioManager = context.getSystemService(AudioManager::class.java)
        if (listener != null) runCatching { audioManager?.removeOnCommunicationDeviceChangedListener(listener) }
        if (noisy != null) runCatching { context.unregisterReceiver(noisy) }
        runCatching { audioManager?.clearCommunicationDevice() }
        if (prevMode != null) runCatching { audioManager?.mode = prevMode }
        if (focus != null) runCatching { audioManager?.abandonAudioFocusRequest(focus) }
        runCatching { if (wl?.isHeld == true) wl.release() }
    }

    /** Reserves playback quiet ranges (`SOURCE_PLAYBACK`) ONLY while Life's voice is actually playing out loud. */
    private fun updatePlaybackQuiet(isPlaying: Boolean) {
        val pairing = voicePairingId()
        val outLoud = isPlaying && isOutputOutLoud()
        val update: PlaybackQuiet.Update?
        val id: String?
        val targetPairing: String?
        synchronized(playbackQuietLock) {
            update = playbackQuiet.update(
                outLoud = outLoud,
                isPlaying = isPlaying,
                isSpeaking = false,
                atMs = nowMs(),
                tick = SystemClock.elapsedRealtime(),
            )
            when (update?.change) {
                PlaybackQuiet.Change.Opened -> {
                    activeQuietId = "live-voice-play-${UUID.randomUUID()}"
                    activeQuietPairing = pairing
                    id = activeQuietId
                    targetPairing = pairing
                }
                PlaybackQuiet.Change.Extended -> {
                    id = activeQuietId
                    targetPairing = activeQuietPairing
                }
                PlaybackQuiet.Change.Closed -> {
                    id = activeQuietId
                    targetPairing = activeQuietPairing
                    activeQuietId = null
                    activeQuietPairing = null
                }
                null -> {
                    id = null
                    targetPairing = null
                }
            }
        }
        if (update != null && id != null && targetPairing != null) {
            val finalized = update.change == PlaybackQuiet.Change.Closed
            val primary = update.spans.first()
            scope.launch(Dispatchers.IO) {
                runCatching {
                    quietOutbox.save(
                        QuietRangeEntry(id, targetPairing, primary.startMs, primary.endMs, finalized, sessionId, QuietRangeEntry.SOURCE_PLAYBACK),
                        update.spans.getOrNull(1),
                    )
                }
            }
            if (update.change == PlaybackQuiet.Change.Opened) {
                quietRenewJob?.cancel()
                quietRenewJob = scope.launch(Dispatchers.IO) {
                    while (running.get()) {
                        delay(PlaybackQuiet.REFRESH_MS)
                        if (!running.get()) break
                        val stillOpen = synchronized(playbackQuietLock) { playbackQuiet.openedAt != null }
                        if (!stillOpen) break
                        updatePlaybackQuiet(isPlaying = true)
                    }
                }
            } else if (finalized) {
                quietRenewJob?.cancel()
                quietRenewJob = null
            }
        }
    }

    private fun isOutputOutLoud(): Boolean {
        val audioManager = context.getSystemService(AudioManager::class.java) ?: return true
        val commDevice = audioManager.communicationDevice
        val ports = if (commDevice != null) {
            listOf(outputPortOf(commDevice))
        } else {
            audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map(::outputPortOf)
        }
        return if (ports.isEmpty()) true else PlaybackQuiet.isOutLoud(ports)
    }

    private fun outputPortOf(device: AudioDeviceInfo): OutputPort = when (device.type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE -> OutputPort(OutputPort.Kind.SPEAKER)
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> OutputPort(OutputPort.Kind.EARPIECE)
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> OutputPort(OutputPort.Kind.HEADPHONES)
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET ->
            OutputPort(OutputPort.Kind.HEADSET)
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> OutputPort(OutputPort.Kind.BLUETOOTH_A2DP)
        AudioDeviceInfo.TYPE_BLE_SPEAKER -> OutputPort(OutputPort.Kind.SPEAKER)
        AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_HDMI_EARC -> OutputPort(OutputPort.Kind.HDMI)
        AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL -> OutputPort(OutputPort.Kind.LINE_OUT)
        else -> OutputPort(OutputPort.Kind.OTHER)
    }

    companion object {
        const val CAPTURE_RATE = 16_000
        const val PLAYBACK_RATE = 24_000
        private const val BYTES_PER_FRAME = 2
        /** 40 ms of 16 kHz mono Int16 PCM = 1,280 bytes. */
        private const val READ_BYTES = 1_280
        private const val MAX_SESSION_MS = 60L * 60_000L

        internal enum class RouteAction { Keep, FollowHeadset, End }

        /** Putting on Bluetooth/wired headphones or switching headset profiles follows the new device; disconnecting a headset ends. */
        internal fun routeChangeAction(wasHeadset: Boolean, isNowHeadset: Boolean): RouteAction = when {
            isNowHeadset -> RouteAction.FollowHeadset
            wasHeadset -> RouteAction.End
            else -> RouteAction.Keep
        }

        private fun isHeadsetDevice(device: AudioDeviceInfo): Boolean = device.type in setOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_USB_HEADSET,
        )

        /** True once AudioTrack's `playbackHeadPosition` (unsigned 32-bit frame count) has played all frames written since the last flush. */
        internal fun isPlaybackHeadDrained(headFrames: Long, writtenFrames: Long): Boolean =
            writtenFrames <= 0L || headFrames >= writtenFrames

        internal fun rmsOf(pcm: ByteArray, length: Int): Float {
            val samples = length / 2
            if (samples <= 0) return 0f
            var sum = 0.0
            var i = 0
            while (i + 1 < length) {
                val sample = ((pcm[i + 1].toInt() shl 8) or (pcm[i].toInt() and 0xff)).toShort() / 32768.0
                sum += sample * sample
                i += 2
            }
            return (sqrt(sum / samples).toFloat() * 3.2f).coerceIn(0f, 1f)
        }
    }
}
