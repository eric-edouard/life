package com.ericedouard.life.signin

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG

/** Generic phone biometry check and copy (`#5407` `PhoneBiometry.swift`): never hardcodes "Face ID" or "iPhone". */
data class PhoneBiometry(
    val available: Boolean,
    val status: Status = if (available) Status.Available else Status.Unavailable,
) {
    enum class Status { Available, NotEnrolled, Unavailable }

    val name: String get() = "biometrics"
    val prompt: String get() = "Confirm with $name"

    val help: String
        get() = when (status) {
            Status.Available -> "Confirm with $name on this phone."
            Status.NotEnrolled -> "Set up a fingerprint or face unlock in Android Settings, then try again."
            Status.Unavailable -> "Unlock from phone requires strong biometrics on this phone."
        }

    fun adminNote(computer: String, isKept: Boolean): String = when {
        isKept -> "Used once on $computer. It stays on this phone behind $name."
        available -> "Used once on $computer, then kept on this phone behind $name."
        else -> "Used once on $computer. Biometrics are unavailable, so it isn’t kept."
    }

    companion object {
        fun current(context: Context): PhoneBiometry {
            val code = context.getSystemService(BiometricManager::class.java)
                ?.canAuthenticate(BIOMETRIC_STRONG) ?: BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
            return fromCode(code)
        }

        internal fun fromCode(code: Int): PhoneBiometry = when (code) {
            BiometricManager.BIOMETRIC_SUCCESS -> PhoneBiometry(available = true, status = Status.Available)
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> PhoneBiometry(available = false, status = Status.NotEnrolled)
            else -> PhoneBiometry(available = false, status = Status.Unavailable)
        }
    }
}
