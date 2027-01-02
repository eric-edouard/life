package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ReadTo

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.Instant

/**
 * One open chat (the iPhone's `ChatPageStore`): every page read stays while it is open, so scrolling back meets no
 * hole; closed, only its newest page does, in memory, for the next time. A change reads the newest page whole and folds
 * it in, so an edit or a deletion there is never missed. Used from the main thread.
 */
class ChatPageModel(
    private val api: () -> LifeAPI?,
    val target: ChatTarget,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val onClose: (ChatTarget) -> Unit = {},
) {
    /** A read of the page's drafts landed, asked then. */
    internal var onDraftsRead: (askedAtMs: Long) -> Unit = {}
    internal var vaultCapture: () -> ((ChatPageRead) -> Unit)? = { null }

    /** Oldest message first, and the cursor of what comes before it. */
    private data class Held(val messages: List<ChatMessage>, val earlier: String?)

    /** Oldest page first. */
    private var pages by mutableStateOf<List<Held>>(emptyList())
    /** The page after the newest held: he came for an older message. Null: what is held goes to the newest. */
    private var later by mutableStateOf<String?>(null)
    var chat by mutableStateOf<PageChat?>(null)
        private set
    /** Open draft cards on the newest page read. */
    var drafts by mutableStateOf<List<ChatPageDraft>>(emptyList())
        private set
    /** When the newest page was last read live from Life (null until read). */
    var loadedAt by mutableStateOf<Instant?>(null)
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
    /** Cursors already traversed with a successful response: stops stuck/repeating/cyclic pagination loops (`#5418`). */
    private val seenEarlierCursors = mutableSetOf<String>()
    private val seenLaterCursors = mutableSetOf<String>()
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
    /** His taps on this chat. */
    val taps = Taps()
    val marks: ChatRow.Marks? get() = chat?.let { taps.shown(effectiveTarget, it.marks) }
    /** "Show hidden messages", until he leaves. */
    var showsHidden by mutableStateOf(false)
    /** The message `keepRead` last had read. */
    private var readUpTo by mutableStateOf<String?>(null)
    /** The newest reaction to a message of his that landed out of sight, until he sees its message. */
    data class LandedReaction(val message: String, val key: String)
    var reactionOutOfSight by mutableStateOf<LandedReaction?>(null)
        private set
    private var visibleMessageIds: Set<String> = emptySet()

    /** Updates visible message ids; clears `reactionOutOfSight` once its message comes into view. */
    fun noteSeenMessages(ids: Set<String>) {
        visibleMessageIds = ids
        if (reactionOutOfSight?.message in ids) reactionOutOfSight = null
    }

    /** How many times the newest page was read, and at which of them a read of his could not be kept. */
    private var reads by mutableIntStateOf(0)
    private var notKeptAt by mutableIntStateOf(-1)

    private val held by derivedStateOf { pages.flatMap { it.messages }.sortedBy { it.at } }
    /** What the page shows, oldest first: what he hid in Life only when he asks for it. */
    val messages by derivedStateOf { if (showsHidden) held else held.filterNot { it.hidden } }
    private val places by derivedStateOf { held.withIndex().associate { (index, message) -> message.id to index } }
    val hasEarlier: Boolean get() = pages.firstOrNull()?.earlier != null
    val hasLater: Boolean get() = later != null

    fun holds(message: String): Boolean = messages.any { it.id == message }

    /** The newest message id fetched in the background while closed (never marks read). */
    private var prefetched: String? = null

    /** True when this closed chat has not yet loaded or prefetched `newest`. */
    fun needsPrefetch(newest: String): Boolean {
        if (isOpen) return false
        if (prefetched == newest) return false
        if (pages.isNotEmpty() && later == null && held.lastOrNull()?.id == newest) return false
        prefetched = null
        return true
    }

    /** Seeds or refreshes a closed chat from a background prefetch page without opening it or marking anything read. */
    fun seed(page: ChatPageRead) {
        if (isOpen) return
        if (pages.isEmpty()) {
            pages = listOf(Held(page.messages.reversed(), page.earlier))
            later = page.later
            isStart = page.isStart
            isLaterMissing = false
        } else {
            fold(page)
        }
        chat = page.chat
        drafts = page.drafts
        prefetched = page.messages.firstOrNull()?.id
    }

    /** Opens at the newest, or `around` a message: what is held shows until it is read. */
    suspend fun open(around: String? = null) {
        opening++
        prefetched = null
        if (!isOpen) {
            mineAtOpen = null
            // He may have marked it unread since.
            readUpTo = null
        }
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

    /**
     * Target promoted from the loaded `chat` once a message-only `around` link (#5134) resolves its chat, so composer,
     * drafts, replies, edits, typing, and sends all work on the resolved conversation.
     */
    val effectiveTarget: ChatTarget
        get() = target.takeIf { it.chat != null || it.person != null }
            ?: chat?.let { resolved ->
                resolved.ref?.let { ChatTarget(chat = it) }
                    ?: resolved.person?.let { ChatTarget(person = it) }
                    ?: resolved.chats.firstOrNull()?.let { ChatTarget(chat = it) }
            }
            ?: target

    /** Reads the newest page, or the one he came for; whether nothing is left to read again. */
    suspend fun refresh(): Boolean = reading.withLock { readAgain() }

    /** From an older message to the newest page itself, in one read however far; not read, the page stays as it is. */
    suspend fun goToNewest() = reading.withLock { if (isOpen && later != null && wanted == null) readAgain(isToNewest = true) }

    private suspend fun readAgain(isToNewest: Boolean = false): Boolean {
        val around = wanted
        // The later pages bring the rest.
        if (around == null && later != null && !isToNewest) {
            problem = null
            return true
        }
        val queryTarget = effectiveTarget
        if (around == null && queryTarget.chat == null && queryTarget.person == null) {
            problem = "Couldn’t find that message."
            return false
        }
        val saved = taps.saved()
        val includeHidden = showsHiddenInLife()
        val capture = if (isOpen && !includeHidden && !showsHidden) vaultCapture() else null
        val epoch = hiddenEpoch()
        val askedAtMs = System.currentTimeMillis()
        val (page, why) = read { readChatPage(queryTarget, around = around, includeHidden = includeHidden) } ?: return !isOpen
        if (epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return !isOpen
        problem = why
        if (page == null) return false
        wanted = null
        // Life answers the same for a message it does not have, with none or with the chat's calls alone: what he reads stays.
        if (around != null && page.messages.none { it.id == around && !it.hidden }) {
            if (target.chat == null && target.person == null && page.chat.ref == null) {
                problem = "Couldn’t find that message."
                return false
            }
            chat = page.chat
            return readAgain()
        }
        if (isOpen && !showsHidden) capture?.invoke(page)
        if (around == null) fold(page) else replace(page)
        chat = page.chat
        if (around == null) {
            drafts = page.drafts
            onDraftsRead(askedAtMs)
        }
        loadedAt = Instant.now()
        reads++
        taps.settle(saved)
        val resolvedTarget = effectiveTarget
        mineAtOpen = mineAtOpen ?: page.chat.merged?.mapNotNull { member -> member.mine?.let { member.ref to it } }?.toMap()
            ?: listOfNotNull(resolvedTarget.chat?.let { ref -> page.readThrough.mine?.let { ref to it } }).toMap()
        resolvedTarget.chat?.let { noteReach(it, page.readThrough) }
        return true
    }

    /** What a poll told (null: anything may have changed); whether it could be read. */
    suspend fun follow(facts: List<ChatChanges.Fact>?): Boolean {
        if (!isOpen) return true
        val chats = chat?.chats ?: listOfNotNull(target.chat)
        val mine = facts?.filter { "reread" in it.changes || "annotations" in it.changes || it.chat in chats } ?: return refresh()
        for (fact in mine) if (fact.chat != null) fact.readThrough?.let { noteReach(fact.chat, it) }
        val shouldRead = problem != null || mine.any { fact -> fact.changes.any { it !in READS_NOTHING } }
        if (shouldRead) prefetched = null
        return if (shouldRead) refresh() else true
    }

    /** The page before the oldest held. One that failed waits for his Try again (`isAsked`). */
    suspend fun readEarlier(isAsked: Boolean = false) {
        if (!isOpen || isReadingEarlier || isEarlierMissing && !isAsked) return
        isReadingEarlier = true
        try {
            reading.withLock {
                val cursor = pages.firstOrNull()?.earlier ?: return
                if (cursor in seenEarlierCursors) {
                    pages = listOf(pages.first().copy(earlier = null)) + pages.drop(1)
                    return
                }
                val includeHidden = showsHiddenInLife()
                val capture = if (isOpen && !includeHidden && !showsHidden) vaultCapture() else null
                val epoch = hiddenEpoch()
                val (page) = read { readChatPage(effectiveTarget, before = cursor, includeHidden = includeHidden) } ?: return
                if (epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return
                isEarlierMissing = page == null
                if (page == null) return
                if (isOpen && !showsHidden) capture?.invoke(page)
                val added = new(page)
                val nextCursor = paginationNextCursor(cursor, page.earlier, added.size, seenEarlierCursors)
                seenEarlierCursors += cursor
                pages = if (added.isEmpty()) {
                    listOf(pages.first().copy(earlier = nextCursor)) + pages.drop(1)
                } else {
                    listOf(Held(added, nextCursor)) + pages
                }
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
                if (cursor in seenLaterCursors) {
                    later = null
                    return
                }
                val includeHidden = showsHiddenInLife()
                val capture = if (isOpen && !includeHidden && !showsHidden) vaultCapture() else null
                val epoch = hiddenEpoch()
                val (page) = read { readChatPage(effectiveTarget, after = cursor, includeHidden = includeHidden) } ?: return
                if (epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return
                isLaterMissing = page == null
                if (page == null) return
                if (isOpen && !showsHidden) capture?.invoke(page)
                val added = new(page)
                val nextCursor = paginationNextCursor(cursor, page.later, added.size, seenLaterCursors)
                seenLaterCursors += cursor
                if (added.isNotEmpty()) pages += Held(added, page.earlier)
                later = nextCursor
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
        showsHidden = false
        onClose(target)
        if (later != null) drop()
        if (pages.size > 1) {
            isStart = false
            pages = pages.takeLast(1)
            seenEarlierCursors.clear()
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

    /** Its chats, newest first, each up to its own newest message: one held here, or the one a person's chat says it has. */
    val readTo: List<ReadTo>
        get() {
            val chat = chat ?: return emptyList()
            fun newest(ref: String) = held.lastOrNull { it.chat == ref && it.isOf(ref) }
            return chat.merged?.sortedByDescending { it.last.at }?.map { member ->
                ReadTo(member.ref, newest(member.ref)?.takeIf { it.at >= member.last.at }?.id ?: member.last.id)
            } ?: chat.chats.mapNotNull { ref -> newest(ref)?.let { ReadTo(ref, it.id) } }
        }

    /** The receipts reading it sends: one per chat that allows one, by that chat's own switch. */
    val receipts: List<ReadReceipt>
        get() {
            val chat = chat ?: return emptyList()
            chat.merged?.let { members -> return members.mapNotNull { readReceipt(it.ref, it.lastIncoming?.id, it.signals, it.takes) } }
            val ref = chat.ref ?: return emptyList()
            return listOfNotNull(readReceipt(ref, held.lastOrNull { !it.fromMe && it.chat == ref && it.isOf(ref) }?.id, chat.signals, chat.takes))
        }

    /**
     * Has the chat read as he sees its newest message (`isOnScreen`), for as long as this runs: while the page is in
     * front. Each newest message once, and not twice within `READ_EVERY_MILLIS`; one that could not be kept (`read`
     * false) waits for the chat to be read again.
     */
    suspend fun keepRead(
        isOnScreen: (String) -> Boolean, pause: suspend (Long) -> Unit = { delay(it) }, read: suspend (List<ReadTo>, List<ReadReceipt>) -> Boolean,
    ) {
        while (true) {
            val newest = snapshotFlow { newestSeen(isOnScreen) }.filterNotNull().first()
            // Begun, it is seen to its end: he may leave at once.
            withContext(NonCancellable) {
                val was = readUpTo
                readUpTo = newest
                if (!read(readTo, receipts)) {
                    if (readUpTo == newest) readUpTo = was
                    notKeptAt = reads
                }
            }
            pause(READ_EVERY_MILLIS)
        }
    }

    /** Its newest message, on screen and not had read yet. Read since he opened it: what was held before may be old. */
    private fun newestSeen(isOnScreen: (String) -> Boolean): String? {
        if (!isOpen || mineAtOpen == null || isLookingFor || hasLater || notKeptAt == reads) return null
        val drawn = messages.lastOrNull() ?: return null
        return held.last().id.takeIf { it != readUpTo && isOnScreen(drawn.id) }
    }

    /** A call from the phone's own log shows in a chat and is not its message. */
    private fun ChatMessage.isOf(chat: String) = id.startsWith("msg:${sourceOf(chat)}|")

    /** Shown so at once; Life's next read decides. */
    fun setHidden(message: String, isHidden: Boolean) {
        pages = pages.map { page -> page.copy(messages = page.messages.map { if (it.id == message) it.copy(hidden = isHidden) else it }) }
    }

    fun setPersonNotify(level: String?) {
        chat = chat?.run { copy(personNotify = personNotify?.copy(notify = level)) }
    }

    private fun noteReach(chat: String, now: ReadThrough) {
        val was = reached[chat]
        reached = reached + (chat to ReadThrough(theirs = now.theirs ?: was?.theirs, delivered = now.delivered ?: was?.delivered))
    }

    private fun new(page: ChatPageRead) = page.messages.reversed().filter { it.id !in places }

    /** The newest page over what is held: its own range is as it says, what is older stays. With nothing in common it
     * takes the place of all, so there is never a hole. */
    private fun fold(page: ChatPageRead) {
        val prevById = held.associateBy { it.id }
        val fresh = page.messages.map { it.id }.toSet()
        val start = if (page.earlier == null) Instant.MIN else page.messages.minOfOrNull { it.at } ?: Instant.MAX
        // Several can share the range's first second, some of them on the page before it.
        val kept = if (held.none { it.id in fresh }) emptyList()
        else pages.map { old -> old.copy(messages = old.messages.filter { it.id !in fresh && it.at <= start }) }
        if (kept.all { it.messages.isEmpty() }) {
            replace(page)
        } else {
            pages = kept.dropLast(1) + kept.last().run { copy(messages = messages + page.messages.reversed()) }
            later = page.later
            isLaterMissing = false
        }
        detectOutOfSightReaction(prevById, page.messages)
    }

    internal fun detectOutOfSightReaction(prevById: Map<String, ChatMessage>, refreshed: List<ChatMessage>) {
        // Detect reactions from someone else that landed on the owner's messages out of sight.
        for (message in refreshed) {
            if (!message.fromMe) continue
            val before = prevById[message.id] ?: continue
            val key = newReactionKey(before, message) ?: continue
            if (message.id !in visibleMessageIds) {
                reactionOutOfSight = LandedReaction(message.id, key)
                break
            }
        }
    }

    private fun replace(page: ChatPageRead) {
        seenEarlierCursors.clear()
        seenLaterCursors.clear()
        pages = listOf(Held(page.messages.reversed(), page.earlier))
        later = page.later
        isLaterMissing = false
        isStart = page.isStart
    }

    private fun drop() {
        seenEarlierCursors.clear()
        seenLaterCursors.clear()
        isEarlierMissing = false
        isLaterMissing = false
        pages = emptyList()
        later = null
        isStart = false
        drafts = emptyList()
        reactionOutOfSight = null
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
        const val READ_EVERY_MILLIS = 2_000L
    }
}

/**
 * Pure runaway-pagination guard (`#5418`): stops when a page gives no next cursor, repeats the current cursor,
 * loops back to an already-seen cursor, or returns zero new messages.
 */
internal fun paginationNextCursor(
    currentCursor: String,
    nextCursor: String?,
    addedCount: Int,
    seenCursors: Set<String>,
): String? {
    if (addedCount <= 0 || nextCursor.isNullOrBlank()) return null
    if (nextCursor == currentCursor || nextCursor in seenCursors) return null
    return nextCursor
}
