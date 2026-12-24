package com.ericedouard.life.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.App

/** One thing the phone asks for at setup. A feature adds its own: a class in its package, listed in `App.setup`. */
interface SetupStep {
    /** Its name among what is kept (`SetupRecord`), the iPhone's `PhoneAccess`: never renamed. */
    val id: String
    val title: String

    /** What it gives him, true of this app today. */
    val lead: String

    /** What leaving it says. */
    val notNow: String get() = "Not now"

    /** Whether the phone has it now. */
    fun isDone(app: App): Boolean

    /** What leaving it undoes, before setup goes on. */
    @Composable fun onLeave(app: App): () -> Unit = {}

    /** What it is for, its choices, and the button that asks. `leave` goes on without it. */
    @Composable fun Content(app: App, leave: () -> Unit)
}

/** What setup shows: a step, or its end. */
sealed interface SetupStage {
    data class Asking(val step: SetupStep) : SetupStage
    data object AllSet : SetupStage
}

/**
 * The phone's setup: which steps are left, and the flow through them. The steps are listed as it opens, so a permission
 * granted meanwhile never moves the ones he has yet to see; one that has something to ask only now joins them. `isDone` is read again by `refresh`, as he comes back to the app.
 */
class Setup(
    private val steps: List<SetupStep>,
    private val load: () -> SetupRecord,
    private val save: (SetupRecord) -> Unit,
    private val isDone: (SetupStep) -> Boolean,
) {
    private var kept by mutableStateOf(load())
    var record: SetupRecord
        get() = kept
        private set(value) {
            if (value == kept) return
            kept = value
            save(value)
        }

    private var done by mutableStateOf(emptySet<String>())

    /** The steps the open flow asks, in order. */
    var asked by mutableStateOf(emptyList<SetupStep>())
        private set

    /** What he went through, the stage on screen last: back returns through it. */
    val stages = mutableStateListOf<SetupStage>()

    init {
        refresh()
        if (record.isOpen) start()
    }

    /** Still to do, and not told to stop asking: Settings' "Set up your phone". */
    val left: List<SetupStep> get() = steps.filter { it.id !in done && it.id !in record.dismissed }

    fun has(step: SetupStep) = step.id in done

    fun refresh() {
        done = steps.filter(isDone).map { it.id }.toSet()
        // A step may have something to ask only once another is done.
        if (record.isOpen) asked = steps.filter { it in asked || (it in left && it.id !in record.later) }
    }

    /** Paired: the first time, setup opens. */
    fun begin() {
        if (record.isBegun) return
        record = record.begun()
        refresh()
        start()
    }

    /** Paired before this app had setup: what is missing waits in Settings, and nothing covers what he opened. */
    fun beginClosed() {
        if (!record.isBegun) record = record.copy(isBegun = true)
    }

    /** His tap on "Set up your phone": what is left, asked again. Already open, a pairing link stands before it: it goes on after. */
    fun reopen() {
        if (record.isOpen) return
        record = record.copy(isOpen = true, isAgain = true, later = emptySet())
        start()
    }

    /** Stopped halfway, what he already said "Not now" to waits in Settings. */
    private fun start() {
        asked = left.filter { it.id !in record.later }
        show(null)
    }

    /** The stage after `step`, or the first. Nothing leads back from the end. */
    private fun show(step: SetupStep?) {
        val next = asked.getOrNull(if (step == null) 0 else asked.indexOf(step) + 1)
        if (step == null || next == null) stages.clear()
        stages += next?.let(SetupStage::Asking) ?: SetupStage.AllSet
    }

    /** On from `step`; late or twice (a tap during the move), it does nothing. */
    fun goOn(step: SetupStep) {
        if (stages.lastOrNull() == SetupStage.Asking(step)) show(step)
    }

    /** "Not now" on `step`. */
    fun leave(step: SetupStep) {
        if (stages.lastOrNull() != SetupStage.Asking(step)) return
        record = record.left(step.id)
        show(step)
    }

    fun back() {
        if (stages.size > 1) stages.removeAt(stages.lastIndex)
    }

    fun close() {
        record = record.copy(isOpen = false)
    }

    /** Something he asked for is behind it: reopened, setup makes way; the first one is finished first. */
    fun makeWay() {
        if (record.isAgain) close()
    }

    /** Whether he has no pendant, said here or read from Life. */
    fun setNoPendant(hasNone: Boolean) {
        record = record.withNoPendant(hasNone)
        // Life said so after setup opened: one he has not come to yet is not asked.
        asked = asked.filter { it.id !in record.dismissed || SetupStage.Asking(it) in stages }
    }

    /** The setup interview answered, or left: his first words in the thread end it, shown or not. */
    fun finishInterview() {
        record = record.copy(isInterviewDone = true)
    }
}
