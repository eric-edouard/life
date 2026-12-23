package com.ericedouard.life.matters

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.connector.readMatter
import com.ericedouard.life.shell.LifeRef

/** The matters whose page he opened, in memory only. */
class Matters(private val api: () -> LifeAPI?) {
    private val pages = mutableStateMapOf<String, Matter>()

    operator fun get(id: String): Matter? = pages[id]

    /** Reads it again; why it could not, or null. What was read before stays. */
    suspend fun read(id: String): String? {
        val api = api() ?: return null
        return try {
            val matter = api.readMatter(id)
            // Another pairing since: the last one's matter is not kept.
            if (api()?.pairingId == api.pairingId) pages[id] = matter
            null
        } catch (e: LifeError) {
            e.reason
        }
    }

    fun forget() = pages.clear()

    companion object {
        /** Whether `ref` opens a matter's page: its conversation (`<id>/thread`) is read in Life's words. */
        fun hasPage(ref: String): Boolean = LifeRef.of(ref).let { it.kind == "matter" && !it.isThread }
    }
}
