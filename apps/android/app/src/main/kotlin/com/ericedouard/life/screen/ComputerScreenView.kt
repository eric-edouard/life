package com.ericedouard.life.screen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ComputerScreen
import com.ericedouard.life.connector.ComputerScreen.Batch
import com.ericedouard.life.connector.ComputerScreen.Ending
import com.ericedouard.life.connector.ComputerScreen.Heard
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * One live viewing session of his computer (`ComputerScreenView.swift`, C1a): manages the Mac-link stream,
 * picture acknowledgements, display switching, keyframe refresh requests, token-expiry auto-reopen, and
 * clean teardown on close, background, or pairing change. C1b layers pointer/keyboard input batches on top.
 */
class ComputerScreenView(
    private val scope: CoroutineScope,
    /** Streams frames until ended or cancelled; `hear` may run on an IO thread. */
    private val watch: suspend (hear: (Heard) -> Unit) -> Unit,
    /** Delivers one numbered batch; returns `false` when the computer reports 409 (view ended). */
    private val give: suspend (Batch) -> Boolean,
    private val wait: suspend (millis: Long) -> Unit = { delay(it) },
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object Live : Phase
        data class Ended(val why: Ending) : Phase
        /** Transport or decoder failure, in words. */
        data class Lost(val why: String) : Phase
    }

    data class Notice(val id: Int, val message: String)

    var phase by mutableStateOf<Phase>(Phase.Connecting)
        private set
    var screen by mutableStateOf<ComputerScreen.Screen?>(null)
        private set
    /** Windows UAC / admin prompt keeping remote hands off what is in front (B126). */
    var isOutOfReach by mutableStateOf(false)
        private set
    /** Latest clipboard summary pushed over frame 8 (surfaced by C1b). */
    var clipboardPreview by mutableStateOf<ComputerScreen.ClipboardPreview?>(null)
        private set
    /** Latest non-fatal status/fallback notice pushed over frame 10. */
    var notice by mutableStateOf<Notice?>(null)
        private set

    /** Draws each frame (`ScreenDecoder.draw`); returns `false` when a whole keyframe must be requested. */
    var draw: (Heard) -> Boolean = { true }

    private var reading: Job? = null
    private var sending: Job? = null
    private var ackSoon: Job? = null
    private var view: String? = null
    private var batches = 0
    private var askedDisplay: Long? = null
    private var asksWhole = false
    private var taken: Long? = null
    private var acked: Long? = null
    private var noticeCount = 0

    private val isOver: Boolean
        get() = phase is Phase.Ended || phase is Phase.Lost

    /** Opens the stream, or reopens after an ending. */
    fun open() {
        stop()
        phase = Phase.Connecting
        val job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val heard = Channel<Heard>(Channel.UNLIMITED)
            val reader = launch {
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
                    ensureActive()
                }
                DROPPED
            } catch (e: LifeError) {
                e.reason
            } finally {
                reader.cancel()
            }
            ensureActive()
            if (!isOver) end(Phase.Lost(why))
        }
        reading = job
    }

    /** Explicitly ends the view (Close button, background `ON_STOP`, or pairing change) and tells the computer at once. */
    suspend fun close() {
        val ended = view?.let { Batch(view = it, batch = batches + 1, end = true) }
        end(Phase.Ended(Ending.Closed))
        try {
            if (ended != null) give(ended)
        } catch (_: LifeError) {
            // Stream close or the computer's 10 s silence timeout ends it either way.
        }
    }

    /** Stops the view locally when the pairing changes or disappears so zero frames linger across pairings. */
    fun resetForPairingChange() {
        stop()
        phase = Phase.Ended(Ending.Revoked)
    }

    /** Reports an unrecoverable local decoder error. */
    fun lose(why: String) {
        if (!isOver) end(Phase.Lost(why))
    }

    /** Requests a fresh whole keyframe (e.g. after attaching a new `Surface` or flushing the decoder). */
    fun askWhole() {
        if (phase != Phase.Live) return
        asksWhole = true
        send()
    }

    /** Switches to another display on the computer (B122). */
    fun showDisplay(display: Long) {
        if (phase != Phase.Live || display == screen?.display) return
        askedDisplay = display
        send()
    }

    private fun hear(heard: Heard) {
        if (isOver) return
        when (heard) {
            is Heard.Opened -> view = heard.view
            is Heard.Shown -> {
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
            is Heard.Clipboard -> clipboardPreview = heard.preview
            is Heard.Notice -> {
                noticeCount++
                notice = Notice(noticeCount, heard.message)
            }
            is Heard.Ended -> {
                // Only an expired access token after frames were drawn reopens automatically (B128).
                if (heard.why == Ending.Expired && taken != null) open()
                else end(Phase.Ended(heard.why))
            }
        }
    }

    private fun acknowledgeSoon() {
        if (ackSoon != null) return
        ackSoon = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            wait(ACK_EVERY_MILLIS)
            ackSoon = null
            send()
        }
    }

    private fun end(next: Phase) {
        stop()
        phase = next
    }

    private fun stop() {
        reading?.cancel()
        sending?.cancel()
        ackSoon?.cancel()
        reading = null
        sending = null
        ackSoon = null
        view = null
        screen = null
        isOutOfReach = false
        clipboardPreview = null
        notice = null
        batches = 0
        askedDisplay = null
        asksWhole = false
        taken = null
        acked = null
    }

    private fun nextBatch(): Batch? {
        val currentView = view ?: return null
        val hasAck = taken != acked
        if (askedDisplay == null && !asksWhole && !hasAck) return null
        batches++
        val ack = if (hasAck) taken.also { acked = it } else null
        val display = askedDisplay
        val refresh = asksWhole.takeIf { it }
        askedDisplay = null
        asksWhole = false
        return Batch(
            view = currentView,
            batch = batches,
            ack = ack,
            showDisplay = display,
            refresh = refresh,
        )
    }

    private fun send() {
        if (sending != null || view == null) return
        sending = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            while (true) {
                val batch = nextBatch() ?: break
                if (!deliver(batch)) return@launch
            }
            sending = null
        }
    }

    /** Retries the exact same numbered batch up to [TRIES] times when the answer is lost; stops immediately on 409. */
    private suspend fun deliver(batch: Batch): Boolean {
        for (attempt in 1..TRIES) {
            try {
                if (!give(batch)) return false
                return true
            } catch (e: LifeError) {
                if (attempt >= TRIES) {
                    end(Phase.Lost(e.reason))
                    return false
                }
                wait(RETRY_AFTER_MILLIS)
            }
        }
        return false
    }

    companion object {
        const val ACK_EVERY_MILLIS = 120L
        const val RETRY_AFTER_MILLIS = 400L
        const val TRIES = 3
        const val DROPPED = "The connection to your computer dropped."
    }
}
