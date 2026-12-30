package com.ericedouard.life.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.App
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.settings.phone.PhoneReport
import com.ericedouard.life.settings.phone.RecordingPrivacyChoice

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

/** Stage currently displayed by the Day setup walk, held on `Setup` so chat sign-in returns cleanly. */
sealed interface DayStage {
    data object Intro : DayStage
    data class Moment(val page: SetupPage) : DayStage
    data object Finale : DayStage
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
    private val loadCursor: () -> SetupWalkCursor = { SetupWalkCursor() },
    private val saveCursor: (SetupWalkCursor) -> Unit = {},
    private val nowMillis: () -> Long = System::currentTimeMillis,
    private val usagePeriod: () -> DiagnosticConsent.Period? = { null },
    private val reportProgress: (PhoneReport) -> Unit = {},
) {
    private var kept by mutableStateOf(load())
    var record: SetupRecord
        get() = kept
        private set(value) {
            if (value == kept) return
            kept = value
            save(value)
        }

    private var keptCursor by mutableStateOf(loadCursor())
    var walkCursor: SetupWalkCursor
        get() = keptCursor
        private set(value) {
            if (value == keptCursor) return
            keptCursor = value
            saveCursor(value)
        }

    private var done by mutableStateOf(emptySet<String>())
    private var shown: Pair<DiagnosticConsent.Period, Long>? = null

    private fun emitStep(outcome: String, stepId: String) {
        val period = usagePeriod()
        if (shown?.first !== period) shown = null
        if (period == null) return
        val now = nowMillis()
        if (outcome == "shown") shown = period to now
        val seconds = (now - (shown?.second ?: now)).coerceAtLeast(0L) / 1000.0
        PhoneReport.step(outcome, stepId, seconds)?.let(reportProgress)
    }

    /** The steps the open flow asks, in order. */
    var asked by mutableStateOf(emptyList<SetupStep>())
        private set

    /** What he went through, the stage on screen last: back returns through it. */
    val stages = mutableStateListOf<SetupStage>()

    /** Pages he left for later in the current Day walk. */
    val laterSetupPages: Set<SetupPage> get() = walkCursor.laterPages.mapNotNull(SetupPage::of).toSet()

    /** Last page shown in the Day walk, for resuming after a close. */
    val resumePage: SetupPage? get() = SetupPage.of(walkCursor.page)

    /** Temporarily set aside when the computer didn't answer; setup comes back next launch. */
    var isPutOff by mutableStateOf(false)

    /** True while setup is open and not deferred to the next launch. */
    val isShowing: Boolean get() = record.isOpen && !isPutOff

    /** Day walk navigation state, kept on `Setup` so returning from pushed sign-in screens preserves progress. */
    var dayStage by mutableStateOf<DayStage>(DayStage.Intro)
    val dayVisited = mutableStateListOf<SetupPage>()
    var isFromDay by mutableStateOf(false)
    var hasPlayedDay by mutableStateOf(false)
    var hasStartedDay by mutableStateOf(false)
    /** What he saved on the recording privacy page, so going back to it shows that and not the first suggestion. */
    var recordingPrivacyAnswer by mutableStateOf<RecordingPrivacyChoice?>(null)

    /** True when the owner asked from Settings to answer the setup interview under earlier thread words (B39). */
    var isInterviewAsked by mutableStateOf(false)
        private set

    private fun resetDayUi() {
        dayStage = DayStage.Intro
        dayVisited.clear()
        isFromDay = false
        hasPlayedDay = false
        hasStartedDay = false
        recordingPrivacyAnswer = null
    }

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

    /** Paired: the first time (or a different computer), setup opens. */
    fun begin(on: String? = null) {
        val next = record.begun(on)
        val switched = next.computer != record.computer && record.computer != null && on != null
        if (switched) {
            resetDayUi()
            walkCursor = SetupWalkCursor()
        }
        if (next == record && !switched) return
        isPutOff = false
        record = next
        refresh()
        if (record.isOpen) start()
    }

    /** Remembers where the Day walk stands so leaving resumes there. */
    fun stands(page: SetupPage?) {
        val changed = walkCursor.page != page?.id
        walkCursor = walkCursor.copy(page = page?.id)
        if (changed && page != null) emitStep("shown", page.id)
    }

    /** Defers a Day walk page for later; it stays available on the finale. */
    fun leavePage(page: SetupPage) {
        emitStep("skipped", page.id)
        val updated = walkCursor.laterPages.filter { it != page.id } + page.id
        walkCursor = walkCursor.copy(laterPages = updated)
    }

    /** Clears pairing-bound walk cursor & in-memory session state on unpair/re-pair. */
    fun resetWalk() {
        isPutOff = false
        isInterviewAsked = false
        shown = null
        resetDayUi()
        walkCursor = SetupWalkCursor()
    }

    /** Marks the Day walk complete and closes setup. */
    fun completeFlow() {
        emitStep("done", "all_set")
        isPutOff = false
        shown = null
        resetDayUi()
        walkCursor = SetupWalkCursor()
        record = record.copy(isOpen = false, hasCompletedFlow = true)
    }

    /** Paired before this app had setup: what is missing waits in Settings, and nothing covers what he opened. */
    fun beginClosed() {
        if (!record.isBegun) record = record.copy(isBegun = true)
    }

    /** His tap on "Set up your phone": clears `isPutOff` if deferred, or opens what is left. */
    fun reopen() {
        if (isShowing) return
        isPutOff = false
        resetDayUi()
        walkCursor = SetupWalkCursor()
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
        emitStep("shown", next?.id ?: "all_set")
    }

    /** On from `step`; late or twice (a tap during the move), it does nothing. */
    fun goOn(step: SetupStep) {
        if (stages.lastOrNull() == SetupStage.Asking(step)) {
            emitStep("done", step.id)
            show(step)
        }
    }

    /** "Not now" on `step`. */
    fun leave(step: SetupStep) {
        if (stages.lastOrNull() != SetupStage.Asking(step)) return
        emitStep("skipped", step.id)
        record = record.left(step.id)
        show(step)
    }

    fun back() {
        if (stages.size > 1) stages.removeAt(stages.lastIndex)
    }

    fun close() {
        resetDayUi()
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

    /** Re-opens the setup interview under earlier thread words when asked from Settings (B39). */
    fun askInterview() {
        isInterviewAsked = true
        record = record.copy(isInterviewDone = false)
    }

    /** The setup interview answered, or left: his first words in the thread end it, shown or not. */
    fun finishInterview() {
        isInterviewAsked = false
        record = record.copy(isInterviewDone = true)
    }
}
