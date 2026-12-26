package com.ericedouard.life.matters

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.shell.LifeRef
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** The matters whose page he opened, in memory only. A tap of his goes on in `scope` once he left the page. */
class Matters(
    private val api: () -> LifeAPI?,
    private val scope: CoroutineScope,
    private val hiddenEpoch: () -> Long = { 0L },
) {
    private val pages = mutableStateMapOf<String, Matter>()
    /** Full cards decoded from each matter's `requestsForOwner`, so matter-only checks resolve even outside the thread read. */
    private val matterChecks = mutableStateMapOf<String, List<RequestThreadItem>>()

    /** The ones a tap of his is changing, and which tap. */
    private val changing = mutableStateMapOf<String, Any>()
    /** Why his last tap on one did not go through. */
    private val problems = mutableStateMapOf<String, String>()
    /** His last tap on one whose answer, or the read after it, was lost, until a read shows the matter as he asked or he taps again. */
    private val lost = mutableStateMapOf<String, Lost>()

    /** `isSo`: the matter stands as he asked. `isRead`: it was read since. */
    private class Lost(val isSo: (Matter) -> Boolean, val isRead: Boolean = false)

    /** Reads are counted: one that started before the newest kept, or before a tap ended, says nothing. */
    private var started = 0
    private val newest = mutableMapOf<String, Int>()

    operator fun get(id: String): Matter? = pages[id]

    /** Resolves a matter-only check cached from `read_matter` (`requestsForOwner`); callers prefer the thread's own card when present. */
    fun askOnAMatter(ref: String): RequestThreadItem? =
        matterChecks.values.firstNotNullOfOrNull { items -> items.firstOrNull { it.ref == ref } }

    /** Replaces the cached matter-only checks for [matterId] with the newest decoded `requestsForOwner`. */
    internal fun keepMatterChecks(requests: List<RequestForOwner>, matterId: String) {
        if (requests.isEmpty()) {
            matterChecks -= matterId
        } else {
            matterChecks[matterId] = requests.map { card ->
                RequestThreadItem(
                    ref = card.ref,
                    at = card.at,
                    state = RequestThreadItem.State.NEEDS_YOU,
                    isOpen = true,
                    card = card,
                )
            }
        }
    }
    fun isChanging(id: String): Boolean = id in changing
    fun problem(id: String): String? = problems[id]
    /** Whether a later read may still show what his last tap came to. */
    fun isUnsettled(id: String): Boolean = id in lost
    /** Whether his last tap may have changed it, which no read has said yet. */
    fun mayHaveGone(id: String): Boolean = lost[id]?.isRead == false

    /** He takes it, or hands it back to Life. */
    fun hold(id: String, isHis: Boolean) = change(id, { it.control == if (isHis) "owner" else "life" }) { holdMatter(id, isHis) }

    /** It is over by his word: his yes to "Are you sure?" only. */
    fun close(id: String, isDropped: Boolean) =
        change(id, { it.lifecycle == "closed" && it.closed?.ending == if (isDropped) "dropped" else "done" }) { closeMatter(id, isDropped) }

    /** One tap at a time, sent once and never again by itself; then the matter is read, so the page shows what Life holds. */
    private fun change(id: String, isSo: (Matter) -> Boolean, send: suspend LifeAPI.() -> Unit) {
        val api = api() ?: return
        if (isChanging(id)) return
        val tap = Any()
        changing[id] = tap
        problems -= id
        lost -= id
        scope.launch {
            val error = try {
                api.send()
                null
            } catch (e: LifeError) {
                e
            }
            // Another pairing since: `forget` cleared it, and nothing of the last one is said of this one.
            if (changing[id] !== tap) return@launch
            newest[id] = started
            if (error != null) problems[id] = error.reason
            if (error?.isLost == true) lost[id] = Lost(isSo)
            val unread = read(id)
            if (changing[id] !== tap) return@launch
            // It went, and the page still shows the matter of before: not to be changed again until a read says.
            if (error == null && unread != null) {
                problems[id] = unread
                lost[id] = Lost(isSo)
            }
            changing -= id
        }
    }

    /** Reads it again; why it could not, or null. What was read before stays. */
    suspend fun read(id: String): String? {
        val api = api() ?: return null
        val turn = ++started
        val epoch = hiddenEpoch()
        return try {
            val matter = api.readMatter(id)
            // Another pairing or visibility change since: the last read's matter is not kept.
            if (api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && turn > newest.getOrDefault(id, 0)) {
                newest[id] = turn
                pages[id] = matter
                keepMatterChecks(matter.requestCards, id)
                val tapped = lost[id]
                if (tapped?.isSo?.invoke(matter) == true) {
                    lost -= id
                    problems -= id
                } else if (tapped != null) {
                    lost[id] = Lost(tapped.isSo, isRead = true)
                }
            }
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    fun forget() {
        pages.clear()
        matterChecks.clear()
        changing.clear()
        problems.clear()
        lost.clear()
    }

    companion object {
        /** Whether `ref` opens a matter's page: its conversation (`<id>/thread`) is read in Life's words. */
        fun hasPage(ref: String): Boolean = LifeRef.of(ref).let { it.kind == "matter" && !it.isThread }
    }
}
