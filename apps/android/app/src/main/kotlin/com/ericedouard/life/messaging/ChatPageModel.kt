package com.ericedouard.life.messaging

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ChatChanges
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatPageRead
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ReadThrough
import com.ericedouard.life.connector.readChatPage
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant

/**
 * One open chat (the iPhone's `ChatPageStore`): every page read stays while it is open, so scrolling back meets no
 * hole; closed, only its newest page does, in memory, for the next time. A change reads the newest page whole and folds
 * it in, so an edit or a deletion there is never missed. It only reads: opening a chat marks nothing read. Used from the main thread.
 */
class ChatPageModel(private val api: () -> LifeAPI?, val target: ChatTarget) {
    /** Oldest message first, and the cursor of what comes before it. */
    private data class Held(val messages: List<ChatMessage>, val earlier: String?)

    /** Oldest page first. */
    private var pages by mutableStateOf<List<Held>>(emptyList())
    /** The page after the newest held: he came for an older message. Null: what is held goes to the newest. */
    private var later by mutableStateOf<String?>(null)
    var chat by mutableStateOf<PageChat?>(null)
        private set
    var isStart by mutableStateOf(false)
        private set
    var isOpen = false
        private set
    var isReadingEarlier by mutableStateOf(false)
        private set
    private var isReadingLater = false
    /** The page after the newest held did not come. */
    var isLaterMissing by mutableStateOf(false)
        private set
    /** The page before the oldest held did not come. */
    var isEarlierMissing by mutableStateOf(false)
        private set
    /** Why the last read of the newest page, or of the one he came for, failed. */
    var problem by mutableStateOf<String?>(null)
        private set
    /** The message he came for, until it was read. */
    private var wanted by mutableStateOf<String?>(null)
    val isLookingFor: Boolean get() = wanted != null
    /** Each opening's number: an answer to an earlier one changes nothing. */
    private var opening = 0
    /** How far he had read each chat when he opened it. */
    private var mineAtOpen by mutableStateOf<Map<String, String>?>(null)
    /** Per chat, how far the other side got in his messages. */
    private var reached by mutableStateOf<Map<String, ReadThrough>>(emptyMap())
    private val reading = Mutex()

    private val held by derivedStateOf { pages.flatMap { it.messages }.sortedBy { it.at } }
    /** What the page shows, oldest first: not what he hid in Life. */
    val messages by derivedStateOf { held.filterNot { it.hidden } }
    private val places by derivedStateOf { held.withIndex().associate { (index, message) -> message.id to index } }
    val hasEarlier: Boolean get() = pages.firstOrNull()?.earlier != null
    val hasLater: Boolean get() = later != null

    fun holds(message: String): Boolean = messages.any { it.id == message }

    /** Opens at the newest, or `around` a message: what is held shows until it is read. */
    suspend fun open(around: String? = null) {
        opening++
        if (!isOpen) mineAtOpen = null
        isOpen = true
        if (around != null && holds(around)) return
        wanted = around
        if (around == null && later != null) drop()
        refresh()
    }

    /** A message not held, found from the page he is on; whether it is there now. Not found, the page stays as it was. */
    suspend fun find(message: String): Boolean {
        open(around = message)
        if (wanted == message) wanted = null
        return holds(message)
    }

    /** Reads the newest page, or the one he came for; whether nothing is left to read again. */
    suspend fun refresh(): Boolean = reading.withLock { readAgain() }

    private suspend fun readAgain(): Boolean {
        val around = wanted
        // The later pages bring the rest.
        if (around == null && later != null) {
            problem = null
            return true
        }
        val (page, why) = read { readChatPage(target, around = around) } ?: return !isOpen
        problem = why
        if (page == null) return false
        wanted = null
        // Life answers the same for a message it does not have, with none or with the chat's calls alone: what he reads stays.
        if (around != null && page.messages.none { it.id == around && !it.hidden }) return readAgain()
        if (around == null) fold(page) else replace(page)
        chat = page.chat
        mineAtOpen = mineAtOpen ?: page.chat.merged?.mapNotNull { member -> member.mine?.let { member.ref to it } }?.toMap()
            ?: listOfNotNull(target.chat?.let { ref -> page.readThrough.mine?.let { ref to it } }).toMap()
        target.chat?.let { noteReach(it, page.readThrough) }
        return true
    }

    /** What a poll told (null: anything may have changed); whether it could be read. */
    suspend fun follow(facts: List<ChatChanges.Fact>?): Boolean {
        if (!isOpen) return true
        val chats = chat?.chats ?: listOfNotNull(target.chat)
        val mine = facts?.filter { "reread" in it.changes || it.chat in chats } ?: return refresh()
        for (fact in mine) if (fact.chat != null) fact.readThrough?.let { noteReach(fact.chat, it) }
        return if (problem != null || mine.any { fact -> fact.changes.any { it !in READS_NOTHING } }) refresh() else true
    }

    /** The page before the oldest held. One that failed waits for his Try again (`isAsked`). */
    suspend fun readEarlier(isAsked: Boolean = false) {
        if (!isOpen || isReadingEarlier || isEarlierMissing && !isAsked) return
        isReadingEarlier = true
        try {
            reading.withLock {
                val cursor = pages.firstOrNull()?.earlier ?: return
                val (page) = read { readChatPage(target, before = cursor) } ?: return
                isEarlierMissing = page == null
                if (page == null) return
                pages = listOf(Held(new(page), page.earlier)) + pages
                isStart = page.isStart
            }
        } finally {
            isReadingEarlier = false
        }
    }

    /** The page after the newest held. One that failed waits for his Try again (`isAsked`). */
    suspend fun readLater(isAsked: Boolean = false) {
        if (!isOpen || isReadingLater || isLaterMissing && !isAsked) return
        isReadingLater = true
        try {
            reading.withLock {
                val cursor = later ?: return
                val (page) = read { readChatPage(target, after = cursor) } ?: return
                isLaterMissing = page == null
                if (page == null) return
                pages += Held(new(page), page.earlier)
                later = page.later
            }
        } finally {
            isReadingLater = false
        }
    }

    /** He left it, and no other page shows it. */
    fun close() {
        opening++
        isOpen = false
        wanted = null
        isEarlierMissing = false
        if (later != null) drop()
        if (pages.size > 1) {
            isStart = false
            pages = pages.takeLast(1)
        }
    }

    /** The first message he had not read as he opened it, of each chat: "New messages" stands over it. */
    val firstUnread: Set<String> by derivedStateOf {
        mineAtOpen.orEmpty().mapNotNull { (chat, mine) ->
            // Hidden ones too: he may have read up to one he hid since.
            val own = held.filter { it.chat == chat }
            val index = own.indexOfFirst { it.id == mine }
            // Read up to before what is held: all of it is new, unless he came for an older message.
            if (index < 0 && (later != null || isStart)) null
            else own.drop(index + 1).firstOrNull { !it.fromMe && !it.hidden }?.id
        }.toSet()
    }

    /** How far his `message` got: `sent`, `delivered` or `read`; null for anyone else's. */
    fun delivery(message: ChatMessage): String? {
        if (!message.fromMe) return null
        val place = places[message.id] ?: return message.delivery
        val far = reached[message.chat]
        fun isBy(bound: String?) = bound?.let(places::get)?.let { place <= it } == true
        return if (isBy(far?.theirs)) "read" else if (isBy(far?.delivered)) "delivered" else message.delivery ?: "sent"
    }

    private fun noteReach(chat: String, now: ReadThrough) {
        val was = reached[chat]
        reached = reached + (chat to ReadThrough(theirs = now.theirs ?: was?.theirs, delivered = now.delivered ?: was?.delivered))
    }

    private fun new(page: ChatPageRead) = page.messages.reversed().filter { it.id !in places }

    /** The newest page over what is held: its own range is as it says, what is older stays. With nothing in common it
     * takes the place of all, so there is never a hole. */
    private fun fold(page: ChatPageRead) {
        val fresh = page.messages.map { it.id }.toSet()
        val start = if (page.earlier == null) Instant.MIN else page.messages.minOfOrNull { it.at } ?: Instant.MAX
        // Several can share the range's first second, some of them on the page before it.
        val kept = if (held.none { it.id in fresh }) emptyList()
        else pages.map { old -> old.copy(messages = old.messages.filter { it.id !in fresh && it.at <= start }) }
        if (kept.all { it.messages.isEmpty() }) return replace(page)
        pages = kept.dropLast(1) + kept.last().run { copy(messages = messages + page.messages.reversed()) }
    }

    private fun replace(page: ChatPageRead) {
        pages = listOf(Held(page.messages.reversed(), page.earlier))
        later = page.later
        isLaterMissing = false
        isStart = page.isStart
    }

    private fun drop() {
        isEarlierMissing = false
        isLaterMissing = false
        pages = emptyList()
        later = null
        isStart = false
    }

    /** What `ask` answered, or why it failed; null when he left or paired another Life meanwhile. */
    private suspend fun read(ask: suspend LifeAPI.() -> ChatPageRead): Pair<ChatPageRead?, String?>? {
        val api = api() ?: return null
        val mine = opening
        val answer = try {
            api.ask() to null
        } catch (e: LifeError) {
            null to e.reason
        }
        return answer.takeIf { mine == opening && api()?.pairingId == api.pairingId }
    }

    private companion object {
        val READS_NOTHING = setOf("typing", "receipt", "networkReach")
    }
}
