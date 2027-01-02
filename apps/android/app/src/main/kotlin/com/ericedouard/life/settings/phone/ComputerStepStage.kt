package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.OutOfReachReason

import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsView

/** What a computer step gives him, and what he does there, in words a person would use (the iPhone's `ComputerStepWords`). */
internal object ComputerStepWords {
    private data class Words(val gain: String, val there: String)

    private val known = mapOf(
        "ai" to Words("Life starts to remember.", "Choose your AI and sign in"),
        "agents" to Words("Agents can work for you.", "Sign in to an AI account"),
        "transcription" to Words("Life understands more languages.", "Choose your languages"),
        "google" to Words("Life reads your mail, calendar, tasks and contacts.", "Sign in to Google"),
        "pair" to Words("Claude or ChatGPT can use your memory.", "Use the code it shows in your app"),
        "reach" to Words("Life answers when you are away from home.", "Choose your web address"),
        "computer_screen" to Words("See your computer here, and use it.", "Allow Life when your computer asks"),
        "unlock" to Words("Unlock your computer from here.", "Allow Life in Login Items and Accessibility"),
        "power" to Words("Keep your computer awake.", "Choose when it stays awake"),
        "backup" to Words("Your memory survives a broken computer.", "Choose where the copy goes"),
        "permission:full_disk_access" to Words("Life can read protected data on your computer for the sources you choose.", "Turn on Life under Full Disk Access"),
        "permission:accessibility" to Words("You can use your computer from here.", "Turn on Life under Accessibility"),
        "permission:calendars" to Words("Life knows your day.", "Allow Life to read your calendars"),
        "permission:contacts" to Words("You see names, not numbers.", "Allow Life to read your contacts"),
        "permission:photos" to Words("You find photos by what they show.", "Allow Life to read your photos"),
        "permission:reminders" to Words("Life keeps up with your reminders.", "Allow Life to read your reminders"),
        "permission:screen_recording" to Words("See your computer’s screen here.", "Turn on Life under Screen Recording"),
    )

    data class Again(val title: String, val lead: String, val done: String)

    /** What to say when it worked before: never as a first setup. */
    fun again(step: MacStep?, ai: String?): Again = when (step?.id) {
        "ai" -> Again("Sign in to ${ai ?: "your AI"} again", "Until then, nothing new is added to your memory.", "Life is learning again")
        "permission:full_disk_access" -> Again(
            "Allow Full Disk Access again", "Until then, Life can’t read messages, notes and mail there.", "Life can read again",
        )
        else -> {
            val label = step?.label ?: "This step"
            Again(label, "It worked before, then stopped. Set it up again there.", "${step?.label ?: "It"} works again")
        }
    }

    fun gain(step: MacStep): String {
        known[step.id]?.let { return it.gain }
        if (step.id.startsWith("network:")) return "Life reads these chats."
        return step.caption?.let { if (it.endsWith(".")) it else "$it." } ?: step.label
    }

    fun there(id: String): String =
        known[id]?.there ?: if (id.startsWith("network:")) "Finish its setup in Life" else "Finish it in Life’s window"
}

/** A computer step that has no stage of its own (`FinishStage`): the same states, in the same words (the iPhone's `ComputerStepStage`). */
data class ComputerStepStage(
    val state: FinishStage.State,
    val title: String,
    val lead: String,
    val lines: List<FinishLine>,
    /** The way back to what sent him here, in every state so nothing takes its place (`DraftSignIn`). */
    val back: String? = null,
) {
    /** Null: there is nothing to tap. */
    fun button(isOpening: Boolean): String? = when (state) {
        FinishStage.State.Unknown -> null
        // The way back closes the page, so this control stays what it was.
        FinishStage.State.Done, FinishStage.State.LeftOff ->
            if (back == null) "Done" else if (isOpening) "Opening it there" else "Open it again"
        FinishStage.State.NoAnswer -> if (isOpening) "Trying" else "Try again"
        FinishStage.State.Open, FinishStage.State.Locked -> if (isOpening) "Opening it there" else "Open it again"
        FinishStage.State.Ask -> if (isOpening) "Opening it there" else "Open it on my computer"
    }

    companion object {
        /** Where `id` stands from what Life read (pure). */
        fun of(
            id: String, view: SettingsView?, isRepair: Boolean = false,
            didNotHold: Boolean = false, isOutOfReach: Boolean,
            outOfReachReason: OutOfReachReason? = null,
            /** It may read done, and he asks to do it again (Google, for one account). */
            asksAgain: Boolean = false,
        ): ComputerStepStage {
            val step = view?.macStep(id)
            val isNetwork = id.startsWith("network:")
            val isLocked = view?.hostUnlock?.let { it.isLocked != false } == true
            val state = when {
                step?.status == MacStep.Status.Done && view.isStopped(id).not() && !asksAgain -> FinishStage.State.Done
                isOutOfReach -> FinishStage.State.NoAnswer
                step?.status == MacStep.Status.Waiting -> if (isLocked) FinishStage.State.Locked else FinishStage.State.Open
                step?.status in setOf(MacStep.Status.Needed, MacStep.Status.Broken, MacStep.Status.Done) -> FinishStage.State.Ask
                step == null && view != null && isNetwork -> FinishStage.State.Done
                else -> FinishStage.State.Unknown
            }
            val again = if (isRepair || step?.status == MacStep.Status.Broken) {
                ComputerStepWords.again(step, view?.aiOverview?.memory?.configuredProvider)
            } else null
            val name = again?.title ?: step?.label ?: "This step"
            val title = when (state) {
                FinishStage.State.Open -> "Finish at your computer"
                FinishStage.State.Locked -> "Unlock your computer there"
                FinishStage.State.NoAnswer -> "No answer"
                FinishStage.State.Done -> again?.done ?: "Done"
                FinishStage.State.Ask, FinishStage.State.Unknown, FinishStage.State.LeftOff -> name
            }
            val lead = when (state) {
                FinishStage.State.Open -> "It is open there. Another window may cover it."
                FinishStage.State.Locked -> "It is waiting behind the lock."
                FinishStage.State.NoAnswer ->
                    if (outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                    else "Your computer may be asleep or offline. Wake it there, then try again."
                FinishStage.State.Done ->
                    if (isNetwork) "Now sign in under Messaging networks, here."
                    else step?.let(ComputerStepWords::gain) ?: ComputerStepWords.gain(
                        MacStep(id, id, section = "host", canOpen = false),
                    ).takeIf { id in setOf("ai", "agents", "transcription", "google", "pair", "reach", "computer_screen", "unlock", "power", "backup") || id.startsWith("permission:") }.orEmpty()
                FinishStage.State.Unknown -> "Life couldn’t read this from your computer."
                FinishStage.State.Ask, FinishStage.State.LeftOff ->
                    (if (didNotHold) SettingsAlert.DID_NOT_HOLD else "") + (again?.lead ?: step?.let(ComputerStepWords::gain).orEmpty())
            }
            val isAsked = state == FinishStage.State.Open || state == FinishStage.State.Locked
            val lines = if (state == FinishStage.State.Unknown || state == FinishStage.State.Done) emptyList() else listOf(
                FinishLine(
                    if (isAsked) "This phone asked your computer" else "This phone asks your computer",
                    if (isAsked) FinishLine.Mark.Done else if (state == FinishStage.State.Ask) FinishLine.Mark.Now else FinishLine.Mark.Next,
                ),
                FinishLine(
                    ComputerStepWords.there(id),
                    if (state == FinishStage.State.Open) FinishLine.Mark.Now else FinishLine.Mark.Next,
                    note = when (state) {
                        FinishStage.State.Open -> "This page updates by itself"
                        FinishStage.State.Locked -> "After you unlock it"
                        else -> null
                    },
                ),
            )
            return ComputerStepStage(state, title, lead, lines)
        }
    }
}
