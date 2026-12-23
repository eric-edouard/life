package com.ericedouard.life.messaging

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.connector.ChatList
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.PICTURES_AT_ONCE
import com.ericedouard.life.connector.readChatList
import com.ericedouard.life.connector.readPictures
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** His chats, in memory only: closing the app forgets them (`SECURITY.md` lists no chat among what this phone keeps). */
class Chats(api: () -> LifeAPI?, isByPerson: () -> Boolean) {
    val list = ChatListModel(api, isArchived = false, isByPerson)
    val archived = ChatListModel(api, isArchived = true, isByPerson)
    val pictures = ChatPictures(api)

    /** Paired again, or no more: nothing of the last Life stays. */
    fun forget() {
        list.forget()
        archived.forget()
        pictures.forget()
    }
}

/**
 * A list of his chats (`read_chat_list`), page after page as he scrolls. One read at a time. A change of any chat is a
 * new version of the whole list, so a read that finds one reads every page shown again and swaps them at once: no chat
 * is ever twice on it, nor between two pages. A read that fails leaves the list as it was. Used from the main thread.
 */
class ChatListModel(private val api: () -> LifeAPI?, val isArchived: Boolean, private val isByPerson: () -> Boolean) {
    private var pages by mutableStateOf<List<ChatList>>(emptyList())
    private var isReadByPerson = false
    private val reading = Mutex()

    val rows by derivedStateOf { pages.flatMap { it.chats }.distinctBy { it.key } }
    /** The newest page, for the counts and the networks; null until one was read. */
    val newest: ChatList? get() = pages.firstOrNull()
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
    /** Why the rows shown may be old: one miss says nothing. */
    val staleBecause: String? get() = problem.takeIf { pages.isNotEmpty() && failuresInARow > 1 }

    suspend fun refresh(): Unit = reading.withLock {
        val api = api() ?: return@withLock
        val isByPerson = isByPerson()
        val held = pages.takeIf { isByPerson == isReadByPerson }.orEmpty()
        val read = attempt(api) {
            val newest = api.readChatList(isArchived, isByPerson, held = held.firstOrNull())
            if (newest === held.firstOrNull()) return@attempt held
            buildList {
                add(newest)
                while (size < held.size) add(api.readChatList(isArchived, isByPerson, before = last().earlier ?: break))
            }
        } ?: return@withLock
        // He left the tab meanwhile (`keepNewest`).
        pages = if (pages.size < held.size) read.take(1) else read
        isReadByPerson = isByPerson
        isEarlierMissing = false
    }

    /** The row `key` is the last on screen: near the end, the next page is read. */
    suspend fun reached(key: String) {
        if (isNearEnd(key)) readEarlier { isNearEnd(key) }
    }

    /** The next page, his Try again too. `isWanted`: still, once what was being read is. */
    suspend fun readEarlier(isWanted: () -> Boolean = { true }): Unit = reading.withLock {
        val cursor = pages.lastOrNull()?.earlier
        val api = api()
        if (cursor == null || api == null || !isWanted()) return@withLock
        isReadingEarlier = true
        isEarlierMissing = false
        val read = try {
            api.readChatList(isArchived, isReadByPerson, before = cursor)
        } catch (_: LifeError) {
            null
        } finally {
            isReadingEarlier = false
        }
        // Paired again meanwhile, or he left the tab (`keepNewest`): it would follow nothing.
        if (api()?.pairingId != api.pairingId || pages.lastOrNull()?.earlier != cursor) return@withLock
        if (read != null) pages += read else isEarlierMissing = true
    }

    /** One that failed waits for his tap, or for the list to be read again. */
    private fun isNearEnd(key: String) = !isEarlierMissing && pages.lastOrNull()?.earlier != null && rows.indexOfFirst { it.key == key } >= rows.size - FROM_END

    /** He is elsewhere: only the newest page is kept up to date, however far down he went. */
    fun keepNewest() {
        pages = pages.take(1)
        isEarlierMissing = false
    }

    fun forget() {
        pages = emptyList()
        isEarlierMissing = false
        problem = null
        failuresInARow = 0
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

    private companion object {
        const val FROM_END = 15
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
