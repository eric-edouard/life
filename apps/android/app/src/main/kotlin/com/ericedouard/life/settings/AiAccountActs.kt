package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeAiAccount
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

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
}

/**
 * His acts on his AI accounts: one at a time, each sent once and never again by itself. One that may have happened says so and holds back every
 * act on that account until T3 has read the account again: a spent reset can't be put back. Belongs to one pairing. Used
 * from the main thread.
 */
class AiAccountActs(
    private val api: () -> LifeAPI?, private val settings: SettingsModel, private val scope: CoroutineScope,
) {
    /** The account an act is on its way for. */
    var busy by mutableStateOf<String?>(null)
        private set

    /** `readAt`: the newest reading of the account by the time its answer was known to be missing, by the computer's own clock. */
    private data class Unsure(val words: String, val readAt: Instant?)

    private val unsures = mutableStateMapOf<String, Unsure>()
    private val refusals = mutableStateMapOf<String, String>()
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
    fun unsure(account: AiAccount): String? = unsures[account.instanceId].takeIf { isCurrent }?.takeIf { doubt ->
        val read = account.checkedAt
        read == null || doubt.readAt != null && !read.isAfter(doubt.readAt)
    }?.words

    /** Why his last act on it was not done, until his next one. */
    fun refusal(id: String): String? = refusals[id].takeIf { isCurrent }

    /** `account` as he saw it, `readFrom` the pairing it was read from. */
    fun act(account: AiAccount, act: AiAccountAct, readFrom: String?) {
        val api = current()?.takeIf { it.pairingId == readFrom } ?: return
        val id = account.instanceId
        if (busy != null || unsure(account) != null) return
        busy = id
        refusals.remove(id)
        unsures.remove(id)
        scope.launch {
            var refusal: String? = null
            val doubt = try {
                val answer = api.changeAiAccount(id, act)
                if (answer.isDone) null else answer.note ?: act.unsure
            } catch (e: LifeError) {
                if (e.isLost) act.unsure else null.also { refusal = e.reason }
            }
            if (current()?.pairingId != api.pairingId) return@launch
            refusal?.let { refusals[id] = it }
            // What stands now shows before another act can go.
            settings.refresh()
            if (current()?.pairingId != api.pairingId) return@launch
            doubt?.let { unsures[id] = Unsure(it, listOfNotNull(account.checkedAt, settings.view?.aiOverview?.account(id)?.checkedAt).maxOrNull()) }
            busy = null
        }
    }
}
