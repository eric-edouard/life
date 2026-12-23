package com.ericedouard.life.matters

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.connector.closeMatter
import com.ericedouard.life.connector.holdMatter
import com.ericedouard.life.connector.readMatter
import com.ericedouard.life.shell.LifeRef
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** The matters whose page he opened, in memory only. A tap of his goes on in `scope` once he left the page. */
class Matters(private val api: () -> LifeAPI?, private val scope: CoroutineScope) {
    private val pages = mutableStateMapOf<String, Matter>()

    /** The ones a tap of his is changing. */
    private val changing = mutableStateMapOf<String, Unit>()
    /** Why his last tap on one did not go through. */
    private val problems = mutableStateMapOf<String, String>()

    operator fun get(id: String): Matter? = pages[id]
    fun isChanging(id: String): Boolean = id in changing
    fun problem(id: String): String? = problems[id]

    /** He takes it, or hands it back to Life. */
    fun hold(id: String, isHis: Boolean) = change(id, { it.control == if (isHis) "owner" else "life" }) { holdMatter(id, isHis) }

    /** It is over by his word: his yes to "Are you sure?" only. */
    fun close(id: String, isDropped: Boolean) = change(id, { it.lifecycle == "closed" }) { closeMatter(id, isDropped) }

    /** One tap at a time, sent once and never again by itself; then the matter is read, so the page shows what Life holds. An
     * answer lost on its way is a problem only while the matter does not stand as he asked (`isSo`). */
    private fun change(id: String, isSo: (Matter) -> Boolean, send: suspend LifeAPI.() -> Unit) {
        val api = api() ?: return
        if (isChanging(id)) return
        changing[id] = Unit
        problems -= id
        scope.launch {
            val error = try {
                api.send()
                null
            } catch (e: LifeError) {
                e
            }
            val isRead = read(id) == null
            // Another pairing since: `forget` cleared it, and nothing of the last one is said of this one.
            if (api()?.pairingId != api.pairingId) return@launch
            if (error != null && !(error.isLost && isRead && pages[id]?.let(isSo) == true)) problems[id] = error.reason
            changing -= id
        }
    }

    /** Reads it again; why it could not, or null. What was read before stays. */
    suspend fun read(id: String): String? {
        val api = api() ?: return null
        return try {
            val matter = api.readMatter(id)
            // Another pairing since: the last one's matter is not kept.
            if (api()?.pairingId == api.pairingId) pages[id] = matter
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    fun forget() {
        pages.clear()
        changing.clear()
        problems.clear()
    }

    companion object {
        /** Whether `ref` opens a matter's page: its conversation (`<id>/thread`) is read in Life's words. */
        fun hasPage(ref: String): Boolean = LifeRef.of(ref).let { it.kind == "matter" && !it.isThread }
    }
}
