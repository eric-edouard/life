package com.ericedouard.life.thread

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.PhoneProtection

/**
 * Biometric check confirmed in place on a live Ask Life answer (`InlineFaceID.swift`, row A097).
 * Prompts once automatically while on screen; cancel/error shows "Not confirmed" with a single "Try again" tap.
 */
class InlineFaceID(val ref: String, val cardVersion: String) {
    enum class Phase { Confirming, Verified, NotConfirmed }

    var phase by mutableStateOf(Phase.Confirming)
        private set

    /** True while a device-owner check or its answer is under way: prevents double prompting on redraw. */
    var isPrompting by mutableStateOf(false)
        private set

    /** Why the last check did not pass, when he can do something about it: a phone with no screen lock, or too many tries. */
    var refusal by mutableStateOf<OwnerCheck.Outcome.NotPassed?>(null)
        private set

    /** The last `refusal`: once it is no longer said, its line keeps its room so nothing moves. */
    var heldRefusal by mutableStateOf<OwnerCheck.Outcome.NotPassed?>(null)
        private set

    fun refused(why: OwnerCheck.Outcome.NotPassed) {
        if (!isPrompting || (why.missing == null && !why.isLockout)) return
        refusal = why
        heldRefusal = why
    }

    /** Back in the app with what it lacked: only the line goes. Nothing is checked until he taps Try again. */
    fun protectionAdded(isSet: (PhoneProtection) -> Boolean) {
        if (refusal?.missing?.let(isSet) == true) refusal = null
    }

    /** Whether to launch the biometric prompt now: only while `Confirming` and none is running. */
    fun begin(): Boolean {
        if (phase != Phase.Confirming || isPrompting) return false
        isPrompting = true
        refusal = null
        return true
    }

    /** Ends the running check with Life's verified-answer outcome. */
    fun ended(isVerified: Boolean) {
        if (!isPrompting) return
        isPrompting = false
        phase = if (isVerified) Phase.Verified else Phase.NotConfirmed
    }

    /** Owner's "Try again" tap after `NotConfirmed`; ignored once `Verified`. */
    fun retry() {
        if (phase == Phase.NotConfirmed) phase = Phase.Confirming
    }

    val line: String
        get() = when (phase) {
            Phase.Confirming -> "Confirming it’s you"
            Phase.Verified -> "Verified"
            Phase.NotConfirmed -> "Not confirmed"
        }

    companion object {
        /** Fixed card confirming option (`faceIdRequestOf`, `face-id-check.ts`). */
        const val OPTION = "confirm"
    }
}
