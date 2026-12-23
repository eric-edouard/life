package com.ericedouard.life.dictation

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.log10
import kotlin.math.max
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What he said in one run (16 kHz mono 16-bit PCM), and the only computer that may hear it. */
class Recording(val pcm: ByteArray, val pairing: DictationPairing?)

/** An open microphone. `finish` closes it, whatever happens, and gives the whole recording. */
interface OpenMicrophone {
    /** Its recording on disk (`DictationRecordings`); null when nothing is kept. */
    val recordingId: String?
    val pairing: DictationPairing?
    /** The loudness since last asked, 0 to 1. */
    fun level(): Float
    suspend fun finish(): Recording
}

/** What opening the microphone may ask of the run it is for. */
interface OpeningRun {
    /** False once he let go of it: asked just before the microphone opens. */
    val isWanted: Boolean
    /** The microphone closed on its own (ten minutes, a call): the run stops and its words are asked. */
    fun ended()
}

/** Hears a recording while it goes on, for him to read: never what the field gets. */
interface LiveEar : AutoCloseable {
    /** Everything said so far; null when there is nothing to hear yet. */
    suspend fun words(): String?
}

/** Who hears a field: the microphone it opens, and who writes its words. Neither ever changes under a run. `isOnPhone`: the
 * phone is asked first, so a silence is its own. `live`: his words as he speaks, where that is. */
class DictationDestination(
    val isOnPhone: Boolean, val open: suspend (OpeningRun) -> OpenMicrophone, val words: suspend (Recording) -> String,
    val live: ((OpenMicrophone) -> LiveEar)? = null,
)

/** Words that came back, once each: the field puts them at its caret, then says so (`Dictation.landed`). */
class LandedWords(val words: String, val recordingId: String?, private val sends: Boolean, private val isComposer: Boolean) {
    /** He stopped the run by Send. A composer's empty run never sends the draft that was there. */
    val shouldSend get() = sends && (!isComposer || words.isNotBlank())
}

/**
 * One field's dictation, the iPhone's `Dictation`: one microphone at a time, one recording per run, its words asked once.
 * A recording on disk goes only once its words are in the field (`confirm`) or he drops it (`cancel`).
 *
 * All on the main thread, `scope` too, which outlives the screen: a microphone still opening as he leaves must be closed.
 * `isComposer`: a field whose empty run is a failure (Ask Life, a chat), not nothing.
 */
class Dictation(
    private val scope: CoroutineScope,
    destination: DictationDestination,
    private val isComposer: Boolean,
    private val recordings: DictationRecordings?,
    private val isRefused: () -> Boolean,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
    /** The longest the spinner lasts, for the microphone's close and for the words. */
    private val answersWithin: Duration = 120.seconds,
    /** From one live hearing to the next, or as long as the last one took. */
    private val hearsEvery: Duration = 200.milliseconds,
) {
    enum class Phase { Rest, Starting, Listening, Writing }

    var phase by mutableStateOf(Phase.Rest)
        private set
    var problem by mutableStateOf<DictationProblem?>(null)
        private set
    /** The last words that came back, for the field to take. */
    var landed by mutableStateOf<LandedWords?>(null)
        private set
    /** The run's loudness, 0 to 1, one per `SAMPLE_EVERY`, newest last. */
    var levels by mutableStateOf(emptyList<Float>())
        private set
    /** What was heard of the run so far. Shown, never sent: the words that land are the whole recording's. */
    var live by mutableStateOf("")
        private set
    /** This run sends once its words land. */
    var isSending by mutableStateOf(false)
        private set
    /** When the run began, on `clock`. */
    var startedAt = 0L
        private set

    /** At rest with a problem: he can try the recording again, or discard it. */
    val hasRecording get() = phase == Phase.Rest && problem != null && held != null

    private var destination = destination
    /** The current run: work of any other changes nothing. */
    private var run = 0
    private var starting: Job? = null
    private var sampling: Job? = null
    private var hearing: Job? = null
    private var writing: Job? = null
    private var open: OpenMicrophone? = null
    /** What "Try again" is about, and where it is on disk. */
    private var held by mutableStateOf<Recording?>(null)
    private var heldId: String? = null

    /** A tap: starts a run at rest, stops the one under way; nothing while its words are written. */
    fun tap() = when (phase) {
        Phase.Rest -> start()
        Phase.Starting, Phase.Listening -> pause()
        Phase.Writing -> Unit
    }

    fun start() {
        if (phase != Phase.Rest) return
        val current = ++run
        // The recording of an earlier run stays on disk, and is offered again another time.
        letGo()
        problem = null
        levels = emptyList()
        live = ""
        isSending = false
        startedAt = clock()
        if (isRefused()) {
            problem = DictationProblem.Refused
            return
        }
        phase = Phase.Starting
        val destination = destination
        val opening = object : OpeningRun {
            override val isWanted get() = run == current
            override fun ended() {
                if (run == current) pause()
            }
        }
        // Never cancelled: a microphone that opened anyway would stay open with nobody holding it.
        starting = scope.launch(start = CoroutineStart.LAZY) {
            val microphone = try {
                destination.open(opening)
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                if (run == current) fail((e as? DictationStartError)?.problem ?: DictationProblem.NotStarted)
                return@launch
            }
            if (run != current) {
                closed(microphone)
                // Opened only after he let go: nothing in it to try again.
                microphone.recordingId?.let { recordings?.delete(it) }
                return@launch
            }
            open = microphone
            heldId = microphone.recordingId
            if (phase == Phase.Starting) {
                phase = Phase.Listening
                sample(microphone)
                destination.live?.let { hear(it(microphone), current) }
            }
        }.also { it.start() }
    }

    /** He stops the run: its words are asked, or it is dropped when it was too short to hold any. */
    fun stop() {
        if (isRunning && clock() - startedAt < SHORTEST) cancel() else pause()
    }

    /** Ends the run, also before the microphone opened (it closes as soon as it does): its words are asked once. */
    fun pause() {
        if (!isRunning) return
        val current = run
        val destination = destination
        phase = Phase.Writing
        sampling?.cancel()
        // Nobody reads more of it: the whole recording goes at once.
        hearing?.cancel()
        val starting = starting
        writing = scope.launch {
            starting?.join()
            if (run != current) return@launch
            val microphone = open ?: return@launch
            open = null
            val recording = closed(microphone)
            if (run != current) return@launch
            if (recording == null) {
                // What was written on the way is whole up to where it stopped: he may try that.
                held = heldId?.let { recordings?.read(it) }?.let { Recording(it, microphone.pairing) }
                fail(if (held == null) DictationProblem.NotWritten else DictationProblem.NotWrittenSaved)
                return@launch
            }
            held = recording.takeIf { it.pcm.isNotEmpty() }
            write(recording, destination, current, isRetry = false)
        }
    }

    /** Send during a run: stop, and send once its words landed. */
    fun send() {
        if (!isRunning) return
        isSending = true
        pause()
    }

    /** He drops the run under way, or at rest the recording "Try again" is about. Any other on disk stays: he has not said
     * a word about it (the iPhone clears those of the same field too). */
    fun cancel() {
        val id = heldId
        problem = null
        stopWork()
        letGo()
        id?.let { recordings?.delete(it) }
    }

    /** He left the field: the work stops, and what is on disk stays there. */
    fun suspend() {
        problem = null
        stopWork()
        letGo()
    }

    /** Who hears the field changed: nothing under way or held goes to the new one. */
    fun route(to: DictationDestination) {
        suspend()
        destination = to
    }

    /** `landed`'s words are in the field: only now does the recording go. */
    fun confirm(landed: LandedWords) {
        landed.recordingId?.let { recordings?.delete(it) }
        if (heldId == landed.recordingId) letGo()
        if (this.landed === landed) this.landed = null
    }

    /** At rest with nothing to say: a recording left on disk may be offered. */
    val isFree get() = phase == Phase.Rest && problem == null && landed == null

    /** Offers a recording left on disk, and its sound. Nothing is sent before his "Try again". */
    fun offer(waiting: DictationRecordings.Waiting, pcm: ByteArray) {
        if (!isFree) return
        held = Recording(pcm, waiting.pairing)
        heldId = waiting.id
        problem = DictationProblem.NotWrittenSaved
    }

    /** The same recording, asked again. */
    fun tryAgain() {
        val recording = held?.takeIf { hasRecording } ?: return
        val current = ++run
        val destination = destination
        problem = null
        phase = Phase.Writing
        writing = scope.launch { write(recording, destination, current, isRetry = true) }
    }

    private val isRunning get() = phase == Phase.Starting || phase == Phase.Listening

    private suspend fun write(recording: Recording, destination: DictationDestination, current: Int, isRetry: Boolean) {
        val words = try {
            // The phone may read a recording no faster than he spoke it.
            withTimeoutOrNull(if (destination.isOnPhone) answersWithin + (recording.pcm.size / 32).milliseconds else answersWithin) { destination.words(recording) }
                ?: throw if (destination.isOnPhone) PhoneSpeechError(PhoneSpeechError.Why.Silent) else ComputerSpeechError.NotReached()
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (run == current) fail(if (recording.pcm.isEmpty()) DictationProblem.NotWritten else DictationProblem.of(e))
            return
        }
        if (run != current) return
        if (isComposer && words.isBlank()) {
            // A quick stop with nothing heard is no alarm.
            if (!isRetry && recording.pcm.size < HALF_A_SECOND) cancel()
            else fail(if (recording.pcm.isEmpty()) DictationProblem.NotWritten else DictationProblem.NotWrittenSaved)
            return
        }
        landed = LandedWords(words, heldId, isSending, isComposer)
        live = ""
        phase = Phase.Rest
        isSending = false
    }

    /** What the microphone heard; null when it could not be closed whole. */
    private suspend fun closed(microphone: OpenMicrophone): Recording? = try {
        withTimeoutOrNull(answersWithin) { microphone.finish() }
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
        null
    }

    private fun sample(microphone: OpenMicrophone) {
        sampling = scope.launch {
            var last = 0f
            while (true) {
                last = barOf(microphone.level(), last)
                levels = (levels + last).takeLast(SAMPLES_KEPT)
                delay(SAMPLE_EVERY)
            }
        }
    }

    /** One hearing at a time. One that fails is no news: the next is of everything too. */
    private fun hear(ear: LiveEar, current: Int) {
        hearing = scope.launch {
            val words = StableWords()
            ear.use {
                while (true) {
                    val every = launch { delay(hearsEvery) }
                    val heard = try {
                        it.words()
                    } catch (_: Exception) {
                        currentCoroutineContext().ensureActive()
                        null
                    }
                    if (run != current || phase != Phase.Listening) return@launch
                    if (heard != null) {
                        words.take(heard)
                        live = words.shown
                    }
                    every.join()
                }
            }
        }
    }

    private fun stopWork() {
        if (phase == Phase.Rest) return
        run++
        sampling?.cancel()
        hearing?.cancel()
        live = ""
        // It may hold the microphone it is closing: only the asking stops, and `open` says which it is.
        val microphone = open
        open = null
        if (microphone != null) scope.launch { closed(microphone) } else if (held != null) writing?.cancel()
        phase = Phase.Rest
        isSending = false
    }

    private fun letGo() {
        held = null
        heldId = null
    }

    private fun fail(problem: DictationProblem) {
        this.problem = problem
        live = ""
        phase = Phase.Rest
        isSending = false
    }

    companion object {
        val SAMPLE_EVERY = 60.milliseconds
        const val SAMPLES_KEPT = 120
        /** A run he stops sooner holds no word, in milliseconds. */
        const val SHORTEST = 500L
        private const val HALF_A_SECOND = 16_000

        /** One bar from a moment's loudness, on a log scale: a quiet room sits near -60 dB, speech close to the phone near
         * -20. It rises at once and falls by half at most, so a syllable is a peak and a pause a short slope. */
        fun barOf(level: Float, last: Float): Float = max(((20 * log10(max(level, 1e-6f)) + 60) / 40).coerceIn(0f, 1f), last / 2)
    }
}
