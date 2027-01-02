package com.ericedouard.life.settings.ai

import com.ericedouard.life.settings.AiAccount

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import com.ericedouard.life.settings.SettingsModel

/** What he asks of one AI account beyond a setting, each after "Are you sure?". */
sealed interface AiAccountAct {
    val wire: String
    /** What to say when its answer never came. */
    val unsure: String

    /** `savedCount`: the saved resets he saw, so Life refuses when the number changed. `creditId`: the one he chose among several. */
    data class UseSavedReset(val savedCount: Int, val creditId: String? = null) : AiAccountAct {
        override val wire get() = "use_saved_reset"
        override val unsure get() = "Your saved reset may have been used. Check this account before trying again."
    }

    data object AllowUsageAccess : AiAccountAct {
        override val wire get() = "allow_usage_access"
        override val unsure get() = "Usage access may have been allowed. Check this account before trying again."
    }

    /** Turns on T3's OpenRouter (`pi`) instance with the key already held on the computer (`#5486`). */
    data object TurnOn : AiAccountAct {
        override val wire get() = "turn_on"
        override val unsure get() = "OpenRouter may be on now. Check this account before trying again."
    }

    companion object {
        /** T3's instance that runs on OpenRouter: the one account this app can turn on. */
        const val OPEN_ROUTER = "pi"
    }
}

/**
 * His acts on his AI accounts: one at a time, each sent once and never again by itself. One that may have happened says so and holds back every
 * act on that account until T3 has read the account again: a spent reset can't be put back. Belongs to one pairing. Used
 * from the main thread.
 */
class AiAccountActs(
    private val api: () -> LifeAPI?, private val settings: SettingsModel, private val scope: CoroutineScope, private val now: () -> Instant = Instant::now,
) {
    /** The account an act is on its way for. */
    var busy by mutableStateOf<String?>(null)
        private set

    private data class Unsure(val words: String, val at: Instant)

    private val unsures = mutableStateMapOf<String, Unsure>()
    private val refusals = mutableStateMapOf<String, LifeError>()
    private var pairingId: String? = null

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            busy = null
            unsures.clear()
            refusals.clear()
        }
        return api
    }

    private val isCurrent get() = api()?.pairingId == pairingId

    /** Why nobody knows yet how his last act on `account` ended, until T3 has read it since. */
    fun unsure(account: AiAccount): String? =
        unsure(account.instanceId, account.checkedAt)

    /** Why nobody knows yet how his last act on `instanceId` ended, until T3 has read it since `checkedAt`. */
    fun unsure(instanceId: String, checkedAt: Instant? = null): String? =
        unsures[instanceId].takeIf { isCurrent }?.takeIf { checkedAt?.isAfter(it.at) != true }?.words

    /** Why his last act on it was not done, until his next one. */
    fun refusal(id: String): LifeError? = refusals[id].takeIf { isCurrent }

    /** `account` as he saw it, `readFrom` the pairing it was read from. */
    fun act(account: AiAccount, act: AiAccountAct, readFrom: String?) {
        actOnId(account.instanceId, act, readFrom, checkedAt = account.checkedAt)
    }

    /** Turns on OpenRouter (`pi`) after the user confirms the dialog. */
    fun turnOnOpenRouter(readFrom: String?, checkedAt: Instant? = null, onDone: () -> Unit = {}) {
        actOnId(AiAccountAct.OPEN_ROUTER, AiAccountAct.TurnOn, readFrom, checkedAt = checkedAt, onDone = onDone)
    }

    private fun actOnId(
        id: String,
        act: AiAccountAct,
        readFrom: String?,
        checkedAt: Instant?,
        onDone: () -> Unit = {},
    ) {
        val api = current()?.takeIf { it.pairingId == readFrom } ?: return
        if (busy != null || unsure(id, checkedAt) != null) return
        busy = id
        refusals.remove(id)
        unsures.remove(id)
        scope.launch {
            var refusal: LifeError? = null
            var isDone = false
            val doubt = try {
                val answer = api.changeAiAccount(id, act)
                if (answer.isDone) {
                    isDone = true
                    null
                } else {
                    answer.note ?: act.unsure
                }
            } catch (e: LifeError) {
                if (e.isLost) act.unsure else null.also { refusal = e }
            }
            if (current()?.pairingId != api.pairingId) return@launch
            // Refresh before recording `Unsure.at`, so this automatic refresh keeps the warning visible
            // until a fresh settings read lands after it (`view.readAt > it.at`).
            settings.refresh()
            if (current()?.pairingId == api.pairingId) {
                refusal?.let { refusals[id] = it }
                doubt?.let { unsures[id] = Unsure(it, now()) }
                busy = null
                if (isDone) onDone()
            }
        }
    }
}
