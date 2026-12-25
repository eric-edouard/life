package com.ericedouard.life.people

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.PersonNow
import com.ericedouard.life.connector.readPeople
import com.ericedouard.life.connector.readPerson

/** The people and organizations whose page he opened or an answer shows, in memory only. */
class People(
    private val api: () -> LifeAPI?,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
) {
    /** Null: Life answered in words, it has no page of theirs. */
    private val pages = mutableStateMapOf<String, PersonNow?>()
    /** Full directory loaded for who-is-it naming pickers, dropped on unpair/pairing change. */
    var directory by mutableStateOf<List<Party>?>(null)
        private set

    operator fun get(ref: String): PersonNow? = pages[ref]
    fun hasNoPage(ref: String): Boolean = ref in pages && pages[ref] == null

    /** Reads `ref` again; why it could not, or null. What was read before stays. */
    suspend fun read(ref: String): String? {
        val api = api() ?: return null
        val epoch = hiddenEpoch()
        val includeHidden = showsHiddenInLife()
        return try {
            val page = api.readPerson(ref)
            // Another pairing or visibility reset since: stale data is dropped.
            if (api()?.pairingId == api.pairingId && epoch == hiddenEpoch() && includeHidden == showsHiddenInLife()) pages[ref] = page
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

    fun forget() {
        pages.clear()
        directory = null
    }

    companion object {
        /** Whom `ref` names when it opens their page: a part of theirs (`person:ana/year/2024`) is read in Life's words. */
        fun pageOf(ref: String): String? = ref.removeSuffix("/now").takeIf { it.startsWith("person:") && it.length > "person:".length && '/' !in it }
    }
}
