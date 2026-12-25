package com.ericedouard.life.signin

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG

/** Generic phone biometry check and copy (`#5407` `PhoneBiometry.swift`): never hardcodes "Face ID". */
data class PhoneBiometry(val available: Boolean) {
    val name: String get() = "biometrics"

    fun adminNote(computer: String, isKept: Boolean): String = when {
        isKept -> "Used once on $computer. It stays on this phone behind $name."
        available -> "Used once on $computer, then kept on this phone behind $name."
        else -> "Used once on $computer. Biometrics are unavailable, so it isn’t kept."
    }

    companion object {
        fun current(context: Context): PhoneBiometry {
            val code = context.getSystemService(BiometricManager::class.java)
                ?.canAuthenticate(BIOMETRIC_STRONG) ?: BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
            return PhoneBiometry(available = code == BiometricManager.BIOMETRIC_SUCCESS)
        }
    }
}
