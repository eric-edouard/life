package com.ericedouard.life.settings.lives

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** The Lives connected to his, for Settings, a person's page and the thread. In memory only, and one pairing's. Changes run
 * in the app's scope: leaving the page doesn't stop one. Used from the main thread. */
class ConnectedLivesModel(private val api: () -> LifeAPI?, private val scope: CoroutineScope) {
    /** All of them under "", one with its whole history under its id. */
    private val reads = mutableStateMapOf<String, ConnectedLives>()
    /** Why the last read failed; what is held may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set
    /** His pick for each Life, shown at once and held until Life's own read has it. */
    private val picked = mutableStateMapOf<String, LifeTrust>()
    private val refusals = mutableStateMapOf<String, String>()
    private val busy = mutableStateMapOf<String, Boolean>()
    private var pairingId: String? = null
    private var asked = 0
    private val landed = mutableMapOf<String, Int>()
    private var answered = 0

    val lives: ConnectedLives? get() = reads[ALL]

    /** The list's read has the newest ones already: they stand while the whole history is read. */
    fun history(id: String): ConnectedLives? = reads[id] ?: lives
    fun trust(life: ConnectedLife): LifeTrust = picked[life.endpointId] ?: life.trust
    fun isBusy(life: ConnectedLife): Boolean = life.endpointId in busy
    /** Why his last change of a Life was not kept, until he changes it again. */
    fun refusal(life: ConnectedLife): String? = refusals[life.endpointId]

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) forget(api?.pairingId)
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** Paired with another Life, or none. */
    fun forget(next: String? = null) {
        pairingId = next
        problem = null
        reads.clear()
        picked.clear()
        refusals.clear()
        busy.clear()
        landed.clear()
    }

    /** `peer`: one Life with its whole history, else all of them. */
    suspend fun refresh(peer: String = ALL) {
        val api = current() ?: return
        val mine = ++asked
        val after = answered
        val read = try {
            api.readConnectedLives(peer.ifEmpty { null })
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return
        }
        // Asked before a newer one landed, or before Life answered a change: older than what is shown.
        if (!holds(api) || after != answered || mine < (landed[peer] ?: 0)) return
        landed[peer] = mine
        reads[peer] = read
        problem = null
    }

    /** Sends one change (`LifeChange`), then reads what Life holds. Null when done, else why not. */
    suspend fun change(change: JsonObject): String? = scope.async {
        val api = current() ?: return@async LifeError.NotPaired.reason
        val why = try {
            api.manageConnectedLife(change)
            null
        } catch (e: LifeError) {
            e.reason
        }
        if (!holds(api)) return@async null
        answered++
        refresh()
        why
    }.await()

    /** A new invite for someone else's Life; the one before stops working. Throws `LifeError`. */
    suspend fun invite(name: String, person: String?): LifeInvite {
        val api = current() ?: throw LifeError.NotPaired
        val text = api.manageConnectedLife(LifeChange.invite(name, person))
        return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
    }

    fun choose(life: ConnectedLife, trust: LifeTrust) {
        if (trust == trust(life)) return
        val id = life.endpointId
        val isSending = id in picked
        picked[id] = trust
        refusals.remove(id)
        if (isSending) return
        scope.launch {
            // One at a time: a second tap while the first is on its way is sent after it, never beside it.
            var sent: LifeTrust? = null
            while (true) {
                val next = picked[id]?.takeIf { it != sent } ?: break
                sent = next
                val why = change(LifeChange.trust(life, next)) ?: continue
                refusals[id] = why
                break
            }
            picked.remove(id)
        }
    }

    fun pause(life: ConnectedLife, pauses: Boolean) = act(life, LifeChange.pause(life, pauses))
    fun disconnect(life: ConnectedLife) = act(life, LifeChange.disconnect(life))

    private fun act(life: ConnectedLife, change: JsonObject) {
        val id = life.endpointId
        if (id in busy) return
        busy[id] = true
        refusals.remove(id)
        scope.launch {
            change(change)?.let { refusals[id] = it }
            busy.remove(id)
        }
    }

    companion object {
        private const val ALL = ""
    }
}
