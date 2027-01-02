package com.ericedouard.life.cards

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.answers.SaysItIsHim
import javax.crypto.Cipher
import kotlinx.coroutines.CompletableDeferred

/**
 * Android's own prompt that it is him, over the screen in front. Each check has one prompt and hears only that one: a
 * success that comes after it ended (cancelled, the screen made again) counts for nothing. Used from the main thread.
 */
class OwnerPrompt : OwnerCheck {
    /** Where a prompt can open. `ask` opens one, says how it `ended`, and gives what closes it. */
    fun interface Screen {
        fun ask(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit

        /** Biometric-only prompt (`BIOMETRIC_STRONG`, no passcode fallback) for hardware-backed `MacPassword` keys. */
        fun askBiometric(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit = ask(reason, cipher, ended)
    }

    private var screen: Screen? = null
    private var asking: CompletableDeferred<Outcome>? = null

    fun came(screen: Screen) { this.screen = screen }

    /** The screen is gone or made again: its prompt ends with it. */
    fun left(screen: Screen) {
        if (this.screen !== screen) return
        this.screen = null
        asking?.complete(stopped)
    }

    override suspend fun check(reason: String): Outcome = check(reason, null)

    /** `cipher`: of a key that works only after his check, let through by this one alone. */
    suspend fun check(reason: String, cipher: Cipher?): Outcome = runPrompt { screen, ended -> screen.ask(reason, cipher, ended) }

    /** Strong biometrics only (`BIOMETRIC_STRONG`), never passcode fallback, for `MacPassword` Keystore keys. */
    suspend fun checkBiometric(reason: String, cipher: Cipher?): Outcome =
        runPrompt { screen, ended -> screen.askBiometric(reason, cipher, ended) }

    private suspend fun runPrompt(open: (Screen, (Outcome) -> Unit) -> () -> Unit): Outcome {
        val screen = screen
        if (screen == null || asking != null) return stopped
        val ended = CompletableDeferred<Outcome>()
        asking = ended
        var close = {}
        try {
            close = open(screen) { ended.complete(it) }
            return ended.await()
        } finally {
            asking = null
            close()
        }
    }

    companion object {
        val stopped = Outcome.NotPassed("The check was closed. Nothing was sent from this phone.")
        val noScreenLock = Outcome.NotPassed(
            "Set a screen lock in Android’s security settings, then try again. Nothing was sent from this phone.",
            missing = PhoneProtection.ScreenLock,
        )

        /** Why the prompt ended without him, by Android's `BiometricPrompt.BIOMETRIC_ERROR_…`. */
        fun failed(code: Int): Outcome.NotPassed = when (code) {
            BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED -> Outcome.NotPassed("You cancelled. Nothing was sent from this phone.")
            BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> stopped
            BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> noScreenLock
            BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT ->
                Outcome.NotPassed(
                    "Too many tries. Lock this phone, open it with your screen lock, then try again. Nothing was sent.",
                    isLockout = true,
                )
            else -> Outcome.NotPassed("This phone couldn’t check it’s you. Try again. Nothing was sent.")
        }
    }
}

/** The prompt over `activity`: a strong fingerprint or face, or the phone's screen lock, never a weaker class. */
class SystemOwnerPrompt(private val activity: Activity) : OwnerPrompt.Screen {
    override fun ask(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
        if (!activity.getSystemService(KeyguardManager::class.java).isDeviceSecure) {
            ended(OwnerPrompt.noScreenLock)
            return {}
        }
        val prompt = BiometricPrompt.Builder(activity).setTitle(reason)
            .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL).build()
        return authenticate(prompt, cipher, ended)
    }

    override fun askBiometric(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
        val prompt = BiometricPrompt.Builder(activity).setTitle(reason)
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setNegativeButton("Cancel", activity.mainExecutor) { _, _ ->
                ended(OwnerPrompt.failed(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED))
            }
            .build()
        return authenticate(prompt, cipher, ended)
    }

    private fun authenticate(prompt: BiometricPrompt, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
        val signal = CancellationSignal()
        // A finger it did not know (`onAuthenticationFailed`) ends nothing: the prompt stays up.
        val heard = object : BiometricPrompt.AuthenticationCallback() {
            @OptIn(SaysItIsHim::class)
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = ended(Outcome.Passed())
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = ended(OwnerPrompt.failed(errorCode))
        }
        if (cipher == null) prompt.authenticate(signal, activity.mainExecutor, heard)
        else prompt.authenticate(BiometricPrompt.CryptoObject(cipher), signal, activity.mainExecutor, heard)
        return signal::cancel
    }
}
