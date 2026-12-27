package com.ericedouard.life.search

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.ReadCache
import com.ericedouard.life.search.PhoneSearchReply.Tier
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable internal data class Opened(val kind: Kind, val ref: String, val title: String)

@Serializable internal data class Recents(val opened: List<Opened> = emptyList(), val searched: List<String> = emptyList()) {
    fun note(raw: String, find: Find? = null): Recents {
        val words = raw.trim()
        if (words.isEmpty()) return this
        val searches = (listOf(words) + searched.filterNot { words.startsWith(it, ignoreCase = true) }).take(4)
        val names = if (find != null && find.kind in listOf(Kind.People, Kind.Matters, Kind.Projects, Kind.Settings)) {
            (listOf(Opened(find.kind, find.ref, find.title)) + opened.filterNot { it.kind == find.kind && it.ref == find.ref }).take(5)
        } else opened
        return Recents(names, searches)
    }
}

internal class SearchStore(
    private val scope: CoroutineScope,
    private val read: suspend (String, Tier) -> PhoneSearchReply?,
    private val cache: ReadCache? = null,
    private val pairing: () -> String? = { null },
    private val revealing: () -> Boolean = { false },
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    val field = TextFieldState()
    val chats = TextFieldState()
    var wantsFocus by mutableStateOf(false)
    var board by mutableStateOf(SearchBoard())
        private set
    private var job: Job? = null
    private var history by mutableStateOf<Recents?>(null)
    val recents: Recents get() = history ?: pairing()?.let { cache?.read(it, HISTORY) }
        ?.let { runCatching { Json.decodeFromString<Recents>(it) }.getOrNull() } ?: Recents()

    fun note(find: Find? = null) {
        if (!revealing()) keep(recents.note(field.text.toString(), find))
    }

    private fun keep(value: Recents) {
        history = value
        pairing()?.let { cache?.write(it, HISTORY, Json.encodeToString(value)) }
    }

    fun clearHistory() {
        history = Recents()
        cache?.clearPrefix(HISTORY)
    }

    fun forget(newPairing: Boolean = false) {
        job?.cancel()
        board = SearchBoard()
        field.clearText()
        chats.clearText()
        wantsFocus = false
        if (newPairing) history = null else clearHistory()
    }

    fun search(raw: String, local: List<Find>, away: Boolean, retry: Boolean = false) {
        val words = raw.trim().take(500)
        if (!retry && words == board.words) return
        job?.cancel()
        board = board.ask(words, local, away)
        if (board.isSettled) return
        job = scope.launch {
            pause(180)
            for (tier in SearchBoard.tiers) launch {
                val reply = try {
                    read(words, tier)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                // A cancelled read can still return, even after he has typed the same words again.
                ensureActive()
                board = if (reply == null) board.fail(tier) else board.receive(tier, reply)
            }
            pause(600)
            ensureActive()
            board = board.showHeld()
            pause(20_000)
            ensureActive()
            for (tier in board.pending) board = board.fail(tier)
        }
    }

    private companion object { const val HISTORY = "search_history" }
}
