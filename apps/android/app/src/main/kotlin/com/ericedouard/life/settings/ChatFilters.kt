package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.FilteredChats
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeChatFilter
import com.ericedouard.life.connector.readChatFilters
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** What he wants kept out of his list, in his words. */
@Serializable data class ChatFilter(
    val id: String, val words: String, @SerialName("on") val isOn: Boolean,
    /** How many chats it keeps out now. */
    val caught: Int = 0,
    /** How many Life has still to check against it. */
    val toRead: Int = 0,
) {
    fun detail(isOn: Boolean?): String? = when {
        isOn == null -> null
        !isOn -> "Off"
        caught > 0 -> "${chats(caught)} kept out"
        toRead > 0 -> "None kept out yet"
        else -> "No chats kept out"
    }

    companion object {
        fun chats(count: Int) = if (count == 1) "1 chat" else "$count chats"
    }
}

/** A chat out of his list, with the filters that keep it out. */
@Serializable data class CaughtChat(val ref: String, val name: String, val source: String, val caught: List<Match> = emptyList()) {
    /** Why, in the model's words. */
    @Serializable data class Match(val filter: String, val why: String)
}

/** One tap of his on his chat filters. */
sealed interface ChatFilterChange {
    /** What it changes: a filter, a chat, or the one being added. */
    val subject: String

    data class Add(val words: String) : ChatFilterChange { override val subject get() = NEW }
    data class Reword(val id: String, val words: String) : ChatFilterChange { override val subject get() = id }
    data class Turn(val id: String, val isOn: Boolean) : ChatFilterChange { override val subject get() = id }
    data class Remove(val id: String) : ChatFilterChange { override val subject get() = id }
    /** Back in his list, and no filter takes it out again. */
    data class Keep(val chat: String, val filter: String) : ChatFilterChange { override val subject get() = chat }

    /** The filter whose chats it moves. */
    val filterId: String?
        get() = when (this) {
            is Add, is Remove -> null
            is Reword -> id
            is Turn -> id
            is Keep -> filter
        }

    fun isIn(held: FilteredChats): Boolean = when (this) {
        is Add -> held.filters.any { it.words == words }
        is Reword -> held.filters.any { it.id == id && it.words == words }
        is Turn -> held.filters.any { it.id == id && it.isOn == isOn }
        is Remove -> held.filters.none { it.id == id }
        is Keep -> held.chats.none { it.ref == chat }
    }

    companion object {
        const val NEW = "filter.new"
    }
}

/**
 * His chat filters and what each keeps out. Changes go one after the other, each sent once, then Life is read again: what it
 * holds settles a lost answer too. Belongs to one pairing. Used from the main thread.
 */
class ChatFiltersModel(private val api: () -> LifeAPI?, private val scope: CoroutineScope) {
    /** Null until Life said. */
    var filters by mutableStateOf<List<ChatFilter>?>(null)
        private set
    /** Why the last read failed; what is shown may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set
    private val caught = mutableStateMapOf<String, FilteredChats>()
    private val running = mutableStateMapOf<String, ChatFilterChange>()
    /** Each change whose answer was lost: whether Life holds it, only its next read tells. */
    private val unknowns = mutableStateMapOf<String, ChatFilterChange>()
    private val refusals = mutableStateMapOf<String, String>()
    private var turns = Mutex()

    private var pairingId: String? = null
    private var asked = 0
    private var landed = 0
    /** The changes Life has answered: a read asked before one may be older than what it did. */
    private var answered = 0

    /** The read shown: of which filter's chats, and after how many changes. */
    private data class Landed(val read: FilteredChats, val id: String?, val after: Int)

    private var newest: Landed? = null

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            filters = null
            problem = null
            caught.clear()
            running.clear()
            unknowns.clear()
            refusals.clear()
            newest = null
            turns = Mutex()
        }
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    fun filter(id: String) = filters?.firstOrNull { it.id == id }

    /** Whether it is on as he sees it. Null: a change's answer was lost, and nobody here knows. */
    fun isOn(filter: ChatFilter): Boolean? =
        (running[filter.id] as? ChatFilterChange.Turn)?.isOn ?: if (unknowns[filter.id] is ChatFilterChange.Turn) null else filter.isOn

    /** The chats `id` keeps out, as far as they were read; `earlier` when there are more. */
    fun caughtBy(id: String): FilteredChats? = caught[id]

    /** His newest change of `subject` still on its way. */
    fun running(subject: String): ChatFilterChange? = running[subject]

    /** Why his last change of `subject` was not kept. */
    fun refusal(subject: String): String? = refusals[subject]

    /** The line of the row that opens them. */
    val summary: String?
        get() = filters?.count { isOn(it) == true }?.let { if (it == 0) "Off" else if (it == 1) "1 filter on" else "$it filters on" }

    /** Reads them again, and the chats of the filter whose page is open. */
    suspend fun refresh(id: String? = null) {
        val api = current() ?: return
        read(api, id)
    }

    fun readAgain(id: String? = null) {
        scope.launch { refresh(id) }
    }

    /** His tap on "Show more". */
    fun showMore(id: String) {
        val api = current() ?: return
        scope.launch { read(api, id, isLonger = true) }
    }

    /** What Life holds now, or null when it can't be told. As many of `id`'s chats as he already sees, or a page more. */
    private suspend fun read(api: LifeAPI, id: String?, isLonger: Boolean = false): FilteredChats? {
        val mine = ++asked
        val after = answered
        val shown = id?.let { caught[it]?.chats?.size } ?: 0
        val read = try {
            var page = api.readChatFilters(id)
            var chats = page.chats
            while (page.earlier != null && (chats.size < shown || isLonger && chats.size == shown)) {
                page = api.readChatFilters(id, page.earlier)
                chats = (chats + page.chats).distinctBy { it.ref }
            }
            page.copy(chats = chats)
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return null
        }
        // One asked before a newer one landed, or before Life answered a change, may be older than what is shown.
        if (!holds(api) || mine < landed || after != answered) return null
        landed = mine
        newest = Landed(read, id, after)
        filters = read.filters
        if (id != null) caught[id] = read
        problem = null
        for ((subject, sent) in unknowns.toMap()) {
            // Whether a chat came back shows on its own filter's read alone.
            if (subject in running || sent is ChatFilterChange.Keep && sent.filter != id) continue
            unknowns.remove(subject)
            if (sent.isIn(read)) refusals.remove(subject) else refusals[subject] = SettingsModel.NOT_KEPT
        }
        return read
    }

    /** `ended` with why it was not kept, or null; never once another Life is paired. */
    fun change(change: ChatFilterChange, ended: (why: String?) -> Unit = {}) {
        val api = current() ?: return
        val subject = change.subject
        if (running[subject] == change) return
        running[subject] = change
        refusals.remove(subject)
        val turns = turns
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val why = turns.withLock {
                val newest = running[subject]
                // A newer tap of the same switch while it waited: this one is never sent.
                val isPassed = change is ChatFilterChange.Turn && newest is ChatFilterChange.Turn && newest !== change
                if (holds(api) && !isPassed) perform(api, change) else null
            }
            if (!holds(api)) return@launch
            if (running[subject] === change) running.remove(subject)
            if (why != null) refusals[subject] = why
            ended(why)
        }
    }

    private suspend fun perform(api: LifeAPI, change: ChatFilterChange): String? {
        val failure = try {
            api.changeChatFilter(change)
            null
        } catch (e: LifeError) {
            e
        }
        if (!holds(api)) return null
        val mine = ++answered
        unknowns.remove(change.subject)
        // A read asked later may land first: it tells as well.
        val held = read(api, change.filterId)
            ?: newest?.takeIf { it.after >= mine && (change !is ChatFilterChange.Keep || it.id == change.filter) }?.read
        return when {
            failure?.isLost == false -> failure.reason
            held != null -> if (change.isIn(held)) null else SettingsModel.NOT_KEPT
            else -> {
                // Kept or lost, it isn't shown until Life is read.
                unknowns[change.subject] = change
                if (failure == null) null else SettingsModel.UNKNOWN
            }
        }
    }
}
