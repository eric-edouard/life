package com.ericedouard.life.unlock

import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.signin.PhoneBiometry
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * What this phone remembers about Unlock for one computer, never the password itself (that lives in `MacPassword`).
 * Mirrors `UnlockMemory.swift`.
 */
@Serializable
data class UnlockMemory(
    val hasPassword: Boolean = false,
    /** Saved and never yet unlocked with: a typo is still possible. */
    val isUntried: Boolean = false,
    val again: Again? = null,
    /** The red card: his password may still be typed on the computer. */
    val isLeftTyped: Boolean = false,
) {
    /** Why the password has to be typed again. */
    @Serializable
    enum class Again {
        @SerialName("wrong") Wrong,
        @SerialName("biometry-changed") BiometryChanged,
    }

    fun saved(): UnlockMemory = copy(hasPassword = true, isUntried = true, again = null)

    fun forgot(why: Again?): UnlockMemory = copy(hasPassword = false, isUntried = false, again = why)

    fun took(result: UnlockResult): UnlockMemory {
        var next = this
        if (result.clearsLeftTyped) next = next.copy(isLeftTyped = false)
        if (result.shows == UnlockResult.Shows.Trouble(UnlockTrouble.LeftTyped)) next = next.copy(isLeftTyped = true)
        if (result.shows == UnlockResult.Shows.Unlocked) next = next.copy(isUntried = false)
        if (result.forgets) next = next.forgot(if (result.shows == UnlockResult.Shows.Off) null else Again.Wrong)
        return next
    }
}

/**
 * What one try at unlocking his computer leaves (`UnlockResult.swift`): what he sees, and whether the kept password goes.
 */
data class UnlockResult(
    val shows: Shows,
    /** The kept password goes only after a try macOS counted as failed, or with the switch read as off. */
    val forgets: Boolean = false,
    /** The field was seen empty, or the computer reads open: the red card goes. */
    val clearsLeftTyped: Boolean = false,
) {
    sealed interface Shows {
        data object Unlocked : Shows
        data object StillUnlocking : Shows
        data class Trouble(val trouble: UnlockTrouble) : Shows
        data object AllowTyping : Shows
        data object Off : Shows
    }

    companion object {
        val outOfReach = UnlockResult(Shows.Trouble(UnlockTrouble.OutOfReach))

        /** After the sealed password left this phone. Null answer is unsure: kept and never sent again. */
        fun ofFinish(answer: UnlockFinishAnswer?): UnlockResult {
            if (answer == null) return UnlockResult(Shows.Trouble(UnlockTrouble.Unsure))
            val isCleared = answer.cleared == true
            return when (answer.outcome) {
                "unlocked" -> UnlockResult(Shows.Unlocked, clearsLeftTyped = true)
                "wrong" -> UnlockResult(Shows.Trouble(UnlockTrouble.Wrong), forgets = true, clearsLeftTyped = isCleared)
                "not-cleared" -> UnlockResult(Shows.Trouble(UnlockTrouble.LeftTyped), forgets = answer.why == "wrong")
                "refused" -> ofRefusal(answer.why, isCleared = isCleared)
                else -> UnlockResult(Shows.Trouble(UnlockTrouble.Unsure), clearsLeftTyped = isCleared)
            }
        }

        /** The computer typed nothing, or said why before any password left this phone. */
        fun ofRefusal(why: String?, isCleared: Boolean = false): UnlockResult {
            val shows: Shows = when (why) {
                "not-locked" -> Shows.Trouble(UnlockTrouble.AlreadyOpen)
                "other-user" -> Shows.Trouble(UnlockTrouble.AnotherUser)
                "field-disabled" -> Shows.Trouble(UnlockTrouble.MustWait)
                "no-field" -> Shows.Trouble(UnlockTrouble.NoField)
                "no-accessibility", "no-post-access" -> Shows.AllowTyping
                "busy" -> Shows.StillUnlocking
                "off" -> Shows.Off
                else -> Shows.Trouble(UnlockTrouble.Unsure)
            }
            return UnlockResult(shows, forgets = shows == Shows.Off, clearsLeftTyped = isCleared || why == "not-locked")
        }
    }
}

/** What went wrong on an unlock try, in direct words (`UnlockTrouble` in `UnlockResult.swift`). */
enum class UnlockTrouble {
    Wrong, Unsure, NoField, AnotherUser, MustWait, LeftTyped, AlreadyOpen, OutOfReach, BiometryChanged, NoBiometry;

    enum class Way { TypeAgain, TryAgain, Done, SeeWhatToCheck }

    fun title(biometry: PhoneBiometry): String = when (this) {
        Wrong -> "That password didn’t work"
        Unsure -> "No clear answer"
        NoField -> "No password field there"
        AnotherUser -> "Another user is on the screen"
        MustWait -> "Too many wrong tries"
        LeftTyped -> "Your password may still be typed there"
        AlreadyOpen -> "Already unlocked"
        OutOfReach -> "Can’t reach your computer"
        BiometryChanged -> "${biometry.name.replaceFirstChar { it.uppercase() }} changed"
        NoBiometry -> "Needs ${biometry.name}"
    }

    fun detail(biometry: PhoneBiometry): String = when (this) {
        Wrong -> "This phone forgot it, so it won’t be typed again."
        Unsure -> "Your computer may still be locked. This phone kept the password."
        NoField -> "Life couldn’t find where to type, so it typed nothing."
        AnotherUser -> "Switch to yours at the computer, then try again."
        MustWait -> "Your computer makes everyone wait. Try again a little later."
        LeftTyped -> "Someone at your computer could press Return and open it. Trying again clears it first."
        AlreadyOpen -> "It was open before Life typed anything."
        OutOfReach -> "Nothing was typed."
        BiometryChanged -> "So this phone forgot the password, to keep it safe."
        NoBiometry -> biometry.help
    }

    val way: Way
        get() = when (this) {
            Wrong, BiometryChanged -> Way.TypeAgain
            Unsure, NoField, AnotherUser, LeftTyped -> Way.TryAgain
            MustWait, AlreadyOpen, NoBiometry -> Way.Done
            OutOfReach -> Way.SeeWhatToCheck
        }

    val button: String
        get() = when (way) {
            Way.TypeAgain -> "Type it again"
            Way.TryAgain -> "Try again"
            Way.Done -> "Done"
            Way.SeeWhatToCheck -> "See what to check"
        }
}

/** Where Unlock stands right now, from Life's settings and this phone's memory (`UnlockState.swift`). */
sealed interface UnlockState {
    /** Ready to unlock; `isUntried` until its first unlock works; `isOpen` when the Mac is already unlocked. */
    data class Ready(override val isUntried: Boolean, override val isOpen: Boolean) : UnlockState
    /** The Mac's switch is off. */
    data object Off : UnlockState
    /** The switch is on, but this phone does not hold the password yet (or forgot it). */
    data class NoPassword(val again: UnlockMemory.Again?) : UnlockState
    /** Strong biometrics are not available on this phone. */
    data object NoBiometry : UnlockState
    /** Windows host: cannot be unlocked from a phone. */
    data object AtComputerOnly : UnlockState
    /** Settings have not been read, or the switch value is unavailable. */
    data object Unknown : UnlockState

    val isReady: Boolean get() = this is Ready
    val isOpen: Boolean get() = false
    val isUntried: Boolean get() = false
    val canUnlockNow: Boolean get() = this is Ready && !isOpen

    /** Only the computer's password is missing, which he can type here. */
    val needsPassword: Boolean get() = this is Off || this is NoPassword

    val keyTitle: String
        get() = when (this) {
            is Ready -> if (isOpen) "Your computer is unlocked" else "Unlock your computer"
            else -> "Unlock"
        }

    fun note(biometry: PhoneBiometry): String? = when (this) {
        is Ready -> null
        Off -> "Tap to turn on"
        is NoPassword -> if (again != null) "Type it again" else "Tap to turn on"
        NoBiometry -> UnlockTrouble.NoBiometry.title(biometry)
        AtComputerOnly -> "At your computer"
        Unknown -> null
    }

    fun summary(biometry: PhoneBiometry): String = when (this) {
        is Ready -> if (isOpen) "Your computer is unlocked" else "On"
        Off -> "Off"
        is NoPassword -> if (again != null) "Type password again" else "Not set up on this phone"
        NoBiometry -> UnlockTrouble.NoBiometry.title(biometry)
        AtComputerOnly -> "At your computer"
        Unknown -> "Unknown"
    }

    companion object {
        fun of(
            view: SettingsView?,
            memory: UnlockMemory,
            hasBiometry: Boolean,
            isSwitchConfirmed: Boolean = false,
        ): UnlockState {
            if (view == null) return Unknown
            val host = view.hostUnlock ?: return AtComputerOnly
            val setting = view.setting(SettingsMap.UNLOCK_FROM_PHONE) ?: return Unknown
            if (setting.isUnavailable) return Unknown
            val isOn = setting.value.isOn || isSwitchConfirmed
            if (!hasBiometry) return NoBiometry
            if (!isOn) return Off
            if (!memory.hasPassword) return NoPassword(memory.again)
            return Ready(isUntried = memory.isUntried, isOpen = host.isLocked == false)
        }
    }
}
