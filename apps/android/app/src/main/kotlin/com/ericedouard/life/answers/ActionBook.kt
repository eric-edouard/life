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

    operator fun get(key: Key): ActionState? = held.value[key]

    /** False, beginning nothing, while one runs there. */
    fun begin(key: Key, at: Instant): Boolean {
        if (this[key]?.isRunning == true) return false
        set(key, ActionState.Running())
        heard[key] = at
        return true
    }

    /** Applies `event` of the action begun in pairing `begunIn`: false, applying nothing, under another. */
    fun apply(event: ActionEvent, key: Key, begunIn: String?, at: Instant): Boolean {
        if (begunIn != pairing) return false
        set(key, (this[key] ?: ActionState.Idle).applying(event))
        if (event.isFromLife) heard[key] = at
        return true
    }

    /** How long the action has run with no word from his computer; null once it ended. */
    fun silence(key: Key, now: Instant): Duration? =
        if (this[key]?.isRunning == true) heard[key]?.let { Duration.between(it, now) } else null

    /** Ends the action not done once his computer has said nothing for `MacSilence.NO_ANSWER_AFTER`: true when it did.
     * Its call may still run; the same tap repeats with the same key, so Life acts once. */
    fun endIfSilent(key: Key, now: Instant): Boolean {
        if ((silence(key, now) ?: return false) < MacSilence.NO_ANSWER_AFTER) return false
        set(key, held.value.getValue(key).applying(ActionEvent.Failed(ActionFailure.noAnswer)))
        return true
    }

    /** Forgets a result once the screen has shown it; one still running stays. */
    fun forget(key: Key) {
        if (this[key]?.isRunning == true) return
        held.value -= key
        heard -= key
    }

    fun startOver(pairing: String?) {
        held.value = emptyMap()
        heard.clear()
        this.pairing = pairing
    }

    private fun set(key: Key, state: ActionState) { held.value += (key to state) }
}
