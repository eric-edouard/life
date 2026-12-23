package com.ericedouard.life.screen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ComputerScreen
import com.ericedouard.life.connector.ComputerScreen.Batch
import com.ericedouard.life.connector.ComputerScreen.Ending
import com.ericedouard.life.connector.ComputerScreen.Heard
import com.ericedouard.life.connector.ComputerScreen.Input
import com.ericedouard.life.connector.LifeError
import java.text.BreakIterator
import kotlin.math.min
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * One look at his computer, from his tap to its end: what is shown, and his hands' batches, one on its way at a time (the
 * iPhone's `ComputerScreenView`). It opens again by itself only where his token ran out; every other end waits for his
 * tap. Nothing seen or typed is kept. Used from the main thread, where `scope` runs.
 */
class ComputerScreenView(
    private val scope: CoroutineScope,
    /** Watches until the view ends; `hear` may run on any thread. */
    private val watch: suspend (hear: (Heard) -> Unit) -> Unit,
    /** Whether the view is still open there. */
    private val give: suspend (Batch) -> Boolean,
    private val wait: suspend (millis: Long) -> Unit = { delay(it) },
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object Live : Phase
        data class Ended(val why: Ending) : Phase
        /** The way there failed, in words. */
        data class Lost(val why: String) : Phase
    }

    var phase by mutableStateOf<Phase>(Phase.Connecting)
        private set
    var screen by mutableStateOf<ComputerScreen.Screen?>(null)
        private set
    /** Windows takes his taps and words for what is in front only at the computer. */
    var isOutOfReach by mutableStateOf(false)
        private set

    /** What draws the pictures (`ScreenDecoder`); false where it needs a whole one first. */
    var draw: (Heard) -> Boolean = { true }

    private var reading: Job? = null
    private var sending: Job? = null
    private var ackSoon: Job? = null
    private var view: String? = null
    private var batches = 0
    private val waiting = ArrayDeque<Input>()
    private var askedDisplay: Long? = null
    private var asksWhole = false
    private var taken: Long? = null
    private var acked: Long? = null

    /** Opens the view, or opens it again after an end. */
    fun open() {
        stop()
        phase = Phase.Connecting
        begin({ reading = it }) {
            val heard = Channel<Heard>(Channel.UNLIMITED)
            launch {
                try {
                    watch { heard.trySend(it) }
                    heard.close()
                } catch (e: LifeError) {
                    heard.close(e)
                }
            }
            val why = try {
                for (one in heard) {
                    hear(one)
                    // It may have ended this very look.
                    ensureActive()
                }
                DROPPED
            } catch (e: LifeError) {
                e.reason
            }
            ensureActive()
            end(Phase.Lost(why))
        }
    }

    /** His Close, or the app left: the computer is told, so it lets go at once rather than when the link times out. */
    suspend fun close() {
        val ended = view?.let { Batch(it, batches + 1, end = true) }
        end(Phase.Ended(Ending.Closed))
        try {
            if (ended != null) give(ended)
        } catch (_: LifeError) {
            // Lost is fine: the stream's own end, or the computer's 10 s of silence, says the same.
        }
    }

    /** This phone cannot go on with it. */
    fun lose(why: String) {
        if (!isOver) end(Phase.Lost(why))
    }

    /** The next picture must be a whole one. */
    fun askWhole() {
        if (phase != Phase.Live) return
        asksWhole = true
        send()
    }

    // His hands

    fun act(vararg inputs: Input) {
        if (phase != Phase.Live || screen?.canControl != true) return
        for (input in inputs) {
            val joined = waiting.lastOrNull()?.joined(input)
            if (joined != null) waiting[waiting.lastIndex] = joined else waiting += input
        }
        // A hand this far ahead of the link has lost it.
        if (waiting.size > MOST_WAITING) end(Phase.Lost(DROPPED)) else send()
    }

    /** His words, in pieces the server takes; one key with `modifiers` held is a shortcut, whole words are only typed. */
    fun type(text: String, modifiers: List<ComputerScreen.Modifier> = emptyList()) {
        Input.shortcut(text, modifiers)?.let { return act(it) }
        act(*pieces(text).map(Input::text).toTypedArray())
    }

    fun show(display: Long) {
        if (phase != Phase.Live || display == screen?.display) return
        askedDisplay = display
        send()
    }

    // The stream

    private val isOver: Boolean get() = phase is Phase.Ended || phase is Phase.Lost

    private fun hear(heard: Heard) {
        if (isOver) return
        when (heard) {
            is Heard.Opened -> view = heard.view
            is Heard.Shown -> {
                // What his hands did on the display before is dropped, but never a button let go: the computer may hold it.
                waiting.removeAll { it.kind != Input.Kind.Button || it.isDown == true }
                screen = heard.screen
                phase = Phase.Live
                isOutOfReach = false
                draw(heard)
            }
            is Heard.Format -> draw(heard)
            is Heard.Picture -> {
                if (!draw(heard)) asksWhole = true
                taken = heard.seq
                acknowledgeSoon()
            }
            is Heard.OutOfReach -> isOutOfReach = heard.isOut
            // Only his token ran out: the next call brings a fresh one.
            is Heard.Ended -> if (heard.why == Ending.Expired && taken != null) open() else end(Phase.Ended(heard.why))
        }
    }

    private fun acknowledgeSoon() {
        if (ackSoon != null) return
        begin({ ackSoon = it }) {
            wait(ACK_EVERY_MILLIS)
            ackSoon = null
            send()
        }
    }

    private fun end(phase: Phase) {
        stop()
        this.phase = phase
    }

    private fun stop() {
        for (job in listOf(reading, sending, ackSoon)) job?.cancel()
        reading = null
        sending = null
        ackSoon = null
        view = null
        batches = 0
        waiting.clear()
        askedDisplay = null
        asksWhole = false
        taken = null
        acked = null
    }

    /** `hold` has the job before its first step runs, which may be at once. */
    private fun begin(hold: (Job) -> Unit, work: suspend CoroutineScope.() -> Unit) {
        val job = scope.launch(start = CoroutineStart.LAZY, block = work)
        hold(job)
        job.start()
    }

    // Batches

    /** What there is to say, or null. */
    private fun next(): Batch? {
        val view = view ?: return null
        val showDisplay = askedDisplay
        if (waiting.isEmpty() && showDisplay == null && !asksWhole && taken == acked) return null
        batches += 1
        val ack = taken.takeIf { it != acked }
        acked = taken
        val inputs = mutableListOf<Input>()
        if (showDisplay == null) {
            var words = 0
            repeat(min(waiting.size, MOST_INPUTS)) {
                if (words > MOST_WORDS) return@repeat
                val input = waiting.removeFirst()
                words += input.text?.length ?: 0
                inputs += input
            }
        }
        return Batch(
            view, batches, ack = ack, display = screen?.display.takeIf { inputs.isNotEmpty() }, showDisplay = showDisplay,
            refresh = true.takeIf { asksWhole }, inputs = inputs.ifEmpty { null },
        ).also {
            askedDisplay = null
            asksWhole = false
        }
    }

    /** One batch at a time, so they arrive in order and a slow link gathers his moves instead of queueing them. */
    private fun send() {
        if (sending != null || view == null) return
        begin({ sending = it }) {
            while (true) if (!deliver(next() ?: break)) return@begin
            sending = null
        }
    }

    /** The same batch, asked again while its answer was lost; false once this view is over. */
    private suspend fun deliver(batch: Batch): Boolean {
        for (attempt in 1..TRIES) {
            try {
                val isOpen = give(batch)
                currentCoroutineContext().ensureActive()
                // Over there: its stream says why.
                return isOpen
            } catch (e: LifeError) {
                currentCoroutineContext().ensureActive()
                if (attempt == TRIES) end(Phase.Lost(e.reason)) else wait(RETRY_MILLIS)
            }
        }
        return false
    }

    companion object {
        private const val DROPPED = "The connection to your computer dropped."
        /** Acknowledgements travel alone at most this often. */
        private const val ACK_EVERY_MILLIS = 120L
        private const val RETRY_MILLIS = 400L
        private const val TRIES = 3
        /** The server's own bounds on one batch and one text. */
        private const val MOST_INPUTS = 64
        internal const val LONGEST_TEXT = 2000
        /** With one text past it, a batch stays well under the 64 KB the server reads. */
        private const val MOST_WORDS = 4000
        private const val MOST_WAITING = 1000

        /** `text` cut where a character ends. */
        internal fun pieces(text: String): List<String> = buildList {
            val characters = BreakIterator.getCharacterInstance()
            var rest = text
            while (rest.length > LONGEST_TEXT) {
                characters.setText(rest)
                val end = characters.preceding(LONGEST_TEXT + 1).takeIf { it > 0 } ?: LONGEST_TEXT
                add(rest.take(end))
                rest = rest.drop(end)
            }
            if (rest.isNotEmpty()) add(rest)
        }
    }
}
