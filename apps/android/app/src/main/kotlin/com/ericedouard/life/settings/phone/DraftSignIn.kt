package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView

/**
 * The sign-in at the computer for the account a refused mail goes from, opened from its draft (the iPhone's `DraftSignIn`).
 * The computer's Google step speaks for all accounts together and may be an old read: only a change seen since this page
 * opened the window is a sign-in.
 */
internal data class DraftSignIn(
    val address: String,
    private val hasOpened: Boolean = false,
    /** The step needed him when a window opened and has not read done at a later opening, so reading it done is news. */
    private val canConfirm: Boolean = false,
) {
    /** The window opened there. `view`: read just before, null when that read failed. */
    fun opened(view: SettingsView?): DraftSignIn {
        val before = statusIn(view)
        // Opened again over a done read: that read is no news of this account any more.
        return copy(hasOpened = true, canConfirm = before.needsSignIn || (canConfirm && before != MacStep.Status.Done))
    }

    private fun statusIn(view: SettingsView?): MacStep.Status? {
        val status = view?.macStep("google")?.status
        return if (status == MacStep.Status.Done && view?.isStopped("google") == true) MacStep.Status.Broken else status
    }

    private val MacStep.Status?.needsSignIn get() = this == MacStep.Status.Needed || this == MacStep.Status.Broken

    /** Where it stands (pure). It never says this account is signed in: only his next Send can tell. */
    fun stage(view: SettingsView?, isOutOfReach: Boolean, outOfReachReason: OutOfReachReason? = null): ComputerStepStage {
        val status = statusIn(view)
        val isLocked = view?.hostUnlock?.let { it.isLocked != false } == true
        val isThere = status == MacStep.Status.Waiting || (hasOpened && !status.needsSignIn)
        val state = when {
            status == MacStep.Status.Done && canConfirm -> FinishStage.State.Done
            isOutOfReach -> FinishStage.State.NoAnswer
            isThere -> if (isLocked) FinishStage.State.Locked else FinishStage.State.Open
            else -> FinishStage.State.Ask
        }
        val title = when (state) {
            FinishStage.State.Done -> "Google works again"
            FinishStage.State.NoAnswer -> "No answer"
            FinishStage.State.Locked -> "Unlock your computer there"
            FinishStage.State.Open -> "Finish at your computer"
            else -> address
        }
        val lead = when (state) {
            FinishStage.State.Done -> "Your draft goes from $address. Nothing was sent: tap Try again on it."
            FinishStage.State.NoAnswer ->
                if (outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                else "Your computer may be asleep or offline. Wake it there, then try again."
            FinishStage.State.Locked -> "It is waiting behind the lock."
            FinishStage.State.Open -> "It is open there. Another window may cover it."
            else -> when {
                status == MacStep.Status.Done -> "Google shows as signed in there, but it refused this mail."
                status.needsSignIn -> "Google needs you to sign in there."
                else -> "Life couldn’t check Google on your computer."
            }
        }
        val note = when (state) {
            FinishStage.State.Locked -> "After you unlock it"
            FinishStage.State.Open -> when {
                canConfirm -> "This page updates by itself"
                status == MacStep.Status.Done -> "Google shows as signed in there, but Life can’t confirm this account"
                else -> "Life can’t tell from here when it’s done"
            }
            else -> null
        }
        val isAsked = hasOpened || isThere
        val lines = if (state == FinishStage.State.Done) emptyList() else listOf(
            FinishLine(
                if (isAsked) "This phone asked your computer" else "This phone asks your computer",
                if (isAsked) FinishLine.Mark.Done else if (state == FinishStage.State.Ask) FinishLine.Mark.Now else FinishLine.Mark.Next,
            ),
            FinishLine(
                "Sign in to $address", if (state == FinishStage.State.Open) FinishLine.Mark.Now else FinishLine.Mark.Next, note = note,
            ),
            FinishLine("Tap Try again on your draft", FinishLine.Mark.Next),
        )
        return ComputerStepStage(state, title, lead, lines, back = "Back to the draft")
    }
}
