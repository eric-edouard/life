package com.ericedouard.life.health

import com.ericedouard.life.onboarding.PermissionRefusals
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** What Health Connect lets Life read, and whether he refused it. Health Connect stops asking after two refusals and
 * says nothing of it, so after one only its own settings are offered (`PermissionRefusals` keeps it). */
class HealthAccess(private val refusals: PermissionRefusals, private val read: suspend () -> Set<String>) {
    /** `isUnread`: the last look failed, which is no refusal. `granted` is then what was known before. */
    data class State(val granted: Set<String> = emptySet(), val isRefused: Boolean = false, val isUnread: Boolean = false) {
        val isAllowed: Boolean get() = HealthPermissions.READ_SLEEP in granted || HealthPermissions.READ_EXERCISE in granted
    }

    private val states = MutableStateFlow(State(isRefused = refusals.wasRefused(ASKED)))
    val state: StateFlow<State> = states.asStateFlow()

    /** Reads again. `answer`: what Health Connect's question just gave; empty also when it broke, so only a read that
     * works makes it a refusal. True when he has just allowed it, there or in Health Connect's settings. */
    suspend fun refresh(answer: Set<String>? = null): Boolean {
        val wasRefused = refusals.wasRefused(ASKED)
        val granted = try {
            answer?.takeIf { State(it).isAllowed } ?: read()
        } catch (stopped: CancellationException) {
            throw stopped
        } catch (_: Exception) {
            couldNotReach()
            return false
        }
        val isAllowed = State(granted).isAllowed
        if (isAllowed) refusals.allowed(ASKED) else if (answer != null) refusals.asking(ASKED, isExplained = true)
        states.value = State(granted, isRefused = refusals.wasRefused(ASKED))
        return isAllowed && (answer != null || wasRefused)
    }

    fun couldNotReach() = states.update { it.copy(isUnread = true) }

    private companion object {
        /** Its name stands for all three, asked as one. */
        const val ASKED = HealthPermissions.READ_SLEEP
    }
}
