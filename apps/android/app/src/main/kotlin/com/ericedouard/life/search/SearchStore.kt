package com.ericedouard.life.search

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.search.PhoneSearchReply.Tier
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable internal data class Opened(val kind: Kind, val ref: String, val title: String)

@Serializable internal data class Recents(val opened: List<Opened> = emptyList(), val searched: List<String> = emptyList(), val hidden: Set<String> = emptySet()) {
    fun note(raw: String, find: Find? = null): Recents {
        val words = raw.trim()
        if (GlobalSearch.tokens(words).isEmpty()) return this
        val searches = (listOf(words) + searched.filterNot { words.startsWith(it, ignoreCase = true) }).take(4)
        val names = if (find != null && find.kind in listOf(Kind.People, Kind.Matters, Kind.Projects, Kind.Settings)) {
            (listOf(Opened(find.kind, find.ref, find.title)) + opened.filterNot { it.kind == find.kind && it.ref == find.ref }).take(5)
        } else opened
        return copy(opened = names, searched = searches)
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
    var selectedKind by mutableStateOf<Kind?>(null)
    var wantsFocus by mutableStateOf(false)
    var board by mutableStateOf(SearchBoard())
        private set
    private var job: Job? = null
    /** Looking through what this phone holds for his newest words. What is up stays until it is done. */
    private var looking: Job? = null
    /** What this phone holds now, to look through again for his words as Life's memory spells them. */
    private var look: suspend (String) -> List<Find> = { emptyList() }
    private var retries = false
    /** Life's answers as [GlobalSearch.held] read them. */
    private var turns = HashMap<String, GlobalSearch.HeldTurn>()
    /** One look at a time in [turns]: a cancelled one is out before the next begins. */
    private val reading = Mutex()
    var recents by mutableStateOf(Recents())
        private set
    private var loaded = false

    fun loadHistory() {
        if (loaded) return
        val id = pairing() ?: return
        recents = cache?.read(id, HISTORY)?.let { runCatching { Json.decodeFromString<Recents>(it) }.getOrNull() } ?: Recents()
        loaded = true
    }

    fun note(find: Find? = null) {
        if (revealing()) return
        loadHistory()
        keep(recents.note(field.text.toString().take(500), find))
    }

    private fun keep(value: Recents) {
        recents = value
        pairing()?.let { cache?.write(it, HISTORY, Json.encodeToString(value)) }
    }

    /** The sources, people and matters he hid, here or on his computer: one more, and nothing found before stays. */
    fun followHidden(hidden: Set<String>) {
        loadHistory()
        if (hidden == recents.hidden) return
        if (!recents.hidden.containsAll(hidden)) forget()
        keep(recents.copy(hidden = hidden))
        loaded = true
    }

    fun clearHistory() {
        recents = Recents(hidden = recents.hidden)
        cache?.clearPrefix(HISTORY)
    }

    fun forget() {
        job?.cancel()
        looking?.cancel()
        look = { emptyList() }
        retries = false
        // Another one: a look on its way out still writes to the last.
        turns = HashMap()
        board = SearchBoard()
        field.clearText()
        chats.clearText()
        wantsFocus = false
        selectedKind = null
        clearHistory()
        recents = Recents()
        loaded = false
    }

    /** Searches [raw] once [held] looked through what this phone holds. Only the newest look counts, a retry's too. */
    fun search(
        raw: String, away: Boolean, retry: Boolean, directory: Directory,
        held: suspend (String, MutableMap<String, GlobalSearch.HeldTurn>) -> List<Find>,
    ) {
        looking?.cancel()
        // A retry typed or read past before it began is still owed.
        retries = retries || retry
        fun start(local: List<Find>, meant: List<Find> = emptyList()) {
            val again = retries
            retries = false
            search(raw, local, away, again, directory, meant)
        }
        val kept = turns
        val through: suspend (String) -> List<Find> = { words -> reading.withLock { held(words, kept) } }
        look = through
        if (GlobalSearch.tokens(raw).isEmpty()) return start(emptyList())
        looking = scope.launch {
            val local = through(raw)
            // The same words, more of his life read since: looked through as Life spells them too.
            val spelled = board.spelled.takeIf { raw.trim() == board.words }.orEmpty()
            val meant = if (spelled.isEmpty()) emptyList() else through(spelled.joinToString(" "))
            ensureActive()
            start(local, meant)
        }
    }

    fun search(
        raw: String, local: List<Find>, away: Boolean, retry: Boolean = false, directory: Directory = Directory.Here,
        meant: List<Find> = emptyList(),
    ) {
        val words = raw.trim().take(500)
        if (!retry && words == board.words) {
            if (words.isNotEmpty()) board = board.addLocal(local, directory, meant)
            return
        }
        job?.cancel()
        if (words != board.words) selectedKind = null
        board = board.ask(words, local, away, directory)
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
                val said = reply?.spelled?.let { look(it) }.orEmpty()
                // A cancelled read can still return, even after he has typed the same words again.
                ensureActive()
                board = if (reply == null) board.fail(tier) else board.receive(tier, reply, said)
            }
            pause(600)
            ensureActive()
            board = board.showHeld()
            pause(20_000)
            ensureActive()
            for (tier in board.pending) board = board.fail(tier)
            board = board.missDirectory()
        }
    }

    private companion object { const val HISTORY = "search_history" }
}
