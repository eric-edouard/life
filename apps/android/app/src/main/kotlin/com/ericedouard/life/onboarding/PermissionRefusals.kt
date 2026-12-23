package com.ericedouard.life.onboarding

import android.content.SharedPreferences
import androidx.core.content.edit

/** Which permissions he refused once. Android says "I would not explain it" both of a question he closed unanswered the
 * first time, which it asks again, and of one refused twice, which it never does: only a refusal before tells them apart. */
class PermissionRefusals(private val prefs: SharedPreferences) {
    /** As Android is about to ask, too: he may have refused before the app kept this. `isExplained`: its
     * `shouldShowRequestPermissionRationale`, true after one refusal. */
    fun asking(permission: String, isExplained: Boolean) {
        if (isExplained) prefs.edit(commit = true) { putBoolean(key(permission), true) }
    }

    /** Whether his answer leaves only Android's Settings to allow it. */
    fun isForGood(permission: String, isGranted: Boolean, isExplained: Boolean): Boolean {
        if (isGranted) prefs.edit(commit = true) { remove(key(permission)) } else asking(permission, isExplained)
        return !isGranted && !isExplained && prefs.getBoolean(key(permission), false)
    }

    private fun key(permission: String) = "refused.$permission"
}
