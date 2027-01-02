package com.ericedouard.life.people

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The people and organizations whose page he opened or an answer shows, plus per-pairing disk cache for non-hidden
 * profiles (`ReadCache`). Hidden people and revealed sessions never read from or write to disk.
 */
class People(
    private val api: () -> LifeAPI?,
    private val cache: ReadCache? = null,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val isPersonHidden: (String) -> Boolean = { false },
    private val isHiddenKnown: () -> Boolean = { true },
) {
    /** Null: Life answered in words, it has no page of theirs. */
    private val pages = mutableStateMapOf<String, PersonNow?>()
    /** Fast-path `<ref>/reach` channels shown before `<ref>/now` arrives. */
    private val reachPages = mutableStateMapOf<String, List<PersonNow.Reach>>()
    /** Full directory loaded for who-is-it naming pickers, dropped on unpair/pairing change. */
    var directory by mutableStateOf<List<Party>?>(null)
        private set

    operator fun get(ref: String): PersonNow? = pages[ref]
    fun hasNoPage(ref: String): Boolean = ref in pages && pages[ref] == null
    fun reach(ref: String): List<PersonNow.Reach> = pages[ref]?.reach ?: reachPages[ref].orEmpty()

    /** Seeds `pages[ref]` synchronously from disk cache when allowed by privacy invariants. */
    fun seedCached(ref: String) {
        if (ref in pages || !isHiddenKnown() || isPersonHidden(ref) || showsHiddenInLife() || cache == null) return
        val pairingId = api()?.pairingId ?: return
        val text = cache.read(pairingId, cacheKey(ref)) ?: return
        val page = runCatching { personNow(text) }.getOrNull() ?: return
        if (isPersonHidden(page.party.ref)) return
        pages[ref] = page
    }

    /** Fast-path `<ref>/reach` read; short-circuits immediately if `<ref>/now` is already loaded. */
    suspend fun readReach(ref: String): String? {
        if (pages[ref] != null) return null
        val api = api() ?: return null
        val epoch = hiddenEpoch()
        val includeHidden = showsHiddenInLife()
        return try {
            val loaded = api.readPersonReach(ref)
            if (loaded != null && ref !in pages && api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && includeHidden == showsHiddenInLife()) {
                reachPages[ref] = loaded.reach
            }
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    /** Reads `ref` again; why it could not, or null. What was read before stays. */
    suspend fun read(ref: String): String? {
        val api = api() ?: return null
        val epoch = hiddenEpoch()
        val includeHidden = showsHiddenInLife()
        return try {
            val (page, raw) = api.readPersonRaw(ref)
            // Another pairing or visibility reset since: stale data is dropped.
            if (api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && includeHidden == showsHiddenInLife()) {
                pages[ref] = page
                if (page != null) {
                    reachPages.remove(ref)
                    val canPersist = cache != null &&
                        isHiddenKnown() &&
                        !includeHidden &&
                        !showsHiddenInLife() &&
                        !isPersonHidden(ref) &&
                        !isPersonHidden(page.party.ref)
                    if (canPersist) {
                        val key = cacheKey(ref)
                        withContext(Dispatchers.IO) {
                            if (api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && isHiddenKnown() && !showsHiddenInLife() && !isPersonHidden(ref) && !isPersonHidden(page.party.ref)) {
                                cache.write(api.pairingId, key, raw)
                            }
                        }
                    }
                }
            }
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    /** Loads the full people/organizations directory for naming pickers; returns error reason or null. */
    suspend fun loadDirectory(): String? {
        val api = api() ?: return null
        val epoch = hiddenEpoch()
        val includeHidden = showsHiddenInLife()
        return try {
            val loaded = api.readPeople(includeHidden = includeHidden)
            if (api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && includeHidden == showsHiddenInLife()) directory = loaded
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    fun forget(clearDisk: Boolean = true) {
        pages.clear()
        reachPages.clear()
        directory = null
        if (clearDisk) cache?.clearPrefix(CACHE_PREFIX)
    }

    companion object {
        internal const val CACHE_PREFIX = "person-"

        internal fun cacheKey(ref: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(ref.toByteArray(Charsets.UTF_8))
            return CACHE_PREFIX + digest.joinToString("") { "%02x".format(it) }
        }

        /** Whom `ref` names when it opens their page: a part of theirs (`person:ana/year/2024`) is read in Life's words. */
        fun pageOf(ref: String): String? = ref.removeSuffix("/now").takeIf { it.startsWith("person:") && it.length > "person:".length && '/' !in it }
    }
}
