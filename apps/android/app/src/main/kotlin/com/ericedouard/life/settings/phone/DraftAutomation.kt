package com.ericedouard.life.settings.phone

import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.SettingsView

/** The computer's step that opens macOS's Automation settings. No setup read lists it, so nothing here ever says done. */
internal const val AUTOMATION_STEP = "permission:automation"

/**
 * From a draft macOS refused to send through this app (pure; the iPhone's `ComputerStepStage.allowing`). Only his next Send can
 * tell whether Life may use it. `hasOpened`: this page opened the settings there.
 */
internal fun AnswerResult.AutomationTarget.stage(
    view: SettingsView?, hasOpened: Boolean, isOutOfReach: Boolean, outOfReachReason: OutOfReachReason? = null,
): ComputerStepStage {
    val isLocked = view?.hostUnlock?.let { it.isLocked != false } == true
    val state = when {
        isOutOfReach -> FinishStage.State.NoAnswer
        !hasOpened -> FinishStage.State.Ask
        isLocked -> FinishStage.State.Locked
        else -> FinishStage.State.Open
    }
    val title = when (state) {
        FinishStage.State.NoAnswer -> "No answer"
        FinishStage.State.Locked -> "Unlock your computer there"
        FinishStage.State.Open -> "Finish at your computer"
        else -> "Allow Life to use $appName"
    }
    val lead = when (state) {
        FinishStage.State.NoAnswer ->
            if (outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
            else "Your computer may be asleep or offline. Wake it there, then try again."
        FinishStage.State.Locked -> "It is waiting behind the lock."
        FinishStage.State.Open -> "Automation is open there. Another window may cover it."
        else -> "Your computer didn’t let Life send through $appName."
    }
    val note = when (state) {
        FinishStage.State.Locked -> "After you unlock it"
        FinishStage.State.Open -> "Life can’t tell from here when it’s done"
        else -> null
    }
    val lines = listOf(
        FinishLine(
            if (hasOpened) "This phone asked your computer" else "This phone asks your computer",
            if (hasOpened) FinishLine.Mark.Done else if (state == FinishStage.State.Ask) FinishLine.Mark.Now else FinishLine.Mark.Next,
        ),
        FinishLine(
            "In Automation, turn on $appName under Life",
            if (state == FinishStage.State.Open) FinishLine.Mark.Now else FinishLine.Mark.Next, note = note,
        ),
        FinishLine("Tap Try again on your message", FinishLine.Mark.Next),
    )
    return ComputerStepStage(state, title, lead, lines, back = "Back to your message")
}
