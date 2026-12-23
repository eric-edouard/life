package com.ericedouard.life.evidence

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readEvidence

/** What each ref he opened said last, kept while the app runs. */
class EvidenceReads(private val api: () -> LifeAPI?) {
    val words = mutableStateMapOf<String, String>()

    /** Reads `ref` again; why it could not, or null. What was read before stays. */
    suspend fun read(ref: String): String? {
        val api = api() ?: return null
        return try {
            val read = api.readEvidence(ref) ?: "This isn’t shown on Android yet. Open it on your iPhone or Mac."
            // Another pairing since: what the last one said is not this one's.
            if (api()?.pairingId == api.pairingId) words[ref] = read
            null
        } catch (e: LifeError) {
            e.reason
        }
    }
}
