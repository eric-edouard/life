package com.ericedouard.life.onboarding

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Which permissions he refused once. Android says "I would not explain it" both of a question he closed unanswered the
 * first time, which it asks again, and of one refused twice, which it never does: only a refusal before tells them apart. */
class PermissionRefusals(
    private val prefs: SharedPreferences,
    private val onOutcome: (permission: String, state: String) -> Unit = { _, _ -> },
) {
    private val changes = MutableStateFlow(0)
    /** Increments on every permission refusal/grant update so Compose observers recompose immediately. */
    val revision: StateFlow<Int> get() = changes

    /** As Android is about to ask, too: he may have refused before the app kept this. `isExplained`: its
     * `shouldShowRequestPermissionRationale`, true after one refusal. */
    fun asking(permission: String, isExplained: Boolean) {
        if (isExplained) {
            prefs.edit(commit = true) { putBoolean(key(permission), true) }
        }
    }

    /** Allowed outside a question of ours, in the system's settings: the refusal is over. */
    fun allowed(permission: String) {
        if (wasRefused(permission)) prefs.edit(commit = true) { remove(key(permission)) }
    }

    /** Whether his answer leaves only Android's Settings to allow it. */
    fun isForGood(permission: String, isGranted: Boolean, isExplained: Boolean): Boolean {
        if (isGranted) {
            prefs.edit(commit = true) { remove(key(permission)) }
        } else {
            asking(permission, isExplained)
        }
        // A second denial also ends a retry. Starting a request must not remove its launcher.
        changes.value += 1
        val permanentlyDenied = !isGranted && !isExplained && prefs.getBoolean(key(permission), false)
        val state = when {
            isGranted -> "granted"
            permanentlyDenied -> "denied_permanently"
            else -> "denied"
        }
        onOutcome(telemetryPermissionOf(permission), state)
        return permanentlyDenied
    }

    /** Whether this permission has already been refused at least once on this phone. */
    fun wasRefused(permission: String): Boolean = prefs.getBoolean(key(permission), false)

    private fun key(permission: String) = "refused.$permission"

    companion object {
        internal fun telemetryPermissionOf(permission: String): String {
            val upper = permission.uppercase()
            return when {
                "NOTIFICATION" in upper -> "notifications"
                "BLUETOOTH" in upper || "NEARBY" in upper -> "bluetooth"
                "LOCATION" in upper -> "location"
                "RECORD_AUDIO" in upper || "MICROPHONE" in upper -> "microphone"
                "HEALTH" in upper -> "health"
                "CONTACTS" in upper -> "contacts"
                "EXACT_ALARM" in upper -> "exact_alarm"
                else -> "other"
            }
        }
    }
}
