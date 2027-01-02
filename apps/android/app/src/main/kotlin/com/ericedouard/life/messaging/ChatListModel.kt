package com.ericedouard.life.messaging

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.Instant

/** Which rows a list has: one per person or per app's chat, of these networks (null: all). */
data class ChatListShape(val isByPerson: Boolean = false, val sources: List<String>? = null) {
    /** As Life's own list decides it. */
    fun takes(row: ChatRow) = sources == null || row.source in sources || row.merged?.any { it.source in sources } == true
}

/**
 * A list of his chats (`read_chat_list`), page after page as he scrolls. One read at a time. A change of any chat is a
 * new version of the whole list, so a read that finds one reads every page shown again and swaps them at once: no chat
 * is ever twice on it, nor between two pages. A read that fails leaves the list as it was. Another `shape` shows what is
 * held of it until its own read. Used from the main thread.
 */
class ChatListModel(
    private val api: () -> LifeAPI?,
    val isArchived: Boolean,
    private val cache: ReadCache? = null,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val shape: () -> ChatListShape,
) {
    private var pages by mutableStateOf<List<ChatList>>(emptyList())
    /** The shape `pages` were read in. */
    private var shapeRead by mutableStateOf(ChatListShape())
    /** The last pages read of every network. */
    private var every by mutableStateOf<List<ChatList>>(emptyList())
    /** True when what is shown came from last launch's offline metadata cache and no live read has landed yet. */
    var isStaleFromCache by mutableStateOf(false)
        private set
    private val reading = Mutex()
    /** His taps on its rows. */
    val taps = Taps()

    init {
        hydrateFromCache()
    }

    /** Restores the last launch's metadata-only first page as stale until a live read arrives. */
    fun hydrateFromCache() {
        if (isArchived || showsHiddenInLife() || pages.isNotEmpty() || cache == null) return
        val pairingId = api()?.pairingId ?: return
        val text = cache.read(pairingId, CACHE_NAME) ?: return
        val cached = runCatching { LifeAPI.json.decodeFromString<ChatList>(text).withoutMessageWords() }.getOrNull() ?: return
        pages = listOf(cached)
        every = listOf(cached)
        shapeRead = ChatListShape()
        isStaleFromCache = true
    }

    /** Whether Life has answered for the shape asked: only then is an empty list a fact. */
    val isShapeRead: Boolean get() = pages.isNotEmpty() && shapeRead == shape()
    val rows by derivedStateOf {
        val asked = shape()
        val held = if (shapeRead == asked) pages else every
        val rows = held.flatMap { it.chats }.distinctBy { it.key }.filter(asked::takes).map { it to taps.shown(it) }
            // One he just archived, or took back, is on the other list.
            .filter { (row, shown) -> shown.marks.archived == row.marks.archived || shown.marks.archived == isArchived }
        val (pinned, others) = rows.partition { (row, shown) -> row.marks.pinned == null && shown.marks.pinned != null }
        (pinned + others).map { it.second }
    }
    /** The newest page, for the counts and the networks; null until one was read. */
    val newest: ChatList? get() = pages.firstOrNull()
    /** When the chat list was last read live from Life (null when only hydrated from offline cache). */
    var loadedAt by mutableStateOf<Instant?>(null)
        private set
    /** The tab's count: Life's own. None without a network, whatever it says. */
    val unreadChats: Int get() = newest?.takeIf { it.networks.isNotEmpty() }?.unreadChats ?: 0
    var isReadingEarlier by mutableStateOf(false)
        private set
    /** The next page did not come. */
    var isEarlierMissing by mutableStateOf(false)
        private set
    /** Why the last read of what is shown failed. */
    var problem by mutableStateOf<String?>(null)
        private set
    private var failuresInARow by mutableIntStateOf(0)
    private val seenEarlierCursors = mutableSetOf<String>()
    /** Why the rows shown may be old: cached from last launch, or repeated failures. */
    val staleBecause: String?
        get() = when {
            problem != null && pages.isNotEmpty() && (failuresInARow > 1 || !isShapeRead || isStaleFromCache) -> problem
            isStaleFromCache && pages.isNotEmpty() -> "Waiting for your computer to answer."
            else -> null
        }

    /** Reads what is shown again; whether it could. */
    suspend fun refresh(): Boolean = reading.withLock {
        val api = api() ?: return@withLock false
        val asked = shape()
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        val held = pages.takeIf { asked == shapeRead && !isStaleFromCache && !includeHidden }.orEmpty()
        val saved = taps.saved()
        val read = attempt(api) {
            val newest = api.readChatList(isArchived, asked.isByPerson, asked.sources, held = held.firstOrNull(), includeHidden = includeHidden)
            if (newest === held.firstOrNull()) return@attempt held
            buildList {
                add(newest)
                while (size < held.size) add(api.readChatList(isArchived, asked.isByPerson, asked.sources, before = last().earlier ?: break, includeHidden = includeHidden))
            }
        } ?: return@withLock false
        if (epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return@withLock false
        // He left the tab meanwhile (`keepNewest`).
        seenEarlierCursors.clear()
        pages = if (held.isNotEmpty() && pages.size < held.size) read.take(1) else read
        shapeRead = asked
        isStaleFromCache = false
        loadedAt = Instant.now()
        taps.settle(saved)
        if (asked.sources == null) every = pages
        // Offline launch cache: first page of the default unarchived list only, stripped of message words, never when revealed.
        if (!isArchived && !includeHidden && asked == ChatListShape() && cache != null && !showsHiddenInLife() && epoch == hiddenEpoch()) {
            runCatching { LifeAPI.json.encodeToString(read.first().withoutMessageWords()) }
                .getOrNull()?.let { cache.write(api.pairingId, CACHE_NAME, it) }
        }
        isEarlierMissing = false
        true
    }

    /** The row `key` is the last on screen: near the end, the next page is read. */
    suspend fun reached(key: String) {
        if (isNearEnd(key)) readEarlier { isNearEnd(key) }
    }

    /** The next page, his Try again too. `isWanted`: still, once what was being read is. */
    suspend fun readEarlier(isWanted: () -> Boolean = { true }): Unit = reading.withLock {
        val cursor = pages.lastOrNull()?.earlier
        val api = api()
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        if (cursor == null || api == null || !isWanted()) return@withLock
        if (cursor in seenEarlierCursors) {
            pages = pages.dropLast(1) + pages.last().copy(earlier = null)
            return@withLock
        }
        isReadingEarlier = true
        isEarlierMissing = false
        val read = try {
            api.readChatList(isArchived, shapeRead.isByPerson, shapeRead.sources, before = cursor, includeHidden = includeHidden)
        } catch (_: LifeError) {
            null
        } finally {
            isReadingEarlier = false
        }
        // Paired again meanwhile, reveal mode/epoch changed, or he left the tab (`keepNewest`): it would follow nothing.
        if (api()?.pairingId != api.pairingId || pages.lastOrNull()?.earlier != cursor || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return@withLock
        if (read == null) {
            isEarlierMissing = true
            return@withLock
        }
        val existingKeys = pages.flatMapTo(mutableSetOf()) { page -> page.chats.map { it.key } }
        val addedCount = read.chats.count { it.key !in existingKeys }
        val nextCursor = paginationNextCursor(cursor, read.earlier, addedCount, seenEarlierCursors)
        seenEarlierCursors += cursor
        pages = if (addedCount <= 0) {
            pages.dropLast(1) + pages.last().copy(earlier = nextCursor)
        } else {
            pages + read.copy(earlier = nextCursor)
        }
    }

    /** One that failed waits for his tap, or for the list to be read again. */
    private fun isNearEnd(key: String): Boolean {
        // Another shape's rows, until its own are read.
        if (!isShapeRead || isEarlierMissing || pages.last().earlier == null) return false
        return rows.indexOfFirst { it.key == key } >= rows.size - FROM_END
    }

    /** He is elsewhere: only the newest page is kept up to date, however far down he went. */
    fun keepNewest() {
        pages = pages.take(1)
        every = every.take(1)
        seenEarlierCursors.clear()
        isEarlierMissing = false
    }

    /** Clears all in-memory pages and optionally disk cache after a hide/reveal reset (#5468). */
    fun purgeInMemoryAndDisk(clearDisk: Boolean = true) {
        pages = emptyList()
        every = emptyList()
        seenEarlierCursors.clear()
        loadedAt = null
        isEarlierMissing = false
        isStaleFromCache = false
        taps.forget()
        problem = null
        failuresInARow = 0
        if (clearDisk) cache?.clear()
    }

    fun forget() {
        pages = emptyList()
        loadedAt = null
        seenEarlierCursors.clear()
        isEarlierMissing = false
        isStaleFromCache = false
        every = emptyList()
        taps.forget()
        problem = null
        failuresInARow = 0
        cache?.dropOthers()
    }

    /** What `read` answered; null when it failed, or when another Life was paired meanwhile. */
    private suspend fun <T> attempt(api: LifeAPI, read: suspend () -> T): T? {
        val (answer, error) = try {
            read() to null
        } catch (e: LifeError) {
            null to e
        }
        if (api()?.pairingId != api.pairingId) return null
        problem = error?.reason
        failuresInARow = if (error == null) 0 else failuresInARow + 1
        return answer
    }

    companion object {
        const val CACHE_NAME = "chat_list.json"
        private const val FROM_END = 15
    }
}

/** The pictures of the chats on screen, the last `KEPT` he scrolled past. */
class ChatPictures(private val api: () -> LifeAPI?, private val decode: (ByteArray) -> ImageBitmap? = ::pictureOf) {
    private val shown = mutableStateMapOf<String, ImageBitmap>()
    /** Every id asked, the last wanted last. One Life had no picture for is here only, and not asked again. */
    private val wanted = LinkedHashSet<String>()
    private val reading = Mutex()

    operator fun get(id: String?): ImageBitmap? = shown[id]

    /** Reads the ones of `ids` not read yet. One that failed is asked again the next time it is wanted. */
    suspend fun want(ids: List<String>): Unit = reading.withLock {
        val api = api() ?: return@withLock
        // One id Life would refuse, and it refuses them all.
        val asked = ids.filter(PICTURE_ID::matches).distinct()
        val missing = asked.filterNot(wanted::contains)
        for (batch in missing.chunked(PICTURES_AT_ONCE)) {
            val read = try {
                api.readPictures(batch)
            } catch (_: LifeError) {
                return@withLock
            }
            val pictures = withContext(Dispatchers.Default) { read.mapNotNull { (id, bytes) -> decode(bytes)?.let { id to it } } }
            if (api()?.pairingId != api.pairingId) return@withLock
            wanted += batch
            shown += pictures
        }
        wanted -= asked.toSet()
        wanted += asked
        val gone = wanted.take((wanted.size - KEPT).coerceAtLeast(0)).toSet()
        wanted -= gone
        shown -= gone
    }

    fun forget() {
        shown.clear()
        wanted.clear()
    }

    internal companion object {
        const val KEPT = 200
        val PICTURE_ID = Regex("[0-9a-f]{32}")
    }
}
