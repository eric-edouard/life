package com.ericedouard.life.dictation

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Coordinates the app's single shared [Dictation] instance with [ComposerOwner] transitions (`#5342`) and pairing
 * resets so dictation survives `Matter -> Thread` while disarming pending auto-send, and never leaks across pairings.
 */
class DictationHost(
    val dictation: Dictation,
    private val scope: CoroutineScope,
    private val resetUpload: suspend () -> Unit = {},
) {
    var owner: ComposerOwner = ComposerOwner.Thread
        private set

    /** Transitions focus to `next`, preserving active dictation across `resolvedInto` and `Matter -> Thread`. */
    fun focus(next: ComposerOwner, recoveryTarget: String, destination: String) {
        val previous = owner
        owner = next
        if (previous != next) {
            when {
                previous.disarmsPendingSend(next) -> dictation.disarmSend()
                !previous.continuesComposer(next) -> dictation.suspend(clearProblem = false)
            }
        }
        dictation.recoveryTarget = recoveryTarget
        dictation.liveDestination = { destination }
    }

    /** Pairing ended or switched: stops dictation, wipes recovery audio, resets incremental uploader, resets owner. */
    fun onPairingChanged() {
        owner = ComposerOwner.Thread
        dictation.onPairingChanged()
        scope.launch { resetUpload() }
    }
}
