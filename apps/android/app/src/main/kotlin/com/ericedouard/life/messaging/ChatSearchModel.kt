package com.ericedouard.life.messaging

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatSearch
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.searchChats
import com.ericedouard.life.connector.sourceOf
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/**
 * Messaging's search, over every chat (the iPhone's `ChatSearchStore`): the chats named like his words, those on this phone at once,
 * then the messages holding them, newest first. One read per pause in his typing, and the newest words answer alone. Used from the main thread.
 */
class ChatSearchModel(
    private val api: () -> LifeAPI?, private val list: ChatListModel, private val isByPerson: () -> Boolean, private val pause: suspend (Long) -> Unit,
) {
    /** The words searched, trimmed; empty: no search. */
    var query by mutableStateOf("")
        private set
    /** Life answered for `query`: only then is nothing found a fact. */
    var isAnswered by mutableStateOf(false)
        private set
    /** Why the last search of `query` failed. */
    var problem by mutableStateOf<String?>(null)
        private set
    var hits by mutableStateOf<List<ChatSearch.Hit>>(emptyList())
        private set
    /** The cursor of the next page of hits; null at the end. */
    var earlier by mutableStateOf<String?>(null)
        private set
    var isReadingEarlier by mutableStateOf(false)
        private set
    /** The next page did not come. */
    var isEarlierMissing by mutableStateOf(false)
        private set
    private var named by mutableStateOf<List<ChatSearch.Chat>>(emptyList())

    /** The chats named like the words, `NAMED_MAX` at most. */
    val chats: List<ChatSearch.Chat> by derivedStateOf {
        if (query.isEmpty()) return@derivedStateOf emptyList()
        val here = list.rows.filter { it.name.contains(query, ignoreCase = true) }
            .flatMap { row -> row.refs.map { ChatSearch.Chat(it, row.name, sourceOf(it), row.partyKind, row.picture) } }
        (here + named).distinctBy { it.ref }.take(NAMED_MAX)
    }

    /** Searches what he types, for as long as it runs; words already answered are not asked again. */
    suspend fun follow(words: Flow<String>) = words.map(String::trim).distinctUntilChanged().collectLatest { asked ->
        if (asked != query) {
            forget()
            query = asked
        }
        if (asked.isEmpty() || isAnswered) return@collectLatest
        pause(TYPING_PAUSE_MILLIS)
        search()
    }

    /** The same words again, his Try again too. */
    suspend fun search() {
        val asked = query
        val api = api()
        if (asked.isEmpty() || api == null) return
        problem = null
        val (found, why) = try {
            api.searchChats(asked) to null
        } catch (e: LifeError) {
            null to e.reason
        }
        if (asked != query || api()?.pairingId != api.pairingId) return
        problem = why
        if (found == null) return
        isAnswered = true
        named = found.chats
        hits = found.hits.distinctBy { it.message.id }
        earlier = found.earlier
        isEarlierMissing = false
    }

    /** The next page of hits. One that failed waits for his Try again (`isAsked`). */
    suspend fun readEarlier(isAsked: Boolean = false) {
        val asked = query
        val cursor = earlier
        val api = api()
        if (cursor == null || api == null || isReadingEarlier || isEarlierMissing && !isAsked) return
        fun isWanted() = asked == query && cursor == earlier && api()?.pairingId == api.pairingId
        isReadingEarlier = true
        isEarlierMissing = false
        try {
            val found = api.searchChats(asked, before = cursor)
            if (!isWanted()) return
            hits = (hits + found.hits).distinctBy { it.message.id }
            earlier = found.earlier
        } catch (_: LifeError) {
            if (isWanted()) isEarlierMissing = true
        } finally {
            if (asked == query) isReadingEarlier = false
        }
    }

    /** What a chat found by its name opens: its person's chats as one where the list shows them so, else it alone.
     * shortcut: the person is looked for among the rows read; one further down opens alone, until Life names it. */
    fun target(chat: ChatSearch.Chat): ChatTarget =
        list.rows.takeIf { isByPerson() }?.firstOrNull { row -> row.merged?.any { it.ref == chat.ref } == true }?.person
            ?.let { ChatTarget(person = it) } ?: ChatTarget(chat = chat.ref)

    fun forget() {
        query = ""
        isAnswered = false
        problem = null
        named = emptyList()
        hits = emptyList()
        earlier = null
        isReadingEarlier = false
        isEarlierMissing = false
    }

    internal companion object {
        const val TYPING_PAUSE_MILLIS = 150L
        const val NAMED_MAX = 5
    }
}

private val ChatRow.refs: List<String> get() = merged?.map { it.ref } ?: listOfNotNull(ref)

/** A snippet's words in runs, and whether each is a match; one never closed goes to the end. All else is text as written. */
internal fun runsOf(snippet: String): List<Pair<String, Boolean>> = buildList {
    val words = StringBuilder()
    var isMatch = false
    fun end() {
        if (words.isNotEmpty()) add(words.toString() to isMatch)
        words.clear()
    }
    for (letter in snippet) when (letter) {
        MATCH_START, MATCH_END -> {
            end()
            isMatch = letter == MATCH_START
        }
        else -> words.append(letter)
    }
    end()
}

private const val MATCH_START = '\u0002'
private const val MATCH_END = '\u0003'
