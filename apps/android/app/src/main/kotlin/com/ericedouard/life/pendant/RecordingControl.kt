package com.ericedouard.life.pendant

import kotlinx.serialization.Serializable

/** Whether a Limitless Pendant records, as far as it said so itself. */
sealed interface RecordingState {
    data object Unknown : RecordingState
    data object Recording : RecordingState
    data object Paused : RecordingState

    /** He asked; it hasn't confirmed. */
    data class Asked(val toRecord: Boolean) : RecordingState

    /** It refused, or never confirmed: it may or may not have happened. */
    data class Failed(val toRecord: Boolean) : RecordingState
}

/** What the Pendant reports. Sources disagree on the rest. */
enum class RecordingReport { NotRecording, Recording, Listening, Unknown;
    companion object {
        fun of(state: Long) = when (state) { 0L -> NotRecording; 1L -> Recording; 2L -> Listening; else -> Unknown }
    }
}

/** The newest sign of its mode on its pages: on, or switched to idle. `at`: epoch ms. */
@Serializable
data class RecordingSign(val isOn: Boolean, val at: Long)

/**
 * The iPhone's `RecordingControl`. The Pendant reports NOT_RECORDING when it is paused, and also each time its sound
 * detector stops storing (`docs/voice/research/pendant-vad.md`). So that alone is never a pause: it is one only when he
 * asked for it here, a long press was just seen, or the newest sign of its mode says idle.
 */
class RecordingControl(
    initialBefore: RecordingSign? = null,
    private val onBeforeChanged: (RecordingSign?) -> Unit = {},
) {
    var state: RecordingState = RecordingState.Unknown
        private set

    /** Set when it stopped and nobody asked it to; read once. */
    var hasStoppedByItself = false
        get() = field.also { field = false }
        private set

    private var isToggled = false
    private var report: RecordingReport? = null

    /** Whether its recording is on, by the newest sign on this link; null until something says. */
    private var sign: RecordingSign? = null

    /** `sign` as the last link left it: what pages that say nothing fall back to. A long press out of reach is on its pages. */
    private var before: RecordingSign? = initialBefore

    /** What he asked and it hasn't confirmed. */
    val asked: Boolean? get() = (state as? RecordingState.Asked)?.toRecord

    /** He wants it to record, or to pause. False when it already does: nothing to send. */
    fun ask(toRecord: Boolean): Boolean {
        if (if (toRecord) state is RecordingState.Recording else state is RecordingState.Paused) return false
        state = RecordingState.Asked(toRecord)
        return true
    }

    /** It refused, or its time to confirm is over. */
    fun failed() {
        asked?.let { state = RecordingState.Failed(it) }
    }

    /** `isAnswer`: the reply to a status asked for after his command. Only that confirms it. */
    fun reported(value: RecordingReport, now: Long, isAnswer: Boolean) {
        report = value
        val isOn = value == RecordingReport.Recording || value == RecordingReport.Listening
        asked?.let { toRecord ->
            if (!isAnswer || value == RecordingReport.Unknown || isOn != toRecord) return
            note(RecordingSign(toRecord, now))
            state = if (toRecord) RecordingState.Recording else RecordingState.Paused
            return
        }
        val isDeliberate = isToggled
        isToggled = false
        if (isOn) note(RecordingSign(true, now)) else if (isDeliberate && value == RecordingReport.NotRecording) note(RecordingSign(false, now))
        interpret(isDeliberate)
    }

    /** What its pages say, once all of them came; null when they say nothing. */
    fun paged(newest: RecordingSign?) {
        if (newest != null) note(newest) else if (sign == null) before?.let(::note)
        if (asked == null) interpret(isDeliberate = false)
    }

    /** A 2 s hold of its button: it switched by itself. Its next report says to what; never reversed. */
    fun toggled() {
        isToggled = true
        if (asked != null) state = RecordingState.Unknown
    }

    /** A request that failed stays failed until it does what he asked, or he asks again. */
    fun linkLost() {
        if (state !is RecordingState.Failed) state = RecordingState.Unknown
        isToggled = false
        report = null
        before = sign ?: before
        onBeforeChanged(before)
        sign = null
    }

    private fun note(next: RecordingSign) {
        if ((sign?.at ?: Long.MIN_VALUE) <= next.at) {
            sign = next
            onBeforeChanged(next)
        }
    }

    private fun interpret(isDeliberate: Boolean) {
        val isOn = when (report ?: return) {
            RecordingReport.Recording, RecordingReport.Listening -> true
            RecordingReport.NotRecording -> sign?.isOn
            RecordingReport.Unknown -> null
        }
        val was = state
        if (was is RecordingState.Failed && !isDeliberate && isOn != was.toRecord) return
        state = when (isOn) { true -> RecordingState.Recording; false -> RecordingState.Paused; null -> RecordingState.Unknown }
        if (was is RecordingState.Recording && isOn == false && !isDeliberate) hasStoppedByItself = true
    }
}
