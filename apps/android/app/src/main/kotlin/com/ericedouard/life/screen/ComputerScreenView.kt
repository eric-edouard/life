package com.ericedouard.life.screen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.screen.ComputerScreen.Batch
import com.ericedouard.life.screen.ComputerScreen.ClipboardContent
import com.ericedouard.life.screen.ComputerScreen.ClipboardKind
import com.ericedouard.life.screen.ComputerScreen.ClipboardPreview
import com.ericedouard.life.screen.ComputerScreen.ClipboardWrite
import com.ericedouard.life.screen.ComputerScreen.Ending
import com.ericedouard.life.screen.ComputerScreen.Heard
import com.ericedouard.life.screen.ComputerScreen.Input
import com.ericedouard.life.screen.ComputerScreen.Modifier
import com.ericedouard.life.screen.ComputerScreen.PhoneScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * One live viewing and control session of his computer (`ComputerScreenView.swift`, C1a + C1b): manages the Mac-link
 * stream, picture acks, numbered input batches with coalescing and display-change pruning, phone-shaped display
 * switching (#5335), bidirectional clipboard (#5333), token-expiry auto-reopen, and clean teardown.
 */
class ComputerScreenView(
    private val scope: CoroutineScope,
    /** Streams frames until ended or cancelled; `hear` may run on an IO thread. */
    private val watch: suspend (hear: (Heard) -> Unit) -> Unit,
    /** Delivers one numbered batch; returns `false` when the computer reports 409 (view ended). */
    private val give: suspend (Batch) -> Boolean,
    private val wait: suspend (millis: Long) -> Unit = { delay(it) },
    private val readClipboard: suspend (view: String) -> ClipboardContent = {
        throw LifeError.Failed("Couldn’t read your computer’s clipboard.")
    },
    private val writeClipboard: suspend (ClipboardWrite) -> Unit = {
        throw LifeError.Failed("Couldn’t send clipboard to your computer.")
    },
    private val giveCard: suspend (ComputerScreen.CardWrite) -> Set<ComputerScreen.CardPart.Kind> = {
        throw LifeError.Failed("Your card wasn’t filled.")
    },
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object Live : Phase
        data class Ended(val why: Ending) : Phase
        /** The computer refused this phone's pairing (`LifeError.UnknownPhone`): pairing again is the way back in. */
        data object UnknownPhone : Phase
        /** His computer is proven too old to show it (`LifeError.Failed.needsUpdate`): Updates is the way on. */
        data class NeedsUpdate(val why: String) : Phase
        /** Transport or decoder failure, in words. */
        data class Lost(val why: String) : Phase
    }

    sealed interface ClipboardCopyOutcome {
        data class Text(val text: String) : ClipboardCopyOutcome
        data object Empty : ClipboardCopyOutcome
        data object Image : ClipboardCopyOutcome
        data object TooLarge : ClipboardCopyOutcome
        /** Nothing ran: `updateNeeded` says why. */
        data object NeedsUpdate : ClipboardCopyOutcome
        data class Failed(val why: String) : ClipboardCopyOutcome
    }

    sealed interface ClipboardPasteOutcome {
        /** Written to computer clipboard and pasted via Cmd+V / Ctrl+V. */
        data object Pasted : ClipboardPasteOutcome
        /** Written to computer clipboard only (look-only mode: `!screen.canControl`). */
        data object CopiedOnly : ClipboardPasteOutcome
        data object Empty : ClipboardPasteOutcome
        data object TooLarge : ClipboardPasteOutcome
        /** Nothing ran: `updateNeeded` says why. */
        data object NeedsUpdate : ClipboardPasteOutcome
        data class Failed(val why: String) : ClipboardPasteOutcome
    }

    sealed interface CardFillOutcome {
        /** The parts the page then holds; none when Life found no field for them. */
        data class Filled(val parts: Set<ComputerScreen.CardPart.Kind>) : CardFillOutcome
        /** Nothing was typed: `updateNeeded` says why. */
        data object NeedsUpdate : CardFillOutcome
        data class Failed(val why: String) : CardFillOutcome
    }

    data class Notice(val id: Int, val message: String)

    var phase by mutableStateOf<Phase>(Phase.Connecting)
        private set
    var screen by mutableStateOf<ComputerScreen.Screen?>(null)
        private set
    /** Windows UAC / admin prompt keeping remote hands off what is in front (B126). */
    var isOutOfReach by mutableStateOf(false)
        private set
    /** Whether there is a page there to type his card into. */
    var canFillCard by mutableStateOf(false)
        private set
    /** Latest clipboard summary pushed over frame 8 or refreshed on read/write (#5333). */
    var clipboardPreview by mutableStateOf<ClipboardPreview?>(null)
        private set
    /** Latest non-fatal status/fallback notice pushed over frame 10. */
    var notice by mutableStateOf<Notice?>(null)
        private set
    /** What his last clipboard or card tap needs his computer updated for; the screen itself goes on. */
    var updateNeeded by mutableStateOf<String?>(null)
        private set

    /** Draws each frame (`ScreenDecoder.draw`); returns `false` when a whole keyframe must be requested. */
    var draw: (Heard) -> Boolean = { true }

    private var reading: Job? = null
    private var retrySoon: Job? = null
    private var sending: Job? = null
    private var ackSoon: Job? = null
    private var clipboardRefresh: Job? = null
    private var view: String? = null
    private var batches = 0
    private var startupAttempt = 0
    private val waiting = ArrayDeque<Input>()
    private var askedDisplay: Long? = null
    private var askedPhoneScreen: PhoneScreen? = null
    private var pendingPhoneScreen: PhoneScreen? = null
    private var asksWhole = false
    private var taken: Long? = null
    private var acked: Long? = null
    private var noticeCount = 0

    private val isOver: Boolean
        get() = phase is Phase.Ended || phase == Phase.UnknownPhone || phase is Phase.NeedsUpdate || phase is Phase.Lost

    /** Opens the stream, or reopens after an ending. */
    fun open() {
        startupAttempt = 0
        openStream()
    }

    private fun openStream() {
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
            var error: LifeError? = null
            try {
                for (one in heard) {
                    hear(one)
                    ensureActive()
                }
            } catch (e: LifeError) {
                error = e
            } finally {
                reader.cancel()
            }
            ensureActive()
            if (!isOver) {
                if (taken == null && isTransientStartupError(error) && startupAttempt < STARTUP_RETRIES) {
                    scheduleStartupRetry()
                } else {
                    end(phaseAfter(error))
                }
            }
        }
        if (reading == null && job.isActive) reading = job
    }

    /** What a failed call leaves here: only a typed refusal speaks of the pairing or of a version. */
    private fun phaseAfter(error: LifeError?): Phase = when {
        error == LifeError.NotPaired -> Phase.Ended(Ending.Revoked)
        error == LifeError.UnknownPhone -> Phase.UnknownPhone
        error is LifeError.Failed && error.needsUpdate -> Phase.NeedsUpdate(error.reason)
        else -> Phase.Lost(error?.reason ?: DROPPED)
    }

    /** Whether his computer is proven too old for what he tapped; kept to show only while `asked` is still the view here. */
    private fun needsUpdate(error: LifeError, asked: String): Boolean {
        val isOlder = error is LifeError.Failed && error.needsUpdate
        if (asked == view) updateNeeded = error.reason.takeIf { isOlder }
        return isOlder
    }

    private fun isTransientStartupError(error: LifeError?): Boolean = when (error) {
        null, LifeError.Unreachable, LifeError.StreamDropped, LifeError.TimedOut -> true
        is LifeError.Failed -> error.status == null || error.status >= 500 || error.isGateways
        LifeError.NotPaired, LifeError.UnknownPhone, LifeError.KeyUnusable, LifeError.WrongCode, is LifeError.Refused -> false
    }

    private fun scheduleStartupRetry() {
        startupAttempt++
        val delayMillis = RETRY_AFTER_MILLIS * startupAttempt
        stop()
        phase = Phase.Connecting
        retrySoon = scope.launch {
            wait(delayMillis)
            if (phase == Phase.Connecting) {
                retrySoon = null
                openStream()
            }
        }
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

    /** Queues pointer/keyboard inputs for delivery in order; drops silently in look-only mode (`!canControl`). */
    fun act(inputs: List<Input>) {
        if (phase != Phase.Live || screen?.canControl != true) return
        for (input in inputs) {
            val joined = waiting.lastOrNull()?.joined(input)
            if (joined != null) {
                waiting[waiting.lastIndex] = joined
            } else {
                waiting.addLast(input)
            }
        }
        if (waiting.size > MOST_WAITING) {
            end(Phase.Lost(DROPPED))
            return
        }
        send()
    }

    /** Sends typed text in server-sized UTF-16 chunks (`<= 2000`), or as a shortcut if 1 UTF-16 char with modifiers. */
    fun type(text: String, modifiers: List<Modifier> = emptyList()) {
        if (text.isEmpty()) return
        Input.shortcut(text, modifiers)?.let {
            act(listOf(it))
            return
        }
        val pieces = mutableListOf<Input>()
        var offset = 0
        while (offset < text.length) {
            var end = minOf(offset + LONGEST_TEXT, text.length)
            // Never split a UTF-16 surrogate pair across batches.
            if (end < text.length && end - offset > 1 && Character.isHighSurrogate(text[end - 1])) {
                end--
            }
            pieces += Input.text(text.substring(offset, end))
            offset = end
        }
        act(pieces)
    }

    /** Switches to a physical display on the computer (B122), cancelling any active or pending phone screen. */
    fun showDisplay(display: Long) {
        if (phase != Phase.Live) return
        if (display == screen?.display && screen?.isPhoneScreen != true && pendingPhoneScreen == null) return
        pendingPhoneScreen = null
        askedDisplay = display
        askedPhoneScreen = null
        send()
    }

    /** Switches to a temporary portrait virtual display matching this phone's shape (macOS only, #5335). */
    fun showPhoneScreen(width: Double, height: Double) {
        if (phase != Phase.Live || screen?.supportsPhoneScreen != true) return
        val spec = PhoneScreen.clamped(width, height)
        if (pendingPhoneScreen == spec) return
        pendingPhoneScreen = spec
        askedPhoneScreen = spec
        askedDisplay = null
        send()
    }

    /** Pulls the current computer clipboard text; never breaks or stalls the live video stream (#5333). */
    suspend fun copyFromComputer(): ClipboardCopyOutcome {
        val currentView = view?.takeIf { phase == Phase.Live }
            ?: return ClipboardCopyOutcome.Failed("Your computer’s screen is no longer open here.")
        return try {
            val content = readClipboard(currentView)
            clipboardPreview = content.summary
            updateNeeded = null
            when (content.kind) {
                ClipboardKind.Text -> {
                    val text = content.text
                    if (!text.isNullOrEmpty()) ClipboardCopyOutcome.Text(text)
                    else {
                        clipboardPreview = ClipboardPreview(ClipboardKind.Empty)
                        ClipboardCopyOutcome.Empty
                    }
                }
                ClipboardKind.Empty -> ClipboardCopyOutcome.Empty
                ClipboardKind.Image -> ClipboardCopyOutcome.Image
                ClipboardKind.TooLarge -> ClipboardCopyOutcome.TooLarge
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: LifeError) {
            if (needsUpdate(e, currentView)) ClipboardCopyOutcome.NeedsUpdate else ClipboardCopyOutcome.Failed(e.reason)
        }
    }

    /**
     * Writes `text` (read from Android clipboard ONLY on explicit tap) to the computer's clipboard and triggers
     * Cmd+V / Ctrl+V when `screen.canControl` is true (#5333). Never breaks or stalls the live video stream.
     */
    suspend fun pasteToComputer(text: String): ClipboardPasteOutcome {
        if (text.isEmpty()) return ClipboardPasteOutcome.Empty
        if (text.toByteArray(Charsets.UTF_8).size > ComputerScreen.CLIPBOARD_MAX_BYTES) {
            return ClipboardPasteOutcome.TooLarge
        }
        val currentView = view?.takeIf { phase == Phase.Live }
            ?: return ClipboardPasteOutcome.Failed("Your computer’s screen is no longer open here.")
        return try {
            writeClipboard(ClipboardWrite(view = currentView, text = text))
            clipboardPreview = ClipboardPreview(ClipboardKind.Text, ComputerScreen.clipboardPreview(text))
            updateNeeded = null
            if (screen?.canControl == true) {
                val mod = if (screen?.isWindows == true) Modifier.Control else Modifier.Command
                act(listOf(Input.key("v", listOf(mod))))
                ClipboardPasteOutcome.Pasted
            } else {
                ClipboardPasteOutcome.CopiedOnly
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: LifeError) {
            if (needsUpdate(e, currentView)) ClipboardPasteOutcome.NeedsUpdate else ClipboardPasteOutcome.Failed(e.reason)
        }
    }

    /** Types parts of his card into the page he sees; `isTapped`: the one part, into the field he tapped. */
    suspend fun fillCard(parts: List<ComputerScreen.CardPart>, isTapped: Boolean): CardFillOutcome {
        val currentView = view?.takeIf { phase == Phase.Live }
            ?: return CardFillOutcome.Failed("Your computer’s screen is no longer open here.")
        return try {
            val filled = giveCard(ComputerScreen.CardWrite(currentView, parts, isTapped.takeIf { it }))
            updateNeeded = null
            CardFillOutcome.Filled(filled)
        } catch (e: LifeError) {
            if (needsUpdate(e, currentView)) CardFillOutcome.NeedsUpdate else CardFillOutcome.Failed(e.reason)
        }
    }

    private fun refreshClipboardPreview() {
        val currentView = view ?: return
        if (clipboardRefresh?.isActive == true) return
        clipboardRefresh = scope.launch {
            try {
                val content = readClipboard(currentView)
                if (!isOver && view == currentView) clipboardPreview = content.summary
            } catch (e: CancellationException) {
                throw e
            } catch (_: LifeError) {
                // Best-effort preview refresh (Windows doesn't push frame 8); leave preview untouched on error.
            }
        }
    }

    private fun hear(heard: Heard) {
        if (isOver) return
        when (heard) {
            is Heard.Opened -> view = heard.view
            Heard.FillsCard -> canFillCard = true
            is Heard.Shown -> {
                // Drop stale inputs made on the previous display, but NEVER drop a button-up release.
                waiting.removeAll { it.kind != Input.Kind.Button || it.isDown == true }
                if (heard.screen.isPhoneScreen) pendingPhoneScreen = null
                screen = heard.screen
                isOutOfReach = false
                draw(heard)
                if (clipboardPreview == null) refreshClipboardPreview()
            }
            is Heard.Format -> draw(heard)
            is Heard.Picture -> {
                startupAttempt = 0
                if (!draw(heard)) asksWhole = true
                taken = heard.seq
                if (phase == Phase.Connecting && screen != null) phase = Phase.Live
                acknowledgeSoon()
            }
            is Heard.OutOfReach -> isOutOfReach = heard.isOut
            is Heard.Clipboard -> clipboardPreview = heard.preview
            is Heard.Notice -> {
                pendingPhoneScreen = null
                noticeCount++
                notice = Notice(noticeCount, heard.message)
            }
            is Heard.Ended -> {
                when {
                    // Only an expired access token after frames were drawn reopens automatically (B128).
                    heard.why == Ending.Expired && taken != null -> open()
                    // Transient capture startup glitch before the first frame: stay calmly in Connecting and retry.
                    heard.why == Ending.Failed && taken == null && startupAttempt < STARTUP_RETRIES -> {
                        scheduleStartupRetry()
                    }
                    else -> end(Phase.Ended(heard.why))
                }
            }
        }
    }

    private fun acknowledgeSoon() {
        if (ackSoon?.isActive == true) return
        ackSoon = scope.launch {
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
        retrySoon?.cancel()
        sending?.cancel()
        ackSoon?.cancel()
        clipboardRefresh?.cancel()
        reading = null
        retrySoon = null
        sending = null
        ackSoon = null
        clipboardRefresh = null
        view = null
        screen = null
        isOutOfReach = false
        canFillCard = false
        clipboardPreview = null
        notice = null
        updateNeeded = null
        batches = 0
        waiting.clear()
        askedDisplay = null
        askedPhoneScreen = null
        pendingPhoneScreen = null
        asksWhole = false
        taken = null
        acked = null
    }

    private fun nextBatch(): Batch? {
        val currentView = view ?: return null
        val hasAck = taken != acked
        if (waiting.isEmpty() && askedDisplay == null && askedPhoneScreen == null && !asksWhole && !hasAck) return null
        batches++
        val ack = if (hasAck) taken.also { acked = it } else null
        var display: Long? = null
        var showDisplay: Long? = null
        var phoneScreen: PhoneScreen? = null
        var inputs: List<Input>? = null
        when {
            askedPhoneScreen != null -> phoneScreen = askedPhoneScreen
            askedDisplay != null -> showDisplay = askedDisplay
            waiting.isNotEmpty() -> {
                display = screen?.display
                var count = 0
                var words = 0
                while (count < minOf(waiting.size, MOST_INPUTS) && words <= MOST_WORDS) {
                    words += waiting[count].text?.length ?: 0
                    count++
                }
                inputs = waiting.take(count)
                repeat(count) { waiting.removeFirst() }
            }
        }
        val refresh = asksWhole.takeIf { it }
        askedDisplay = null
        askedPhoneScreen = null
        asksWhole = false
        return Batch(
            view = currentView,
            batch = batches,
            ack = ack,
            display = display,
            showDisplay = showDisplay,
            phoneScreen = phoneScreen,
            refresh = refresh,
            inputs = inputs,
        )
    }

    private fun send() {
        if (sending?.isActive == true || view == null) return
        sending = scope.launch {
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
                    end(phaseAfter(e))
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
        const val STARTUP_RETRIES = 2
        const val MOST_INPUTS = 64
        const val LONGEST_TEXT = 2000
        const val MOST_WORDS = 4000
        const val MOST_WAITING = 1000
        const val DROPPED = "The connection to your computer dropped."
    }
}
