package com.ericedouard.life.dictation

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * The phone's microphone for one dictation, 16 kHz mono 16-bit PCM written to `sound` as it comes: what he said is on disk
 * before anything else is done with it. It closes on its own after `LONGEST`, as a call or another app takes it, or as a write
 * fails; `ended` then hears of it once, on the main thread.
 */
class PhoneMicrophone private constructor(private val audio: AudioManager, private val record: AudioRecord, private val ended: () -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val isStopping = AtomicBoolean()
    private val isTold = AtomicBoolean()
    @Volatile private var failure: IOException? = null
    private lateinit var reading: Thread

    private val lock = Any()
    private var squares = 0.0
    private var heard = 0
    private var last = 0f

    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener({ if (it < 0) stopOnItsOwn() }, main).build()

    /** Android gives silence, not an error, to a microphone it took away. */
    private val silenced = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
            if (configs.any { it.clientAudioSessionId == record.audioSessionId && it.isClientSilenced }) stopOnItsOwn()
        }
    }

    /** The loudness since last asked, 0 to 1 (root mean square); the last one when nothing came since. */
    fun level(): Float = synchronized(lock) {
        if (heard > 0) last = sqrt(squares / heard).toFloat()
        squares = 0.0
        heard = 0
        last
    }

    private fun start(out: FileOutputStream) {
        ours += record
        try {
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw DictationStartError(DictationProblem.Busy)
            record.registerAudioRecordingCallback({ main.post(it) }, silenced)
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING || record.activeRecordingConfiguration?.isClientSilenced == true) {
                throw DictationStartError(DictationProblem.Busy)
            }
        } catch (e: Exception) {
            letGo()
            throw e
        }
        reading = thread(name = "dictation") { out.use(::read) }
    }

    private fun read(out: FileOutputStream) {
        val buffer = ByteArray(PIECE)
        var left = LONGEST_BYTES
        try {
            while (!isStopping.get() && left > 0) {
                val size = record.read(buffer, 0, minOf(PIECE, left))
                if (size <= 0 && isStopping.get()) break
                if (size <= 0) throw IOException("The microphone failed ($size)")
                out.write(buffer, 0, size)
                left -= size
                measure(buffer, size)
            }
        } catch (e: IOException) {
            failure = e
        }
        // Closed here, not as the field hears of it: past the end nothing more is heard.
        if (!isStopping.get()) {
            runCatching { record.stop() }
            main.post(::stopOnItsOwn)
        }
    }

    private fun measure(buffer: ByteArray, size: Int) {
        var sum = 0.0
        for (at in 0 until size - 1 step 2) {
            val sample = ((buffer[at + 1].toInt() shl 8) or (buffer[at].toInt() and 0xFF)) / 32_768.0
            sum += sample * sample
        }
        synchronized(lock) {
            squares += sum
            heard += size / 2
        }
    }

    private fun stopOnItsOwn() {
        if (isStopping.getAndSet(true)) return
        if (!isTold.getAndSet(true)) ended()
    }

    /** Closes it, whatever happens to the caller. Throws when something of what he said could not be written. */
    suspend fun stop() = withContext(NonCancellable + Dispatchers.IO) {
        isStopping.set(true)
        // The piece under way is still taken, so his last word is whole.
        reading.join(LAST_PIECE_MILLIS)
        runCatching { record.stop() }
        reading.join(LAST_PIECE_MILLIS)
        letGo()
        failure?.let { throw it }
    }

    private fun letGo() {
        runCatching { record.stop() }
        runCatching { record.unregisterAudioRecordingCallback(silenced) }
        record.release()
        ours -= record
        audio.abandonAudioFocusRequest(focus)
    }

    companion object {
        /** His computer takes ten minutes at most. */
        const val LONGEST = 600_000L
        private const val LONGEST_BYTES = 32 * LONGEST.toInt()
        /** 60 ms, a bar of the field's meter. */
        private const val PIECE = 1_920
        private const val LAST_PIECE_MILLIS = 1_000L

        /** Opens the microphone, never on the main thread; he has allowed it. Throws `DictationStartError`. */
        @SuppressLint("MissingPermission")
        fun open(context: Context, sound: File, ended: () -> Unit): PhoneMicrophone {
            val audio = context.getSystemService(AudioManager::class.java)
            if (audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION) throw DictationStartError(DictationProblem.Busy)
            val format = AudioFormat.Builder().setSampleRate(16_000).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
            val least = AudioRecord.getMinBufferSize(16_000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val out = FileOutputStream(sound)
            try {
                val record = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION).setAudioFormat(format)
                    // Two seconds, for a phone that is busy.
                    .setBufferSizeInBytes(maxOf(least, 64_000)).build()
                return PhoneMicrophone(audio, record, ended).apply { start(out) }
            } catch (e: Exception) {
                out.close()
                throw e
            }
        }

        /** Life's own that are on, or opening. */
        private val ours: MutableSet<AudioRecord> = ConcurrentHashMap.newKeySet()

        val isOpen get() = ours.isNotEmpty()

        /** How many microphones are on in the whole phone, whoever holds them. */
        fun openNow(context: Context): Int = context.getSystemService(AudioManager::class.java).activeRecordingConfigurations.size
    }
}
