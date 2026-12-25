package com.ericedouard.life.evidence

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.EvidenceItem
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readEvidenceItem

/** What each ref he opened said last, kept while the app runs. */
class EvidenceReads(private val api: () -> LifeAPI?) {
    val words = mutableStateMapOf<String, String>()
    val visuals = mutableStateMapOf<String, LifeBlock.Visual>()

    /** Reads `ref` again; why it could not, or null. Non-visual words stay on failure; stale cached visuals are suppressed. */
    suspend fun read(ref: String): String? {
        val api = api() ?: return null
        return try {
            val read = api.readEvidenceItem(ref)
            // Another pairing since: what the last one said is not this one's.
            if (api()?.pairingId == api.pairingId) {
                when (read) {
                    is EvidenceItem.Visual -> {
                        visuals[ref] = read.visual
                        words.remove(ref)
                    }
                    is EvidenceItem.Words -> {
                        visuals.remove(ref)
                        words[ref] = read.text
                    }
                    null -> {
                        visuals.remove(ref)
                        words[ref] = "This isn’t shown on Android yet. Open it on your iPhone or Mac."
                    }
                }
            }
            null
        } catch (e: LifeError) {
            // Suppress stale cached visual payloads when a refresh fails (matches `LifeLinkRead.shownValue`).
            if (ref.startsWith("visual:")) visuals.remove(ref)
            e.reason
        }
    }

    fun forget() {
        words.clear()
        visuals.clear()
    }
}
