package com.ericedouard.life.voice

import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioRouting
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import java.io.File

/** SharedPreferences-backed speed preference using the iPhone's `SpeedPill.key` (`playback.clipSpeed`). */
class PrefsSpeedPreference(private val prefs: SharedPreferences) : SpeedPreference {
    override var speed: Float
        get() = SpeedPill.normalized(prefs.getFloat(SpeedPill.KEY, 1f))
        set(value) { prefs.edit().putFloat(SpeedPill.KEY, SpeedPill.normalized(value)).apply() }
}

private fun mediaSpeechAttributes(): AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

private fun outputPortOf(info: AudioDeviceInfo, bluetooth: BluetoothManager?): OutputPort {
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
    val btClass = if (kind == OutputPort.Kind.BLUETOOTH_A2DP) bluetoothClassOf(bluetooth, info.address) else null
    return OutputPort(kind, bluetoothClass = btClass, name = info.productName?.toString().orEmpty())
}

private fun bluetoothClassOf(bluetooth: BluetoothManager?, address: String?): Int? {
    if (address.isNullOrBlank()) return null
    return try {
        bluetooth?.adapter?.bondedDevices?.firstOrNull { it.address == address }?.bluetoothClass?.deviceClass
    } catch (_: SecurityException) {
        // Missing BLUETOOTH_CONNECT: treated as unknown -> out loud (never silently un-muted).
        null
    }
}

/** Android `MediaPlayer` backend with transient speech audio focus, exact seek, timestamp latency, and routing updates. */
class MediaPlayerBackend(context: Context) : AudioBackend {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val bluetooth = context.getSystemService(BluetoothManager::class.java)
    private val attributes = mediaSpeechAttributes()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { change -> if (change < 0) onFocusLost() }
        .build()
    private val routingListener = AudioRouting.OnRoutingChangedListener { onRouteChanged() }
    private var player: MediaPlayer? = null
    private var pendingRate: Float = 1f
    private var onFocusLost: () -> Unit = {}
    private var onSeekComplete: (Double) -> Unit = {}
    private var onRouteChanged: () -> Unit = {}

    override fun setFocusLost(onLost: () -> Unit) {
        onFocusLost = onLost
    }

    override fun setSeekComplete(onLanded: (Double) -> Unit) {
        onSeekComplete = onLanded
    }

    override fun setRouteChanged(onChanged: () -> Unit) {
        onRouteChanged = onChanged
    }

    override fun activeOutputs(): List<OutputPort>? =
        player?.routedDevice?.let { listOf(outputPortOf(it, bluetooth)) }

    override val positionSeconds: Double get() = (player?.currentPosition ?: 0) / 1000.0
    override val durationSeconds: Double? get() = player?.duration?.takeIf { it > 0 }?.let { it / 1000.0 }
    override val isPlaying: Boolean get() = try { player?.isPlaying == true } catch (_: IllegalStateException) { false }
    override val outputLatencySeconds: Double
        get() {
            val mp = player ?: return 0.0
            val measured = try {
                val ts = mp.timestamp
                if (ts != null && ts.anchorSystemNanoTime > 0L) {
                    val ageSeconds = (System.nanoTime() - ts.anchorSystemNanoTime) / 1_000_000_000.0
                    val estimatedMedia = (ts.anchorMediaTimeUs / 1_000_000.0) + ageSeconds * ts.mediaClockRate
                    (positionSeconds - estimatedMedia).coerceIn(0.0, 2.0)
                } else 0.0
            } catch (_: IllegalStateException) {
                0.0
            }
            val halSeconds = halOutputBufferSeconds(
                framesPerBuffer = audio.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull(),
                sampleRate = audio.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull(),
            )
            val outputs = activeOutputs()?.takeIf { it.isNotEmpty() }
                ?: audio.getAudioDevicesForAttributes(attributes).map { outputPortOf(it, bluetooth) }
            return estimateOutputLatencySeconds(measured, outputs, halSeconds)
        }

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
            mp.setOnSeekCompleteListener { onSeekComplete(it.currentPosition / 1000.0) }
            // Errors release without invoking `onCompleted` (natural completion only).
            mp.setOnErrorListener { _, _, _ -> onFocusLost(); true }
            mp.prepare()
            mp.addOnRoutingChangedListener(routingListener, Handler(Looper.getMainLooper()))
            true
        } catch (_: Exception) {
            release()
            false
        }
    }

    override fun start(): Boolean = try {
        val mp = player ?: return false
        mp.start()
        // Always apply pendingRate (including 1×) so selecting 1× while paused never resumes at 2×.
        applyRate(mp, pendingRate)
        true
    } catch (_: IllegalStateException) {
        false
    }

    override fun pause() {
        try { player?.takeIf { it.isPlaying }?.pause() } catch (_: IllegalStateException) {}
    }

    override fun seekTo(seconds: Double) {
        try {
            player?.seekTo((seconds * 1000.0).toLong().coerceAtLeast(0L), MediaPlayer.SEEK_CLOSEST)
        } catch (_: IllegalStateException) {
        }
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
        player?.let { mp ->
            try { mp.removeOnRoutingChangedListener(routingListener) } catch (_: IllegalStateException) {}
            mp.release()
        }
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

/** Native HAL output buffer duration from `AudioManager.getProperty` (zero when unavailable). */
internal fun halOutputBufferSeconds(framesPerBuffer: Int?, sampleRate: Int?): Double {
    if (framesPerBuffer == null || sampleRate == null || framesPerBuffer <= 0 || sampleRate <= 0) return 0.0
    return (framesPerBuffer.toDouble() / sampleRate.toDouble()).coerceIn(0.0, 0.5)
}

/**
 * Combines `MediaPlayer`'s timestamp estimate with the HAL output buffer and an honest platform route floor for
 * wireless outputs (`MediaPlayer.timestamp` derives from `getCurrentPosition()` and Android exposes no public
 * non-reflection A2DP sink latency getter for `MediaPlayer`).
 */
internal fun estimateOutputLatencySeconds(
    measuredSeconds: Double,
    outputs: List<OutputPort>,
    halBufferSeconds: Double,
): Double {
    val routeFloor = when {
        outputs.any { it.kind == OutputPort.Kind.BLUETOOTH_A2DP } -> BLUETOOTH_A2DP_LATENCY_FLOOR_SECONDS
        outputs.any { it.kind == OutputPort.Kind.BLUETOOTH_LE } -> BLUETOOTH_LE_LATENCY_FLOOR_SECONDS
        else -> 0.0
    }
    return maxOf(measuredSeconds, halBufferSeconds, routeFloor).coerceIn(0.0, 2.0)
}

internal const val BLUETOOTH_A2DP_LATENCY_FLOOR_SECONDS = 0.200
internal const val BLUETOOTH_LE_LATENCY_FLOOR_SECONDS = 0.120

/**
 * Reads the **selected** media speech output route (API 33+ `getAudioDevicesForAttributes`) instead of all attached
 * outputs (`GET_DEVICES_OUTPUTS` always includes the built-in speaker even with headphones plugged in).
 */
class AndroidAudioRouteMonitor(private val context: Context) : AudioRouteMonitor {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val bluetooth = context.getSystemService(BluetoothManager::class.java)
    private val attributes = mediaSpeechAttributes()

    override fun outputs(): List<OutputPort> =
        audio.getAudioDevicesForAttributes(attributes).map { outputPortOf(it, bluetooth) }

    override fun watch(onChanged: () -> Unit): () -> Unit {
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) = onChanged()
            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) = onChanged()
        }
        audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
        return { audio.unregisterAudioDeviceCallback(callback) }
    }
}
