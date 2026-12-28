package com.ericedouard.life.answers

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.time.Duration
import java.time.Instant

/** His actions' states by what they act on, within one pairing: another pairing starts it empty, and an event of an
 * action begun under an earlier one applies nothing. */
class ActionBook<Key : Any>(pairing: String?) {
    /** The pairing its states are of. */
    var pairing: String? = pairing
        private set
    private val held = MutableStateFlow(emptyMap<Key, ActionState>())
    val states: StateFlow<Map<Key, ActionState>> get() = held
    /** When each running action last heard from his computer: its start, then Life's plan, steps and result. */
    private val heard = mutableMapOf<Key, Instant>()
    /** Actions that have received a plan or step from Life: silence alone no longer ends them at 20 s. */
    private val hasPlan = mutableSetOf<Key>()

    operator fun get(key: Key): ActionState? = held.value[key]

    /** False, beginning nothing, while one runs there. */
    fun begin(key: Key, at: Instant): Boolean {
        if (this[key]?.isRunning == true) return false
        set(key, ActionState.Running())
        heard[key] = at
        hasPlan -= key
        return true
    }

    /** Applies `event` of the action begun in pairing `begunIn`: false, applying nothing, under another. */
    fun apply(event: ActionEvent, key: Key, begunIn: String?, at: Instant): Boolean {
        if (begunIn != pairing) return false
        set(key, (this[key] ?: ActionState.Idle).applying(event))
        if (event.isFromLife) {
            heard[key] = at
            hasPlan += key
        }
        return true
    }

    /** When the running action last heard from Life; null once it ended. */
    fun heardAt(key: Key): Instant? = if (this[key]?.isRunning == true) heard[key] else null

    /** How long the action has run with no word from his computer; null once it ended. */
    fun silence(key: Key, now: Instant): Duration? = heardAt(key)?.let { Duration.between(it, now) }

    /** True once a running action has had no news from Life for `MacSilence.STILL_WORKING_AFTER` (5 s). */
    fun isStillWorking(key: Key, now: Instant): Boolean =
        (silence(key, now) ?: return false) >= MacSilence.STILL_WORKING_AFTER

    /** Ends the action when the server's own limit passes, or when no plan arrived within `MacSilence.NO_ANSWER_AFTER`
     * (20 s). Once a plan arrived, silence alone only shows "Still working". */
    fun endIfSilent(key: Key, now: Instant): Boolean {
        val state = this[key] ?: return false
        if (!state.isRunning) return false
        if (key in hasPlan) {
            if (state.isLate(now)) {
                set(key, state.applying(ActionEvent.Failed(ActionFailure.noAnswer)))
                return true
            }
            return false
        }
        if ((silence(key, now) ?: return false) < MacSilence.NO_ANSWER_AFTER) return false
        set(key, state.applying(ActionEvent.Failed(ActionFailure.noAnswer)))
        return true
    }

    /** Forgets a result once the screen has shown it; one still running stays. */
    fun forget(key: Key) {
        if (this[key]?.isRunning == true) return
        held.value -= key
        heard -= key
        hasPlan -= key
    }

    fun startOver(pairing: String?) {
        held.value = emptyMap()
        heard.clear()
        hasPlan.clear()
        this.pairing = pairing
    }

    private fun set(key: Key, state: ActionState) { held.value += (key to state) }
}
