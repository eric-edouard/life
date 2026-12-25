package com.ericedouard.life.search

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * What his computer finds, in two steps (ported from iOS `SearchStore.swift`): his messages, Life's answers and
 * the words seen on its screen (`search_chat_messages`, `search_phone` `fast`), then what was said aloud and the screen
 * by meaning (`search_phone` `deep`).
 * While he types, what an earlier read found stays up as long as it still matches, so nothing blinks; a read he typed
 * past applies nothing.
 */
class SearchStore(
    private val scope: CoroutineScope,
    private val searchMessages: suspend (query: String, limit: Int) -> ChatMessageSearchReply?,
    private val searchPhone: suspend (query: String, tier: PhoneSearchReply.Tier, limit: Int) -> PhoneSearchReply?,
    private val pause: suspend (Long) -> Unit = { delay(it) },
    private val onAskLife: (String) -> Unit = {},
) {
    var messages by mutableStateOf<List<ChatMessageSearchReply.Hit>>(emptyList())
        private set
    var turns by mutableStateOf<List<PhoneSearchHit>>(emptyList())
        private set
    var screens by mutableStateOf<List<PhoneSearchHit>>(emptyList())
        private set
    var transcripts by mutableStateOf<List<PhoneSearchHit>>(emptyList())
        private set
    var notices by mutableStateOf<List<String>>(emptyList())
        private set
    var isSearching by mutableStateOf(false)
        private set

    /** His computer gave no answer: what shows is this phone's alone. */
    var hasFailed by mutableStateOf(false)
        private set

    private var activeQuery = ""
    private var job: Job? = null

    /** Searches `raw`; `isRetry` searches the same words again. */
    fun update(raw: String, isOutOfReach: Boolean, isRetry: Boolean = false) {
        val query = raw.trim().take(MAX_QUERY_LENGTH)
        if (query == activeQuery && !isRetry) return
        activeQuery = query
        job?.cancel()
        job = null
        notices = emptyList()
        hasFailed = query.isNotEmpty() && isOutOfReach
        isSearching = query.isNotEmpty() && !isOutOfReach
        if (hasFailed) {
            forgetComputersHits()
        } else {
            keepWhatStillMatches(GlobalSearch.tokens(query))
        }
        if (!isSearching) return
        job = scope.launch {
            pause(DEBOUNCE_MILLIS)
            if (activeQuery != query) return@launch
            search(query)
        }
    }

    /** Hands `raw` to Life directly when reachable and non-empty. Returns true when handed off. */
    fun askLife(raw: String, isOutOfReach: Boolean): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || isOutOfReach) return false
        onAskLife(trimmed)
        return true
    }

    /** Drops all remote state and cancels any in-flight search. */
    fun reset() {
        activeQuery = ""
        job?.cancel()
        job = null
        forgetComputersHits()
        notices = emptyList()
        isSearching = false
        hasFailed = false
    }

    private fun forgetComputersHits() {
        messages = emptyList()
        turns = emptyList()
        screens = emptyList()
        transcripts = emptyList()
    }

    private fun keepWhatStillMatches(tokens: List<String>) {
        messages = messages.filter { GlobalSearch.matches(GlobalSearch.plainSnippet(it.message.snippet), tokens) }
        turns = turns.filter { GlobalSearch.matches("${it.title} ${it.snippet}", tokens) }
        screens = screens.filter { GlobalSearch.matches("${it.title} ${it.snippet}", tokens) }
        transcripts = transcripts.filter { GlobalSearch.matches("${it.title} ${it.snippet}", tokens) }
    }

    private suspend fun search(query: String) {
        val (foundMessages, foundTurns) = coroutineScope {
            val messagesRead = async { safeCall { searchMessages(query, FAST_LIMIT) } }
            val turnsRead = async { safeCall { searchPhone(query, PhoneSearchReply.Tier.FAST, FAST_LIMIT) } }
            messagesRead.await() to turnsRead.await()
        }
        if (activeQuery != query) return
        if (foundMessages == null && foundTurns == null) {
            hasFailed = true
            isSearching = false
            forgetComputersHits()
            return
        }
        if (foundMessages != null) messages = foundMessages.hits
        if (foundTurns != null) {
            turns = foundTurns.hitsOf(PhoneSearchHit.Kind.LIFE_TURN)
            screens = GlobalSearch.merge(foundTurns.hitsOf(PhoneSearchHit.Kind.SCREEN), screens)
        }

        val foundDeep = safeCall { searchPhone(query, PhoneSearchReply.Tier.DEEP, DEEP_LIMIT) }
        if (activeQuery != query) return
        if (foundDeep != null) {
            transcripts = foundDeep.hitsOf(PhoneSearchHit.Kind.TRANSCRIPT)
            screens = GlobalSearch.merge(foundTurns?.hitsOf(PhoneSearchHit.Kind.SCREEN).orEmpty(), foundDeep.hitsOf(PhoneSearchHit.Kind.SCREEN))
            notices = foundDeep.notices.orEmpty()
        }
        isSearching = false
    }

    private suspend inline fun <T> safeCall(block: () -> T?): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        null
    }

    companion object {
        const val DEBOUNCE_MILLIS = 180L
        const val FAST_LIMIT = 12
        const val DEEP_LIMIT = 8
        const val MAX_QUERY_LENGTH = 500
    }
}
