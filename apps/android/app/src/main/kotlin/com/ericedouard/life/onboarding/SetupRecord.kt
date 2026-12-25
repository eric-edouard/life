package com.ericedouard.life.onboarding

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What he answered at setup, kept on the phone: pairing again asks nothing twice. Steps are kept by their id. */
@Serializable
data class SetupRecord(
    /** The first pairing began it: it begins once. */
    val isBegun: Boolean = false,
    /** Setup fills the screen: from the first pairing until "Open Life", through a restart too. */
    val isOpen: Boolean = false,
    /** He opened it again from Settings: it can be put away, and "Not now" is for good (`left`). */
    val isAgain: Boolean = false,
    /** Said "Not now" since setup was opened: it stays in Settings' "Set up your phone", which asks it again. */
    val later: Set<String> = emptySet(),
    /** Said "Not now" from there: setup never asks it again. */
    val dismissed: Set<String> = emptySet(),
    /** He has no pendant (`phone.noPendant`), said here or on another phone. */
    val hasNoPendant: Boolean = false,
    /** He answered the setup interview's question, or left it. */
    val isInterviewDone: Boolean = false,
    /** The Day walk finished ("Open Life") for this computer. */
    val hasCompletedFlow: Boolean = false,
    /** The computer this setup record belongs to (Mac link key or origin). */
    val computer: String? = null,
) {
    /** A pairing with `on` began setup. Switching to a different computer starts fresh; same computer keeps its state. */
    fun begun(on: String? = null): SetupRecord {
        if (computer != null && on != null && computer != on && ("://" in computer) == ("://" in on)) {
            return SetupRecord(isBegun = true, isOpen = true, hasNoPendant = hasNoPendant, computer = on)
        }
        return if (isBegun) {
            if (computer == null && on != null) copy(computer = on) else this
        } else {
            copy(isBegun = true, isOpen = true, computer = on ?: computer)
        }
    }

    /** His "Not now" on `step`. The pendant's "Finish later" is never for good: only "I don't have one" ends that. */
    fun left(step: String) = if (isAgain && step != PENDANT) copy(dismissed = dismissed + step) else copy(later = later + step)

    /** Whether he has no pendant: setup then never asks about one; taken back, it does again. */
    fun withNoPendant(hasNone: Boolean) = when (hasNone) {
        hasNoPendant -> this
        true -> copy(hasNoPendant = true, dismissed = dismissed + PENDANT)
        false -> copy(hasNoPendant = false, dismissed = dismissed - PENDANT)
    }

    companion object {
        const val PENDANT = "pendant"
    }
}

/**
 * Pairing-bound walk cursor (resumed page and pages deferred during this walk). Kept under `KEY`, which is listed in
 * `PairingStore.OF_PAIRING` so unpair and re-pair wipe it atomically with the pairing.
 */
@Serializable
data class SetupWalkCursor(
    val page: String? = null,
    val laterPages: List<String> = emptyList(),
) {
    companion object {
        const val KEY = "setupWalk.cursor"
    }
}

class SetupStore(private val prefs: SharedPreferences) {
    /** An unreadable value starts over. */
    var record: SetupRecord
        get() = prefs.getString("setup", null)?.let { runCatching { Json.decodeFromString<SetupRecord>(it) }.getOrNull() } ?: SetupRecord()
        set(value) = prefs.edit(commit = true) { putString("setup", Json.encodeToString(value)) }

    var cursor: SetupWalkCursor
        get() = prefs.getString(SetupWalkCursor.KEY, null)?.let { runCatching { Json.decodeFromString<SetupWalkCursor>(it) }.getOrNull() } ?: SetupWalkCursor()
        set(value) = prefs.edit(commit = true) { putString(SetupWalkCursor.KEY, Json.encodeToString(value)) }
}
