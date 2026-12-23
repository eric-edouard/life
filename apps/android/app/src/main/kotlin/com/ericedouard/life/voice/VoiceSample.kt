package com.ericedouard.life.voice

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationProblem
import com.ericedouard.life.dictation.DictationStartError
import com.ericedouard.life.dictation.OggOpus
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** An open microphone that writes nothing to disk. `finish` closes it, whatever happens, and gives what it heard (16 kHz mono 16-bit PCM). */
interface SampleMicrophone {
    /** The loudness since last asked, 0 to 1. */
    fun level(): Float
    suspend fun finish(): ByteArray
}

/**
 * One sample of his voice from this phone's microphone, the iPhone's `VoiceSampleRecorder`: heard, played back, then learned by his
 * computer only on his "That's me", and only by the computer paired as he spoke. It is in memory alone, and goes when he leaves.
 *
 * All on the main thread, `scope` too, which outlives the page: a microphone still opening as he leaves must be closed.
 */
class VoiceSample(
    private val scope: CoroutineScope,
    /** Opens the microphone, unless `isWanted` is false by then. `ended`: it closed on its own (`MOST`, a call). */
    private val open: suspend (isWanted: () -> Boolean, ended: () -> Unit) -> SampleMicrophone,
    private val encode: suspend (ByteArray) -> ByteArray,
    /** The computer paired now. */
    private val computer: () -> Any?,
    private val teach: suspend (ByteArray) -> OwnerVoiceStatus,
    private val isRefused: () -> Boolean,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
) {
    sealed interface Phase {
        data object Idle : Phase
        data object Opening : Phase
        data object Listening : Phase
        data object Closing : Phase
        /** `sound`: what "That's me" sends, an Ogg file. */
        class Review(val sound: ByteArray) : Phase
        class Saving(val sound: ByteArray) : Phase
        data object Refused : Phase
    }

    var phase by mutableStateOf<Phase>(Phase.Idle)
        private set
    /** Why the last one didn't work, until the next. */
    var note by mutableStateOf<String?>(null)
        private set
    var levels by mutableStateOf(emptyList<Float>())
        private set
    /** When it began to listen, on `clock`. */
    var startedAt = 0L
        private set

    val isRecording get() = phase == Phase.Opening || phase == Phase.Listening || phase == Phase.Closing

    /** The current recording: work of any other changes nothing. */
    private var run = 0
    private var microphone: SampleMicrophone? = null
    private var hears: Any? = null
    private var sampling: Job? = null
    private var saving: Job? = null

    fun start() {
        discard()
        if (isRefused()) {
            phase = Phase.Refused
            return
        }
        val current = run
        hears = computer()
        levels = emptyList()
        phase = Phase.Opening
        // Never cancelled: a microphone that opened anyway would stay open with nobody holding it.
        scope.launch {
            val opened = try {
                open({ run == current }) { if (run == current) endedByItself() }
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                if (run == current) giveUp(if ((e as? DictationStartError)?.problem == DictationProblem.Busy) DictationProblem.Busy.line else STOPPED)
                return@launch
            }
            if (run != current) {
                closed(opened)
                return@launch
            }
            microphone = opened
            startedAt = clock()
            phase = Phase.Listening
            sampling = scope.launch {
                var last = 0f
                while (true) {
                    last = Dictation.barOf(opened.level(), last)
                    levels = (levels + last).takeLast(Dictation.SAMPLES_KEPT)
                    delay(Dictation.SAMPLE_EVERY)
                }
            }
        }
    }

    /** Too short for his computer is a cancel, never a sample it would turn down. */
    fun stopOrCancel() = if (phase == Phase.Listening && clock() - startedAt >= ENOUGH) stop() else discard()

    private fun endedByItself() = if (microphone == null) giveUp(STOPPED) else stop()

    private fun stop() {
        val microphone = microphone ?: return
        val current = run
        this.microphone = null
        sampling?.cancel()
        phase = Phase.Closing
        scope.launch {
            val pcm = closed(microphone)
            if (run != current) return@launch
            val sound = if (pcm == null || pcm.size < LEAST_BYTES) null else try {
                encode(pcm)
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                null
            }
            if (run != current) return@launch
            if (sound == null || sound.isEmpty() || sound.size > OwnerVoiceAPI.MOST_BYTES) giveUp(STOPPED) else phase = Phase.Review(sound)
        }
    }

    /** "That's me": his computer learns from it, and what it says decides where the sample goes. */
    fun save() {
        val sound = (phase as? Phase.Review)?.sound ?: return
        // Never to a computer paired since he spoke.
        if (computer() != hears) return giveUp(ANOTHER)
        val current = run
        note = null
        phase = Phase.Saving(sound)
        saving = scope.launch {
            val status = try {
                teach(sound)
            } catch (_: LifeError) {
                if (run == current) back(sound, "Your computer didn’t confirm it. Your recording is still here.")
                return@launch
            }
            if (run != current) return@launch
            when (status.state) {
                OwnerVoiceStatus.State.Ready -> discard()
                OwnerVoiceStatus.State.Busy, OwnerVoiceStatus.State.Unavailable -> back(sound, status.unknownLine)
                OwnerVoiceStatus.State.Needed, OwnerVoiceStatus.State.Retry -> giveUp("Life needs more of you talking, on your own. Try once more.")
                OwnerVoiceStatus.State.Unknown -> giveUp(status.unknownLine)
            }
        }
    }

    private fun back(sound: ByteArray, why: String?) {
        phase = Phase.Review(sound)
        note = why
    }

    fun couldNotPlay() {
        note = "This phone can’t play it now."
    }

    /** He left the app while it listened. */
    fun interrupted() {
        if (isRecording) giveUp(STOPPED)
    }

    /** The microphone closes, and the sample is gone. */
    fun discard() {
        run++
        saving?.cancel()
        sampling?.cancel()
        microphone?.let { scope.launch { closed(it) } }
        microphone = null
        hears = null
        note = null
        phase = Phase.Idle
    }

    private fun giveUp(why: String?) {
        discard()
        note = why
    }

    private suspend fun closed(microphone: SampleMicrophone): ByteArray? = try {
        microphone.finish()
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
        null
    }

    companion object {
        /** His computer takes 8 to 20 seconds: a little over the least, for the pauses, and under the most, for the edges. */
        const val ENOUGH = 10_000L
        const val MOST = 19_500L
        private const val LEAST_BYTES = 8 * 32_000
        private const val STOPPED = "Recording stopped unexpectedly. Find a quiet spot and try again."
        private const val ANOTHER = "This phone is paired with another computer now. Record it again."

        /** What he reads for his first sample, long enough for his computer. */
        const val LINES = "“This morning I took the long way home through the park. The air was cool, the streets were quiet, and the bakery had just " +
            "opened. I stopped for some bread and walked home in the sunshine.”"

        /** `millis` into the recording. */
        fun line(millis: Long): String = when (val left = (ENOUGH - millis + 999) / 1_000) {
            in Long.MIN_VALUE..0 -> "Listening. Stop when you like."
            1L -> "Listening, 1 second to go"
            else -> "Listening, $left seconds to go"
        }

        fun of(app: App, taught: () -> Unit): VoiceSample {
            val store = app.store
            return VoiceSample(
                store.scope,
                open = { isWanted, ended ->
                    withContext(Dispatchers.IO) {
                        val sound = ByteArrayOutputStream()
                        val microphone = store.quietMicrophone.open(sound, MOST, isWanted, ended)
                        object : SampleMicrophone {
                            override fun level() = microphone.level()
                            override suspend fun finish(): ByteArray {
                                microphone.stop()
                                return sound.toByteArray()
                            }
                        }
                    }
                },
                encode = { withContext(Dispatchers.Default) { OggOpus.encode(it) } },
                computer = { store.pairing.pairing },
                teach = { sound -> app.voice.teach(sound).also { if (it.state == OwnerVoiceStatus.State.Ready) taught() } },
                isRefused = { !store.dictations.isAllowed },
            )
        }
    }
}
