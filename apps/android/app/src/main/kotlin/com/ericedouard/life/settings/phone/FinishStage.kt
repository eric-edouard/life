package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.OutOfReachReason

import com.ericedouard.life.update.HostUpdate
import com.ericedouard.life.settings.privacy.BACKUP
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn

/** What the computer runs, when it said so (the iPhone's `ComputerSystem`). */
enum class ComputerSystem {
    Mac, Windows, Unknown;

    companion object {
        fun of(platform: HostUpdate.Platform?): ComputerSystem = when (platform) {
            HostUpdate.Platform.Mac -> Mac
            HostUpdate.Platform.Windows -> Windows
            null -> Unknown
        }
    }
}

/** What only his computer can finish, as the step it opens there (the iPhone's `FinishStep`). */
enum class FinishStep(val id: String, val setting: String) {
    NeverSleep("power", SettingsMap.NEVER_SLEEP),
    Backup("backup", BACKUP),
    Screen("computer_screen", SettingsMap.SCREEN_ON_PHONE);

    companion object {
        fun of(id: String): FinishStep? = entries.firstOrNull { it.id == id }
    }
}

/** What his screen is for, in the order the Mac asks: its window is about the first one that is on, else the first one of all
 * (the iPhone's `ScreenUse`). */
enum class ScreenUse(private val setting: String) {
    Find(SettingsMap.REMEMBERS_SCREEN), Phone(SettingsMap.SCREEN_ON_PHONE);

    companion object {
        fun of(view: SettingsView?): ScreenUse = entries.firstOrNull { view?.setting(it.setting)?.value?.isOn == true } ?: Find
    }
}

/** The Life window that opens at the computer, in that computer's own words (the iPhone's `FinishWindow`). */
data class FinishWindow(val title: String, val button: String, val tab: String? = null) {
    companion object {
        /** Null where none opens for `step`. */
        fun of(step: FinishStep, isRepair: Boolean, system: ComputerSystem, use: ScreenUse = ScreenUse.Phone): FinishWindow? =
            if (system == ComputerSystem.Windows) onWindows(step, isRepair, use) else onMac(step, isRepair, use)

        private fun onMac(step: FinishStep, isRepair: Boolean, use: ScreenUse): FinishWindow = when (step) {
            FinishStep.NeverSleep -> FinishWindow("When should your computer stay awake?", "Save")
            FinishStep.Backup ->
                if (isRepair) FinishWindow("Life already keeps a copy", "Continue")
                else FinishWindow("Where should Life keep a copy?", "Back up here")
            FinishStep.Screen -> when (use) {
                ScreenUse.Find -> FinishWindow("Find anything you saw", "Turn it on")
                ScreenUse.Phone -> FinishWindow("Use this computer from your phone", "Turn it on")
            }
        }

        /** Windows asks for nothing to stay awake or to show its screen: only a backup waits there, or the text reading that
         * remembering the screen needs. Its page names the language ("Add French"), which the phone isn't told. */
        private fun onWindows(step: FinishStep, isRepair: Boolean, use: ScreenUse): FinishWindow? {
            val tab = "Set up Life"
            return when (step) {
                FinishStep.NeverSleep -> null
                FinishStep.Backup ->
                    if (isRepair) FinishWindow("Life already keeps a copy", "Continue", tab)
                    else FinishWindow("Where should Life keep a copy?", "Back up here", tab)
                FinishStep.Screen -> when (use) {
                    ScreenUse.Find -> FinishWindow("Find anything you saw", "Add your language", tab)
                    ScreenUse.Phone -> null
                }
            }
        }
    }
}

/** One line of a setup's steps: what happens, and how far it is (the iPhone's `FinishLine`). */
data class FinishLine(val words: String, val mark: Mark, val note: String? = null) {
    enum class Mark { Done, Now, Next, Stopped }
}

/** "Finish at your computer": what the phone can say while a Life window waits there (the iPhone's `FinishStage`). */
data class FinishStage(
    val step: FinishStep,
    val state: State,
    val hasAsked: Boolean = false,
    val isRepair: Boolean = false,
    val reason: String? = null,
    val didNotHold: Boolean = false,
    val system: ComputerSystem = ComputerSystem.Unknown,
    /** What the screen's window there is about. */
    val use: ScreenUse = ScreenUse.Phone,
    val outOfReachReason: OutOfReachReason? = null,
) {
    enum class State {
        Unknown, Ask, Open, Locked, NoAnswer, Done, LeftOff;

        /** Something can still change there by itself, so it is read again. */
        val isWaiting: Boolean get() = this == Open || this == Locked || this == NoAnswer
    }

    val window: FinishWindow? get() = FinishWindow.of(step, isRepair, system, use)

    val title: String
        get() = when (state) {
            State.Open -> "Finish at your computer"
            State.Locked -> "Unlock your computer there"
            State.NoAnswer -> "No answer"
            State.Done -> when (step) {
                FinishStep.NeverSleep -> "Keep awake is on"
                FinishStep.Backup -> "Backup is on"
                FinishStep.Screen -> "Your screen is here"
            }
            State.LeftOff -> if (step == FinishStep.Screen) "Nothing left to do there" else "It can sleep as usual"
            State.Unknown, State.Ask -> when (step) {
                FinishStep.NeverSleep -> "Computer sleep"
                FinishStep.Backup -> if (isRepair) "Fix backup" else "Set up backup"
                FinishStep.Screen -> when {
                    use == ScreenUse.Phone -> "See your computer here"
                    system == ComputerSystem.Windows -> "Add text reading"
                    else -> "Allow Screen Recording"
                }
            }
        }

    val lead: String
        get() = when (state) {
            State.Unknown -> "Life couldn’t read this from your computer."
            State.Open -> when {
                reason != null -> reason
                system == ComputerSystem.Windows -> "Look for this Life page in your browser there. Another window may cover it."
                else -> "Look for this Life window. Another window may cover it."
            }
            State.Locked -> "Life’s window is waiting behind the lock."
            State.NoAnswer ->
                if (outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                else "Your computer may be asleep or offline. Wake it there, then open the window again."
            State.Done -> when (step) {
                FinishStep.NeverSleep -> "Check Computer sleep for your current settings."
                FinishStep.Backup -> "An encrypted copy is made every night. Save the recovery key your computer shows."
                FinishStep.Screen -> "Tap the picture to click and type from your phone."
            }
            State.LeftOff ->
                if (step == FinishStep.Screen) "Life needs nothing more from your computer." else "Life pauses while it sleeps."
            State.Ask -> if (didNotHold) SettingsAlert.DID_NOT_HOLD + asks else asks
        }

    private val asks: String
        get() = when (step) {
            FinishStep.NeverSleep -> "Choose when your computer should stay awake."
            FinishStep.Backup ->
                if (isRepair) reason ?: "Nothing new is copied. A full or unplugged drive stops it."
                else "If your computer breaks, your memory is still safe."
            FinishStep.Screen ->
                if (use == ScreenUse.Phone) "Its screen on this page, to look at and to use."
                else if (system == ComputerSystem.Windows) "Windows can’t read text in your language yet."
                else "Life sees nothing of its screen until you allow it there."
        }

    val lines: List<FinishLine>
        get() {
            if (state in setOf(State.Unknown, State.Done, State.LeftOff)) return emptyList()
            val isFirstDone = hasAsked || state == State.Open || state == State.Locked
            val now: Int? = when (state) {
                State.Open -> 1
                State.Ask -> if (isFirstDone) 1 else 0
                else -> null
            }
            val currentOrFirst = now ?: if (isFirstDone) 1 else 0
            fun mark(line: Int): FinishLine.Mark =
                when {
                    line == now -> FinishLine.Mark.Now
                    line < currentOrFirst -> FinishLine.Mark.Done
                    else -> FinishLine.Mark.Next
                }
            val press = when (state) {
                State.Open -> "This page updates by itself"
                State.Locked -> "After you unlock it"
                else -> null
            }
            val first = FinishLine(if (isFirstDone) "This phone asked your computer" else "This phone asks your computer", mark(0))
            val second = FinishLine(
                if (isRepair) (if (reason == null) "Check the drive or folder it copies to" else "Fix it there") else pressed,
                mark(1), note = press,
            )
            return if (isRepair) listOf(first, second) else listOf(first, second, FinishLine(atTheEnd, mark(2)))
        }

    /** Null: there is nothing to tap. */
    fun button(isOpening: Boolean): String? = when (state) {
        State.Unknown -> null
        State.Done, State.LeftOff -> "Done"
        State.Open, State.Locked, State.NoAnswer -> if (isOpening) "Opening it there" else "Open the window again"
        State.Ask -> when {
            isOpening -> "Opening it there"
            hasAsked -> "Open the window again"
            else -> "Open it on my computer"
        }
    }

    /** The next thing to do is at the computer: the button here only asks again. */
    val isTheirs: Boolean get() = state == State.Open || state == State.Locked || (state == State.Ask && hasAsked)

    private val pressed: String get() = if (step == FinishStep.Backup) "Choose where the copy goes" else "Press the button in this window"

    private val atTheEnd: String
        get() = when (step) {
            FinishStep.NeverSleep -> "Approve on your computer if asked"
            FinishStep.Backup -> "Save the recovery key it shows"
            FinishStep.Screen ->
                if (system == ComputerSystem.Windows && use == ScreenUse.Find) "Confirm in Windows if asked"
                else "Allow Life when your computer asks"
        }

    companion object {
        /** Where `step` stands from what Life read, and whether this phone just asked for its window (pure). */
        fun of(
            step: FinishStep, view: SettingsView?, isOutOfReach: Boolean,
            hasJustAsked: Boolean = false, didNotHold: Boolean = false, system: ComputerSystem = ComputerSystem.Unknown,
            outOfReachReason: OutOfReachReason? = null,
        ): FinishStage {
            val status = view?.macStep(step.id)?.status
            val isOn = view?.setting(step.setting)?.takeIf { !it.isUnavailable }?.value?.isOn
            val isStopped = view?.isStopped(step.id) == true
            val isRepair = step == FinishStep.Backup && isOn == true
            val offersLid = step == FinishStep.NeverSleep && view?.hostPower?.offersClosedLid == true
            val isDone = status == MacStep.Status.Done && isOn == true && !isStopped && !offersLid
            val isOpen = status == MacStep.Status.Waiting
            val isLocked = view?.hostUnlock?.let { it.isLocked != false } == true
            val state = when {
                isDone -> State.Done
                isOn == false && (step == FinishStep.NeverSleep || (step == FinishStep.Screen && status == MacStep.Status.Done)) -> State.LeftOff
                isOutOfReach -> State.NoAnswer
                isOpen -> if (isLocked) State.Locked else State.Open
                status == null || status == MacStep.Status.Unknown -> State.Unknown
                else -> State.Ask
            }
            return FinishStage(
                step = step, state = state, hasAsked = isOpen || hasJustAsked, isRepair = isRepair,
                reason = if (isRepair) view?.setupStepAt(step.id)?.reason else null,
                didNotHold = didNotHold, system = system, use = ScreenUse.of(view),
                outOfReachReason = outOfReachReason,
            )
        }
    }
}
