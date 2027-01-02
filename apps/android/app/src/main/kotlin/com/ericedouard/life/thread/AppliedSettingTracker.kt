package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.wireJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

/**
 * Durably tracks settings changes Life performed on the owner's words so each change applies on the phone **at most
 * once** per `(pairingId, changeId)` (`LifeThread`, row A096). Persisted via `AnswerRecords` (synchronous atomic
 * `commit()` in `AnswerStore`) with no eviction cap so old changes never replay; switching pairings isolates state.
 */
class AppliedSettingTracker(private val records: AnswerRecords) {
    @Serializable private data class Saved(val pairingId: String, val applied: Set<String>)

    private var activePairingId: String? = null
    private val applied = linkedSetOf<String>()

    private fun sync(pairingId: String) {
        if (pairingId == activePairingId) return
        activePairingId = pairingId
        applied.clear()
        val raw = records.read(RECORD_NAME) ?: return
        val saved = runCatching { wireJson.decodeFromString<Saved>(raw) }.getOrNull()
        if (saved != null && saved.pairingId == pairingId) applied.addAll(saved.applied)
    }

    /** True if `changeId` has already been durably applied for `pairingId`. */
    fun hasApplied(pairingId: String, changeId: String): Boolean {
        if (pairingId.isBlank() || changeId.isBlank()) return false
        sync(pairingId)
        return changeId in applied
    }

    /**
     * Durably records `changeId` as applied for `pairingId` after the settings refresh succeeds.
     * Returns `true` iff newly persisted; returns `false` (leaving memory unchanged) if already applied or write failed.
     */
    fun markApplied(pairingId: String, changeId: String): Boolean {
        if (pairingId.isBlank() || changeId.isBlank()) return false
        sync(pairingId)
        if (changeId in applied) return false
        val next = LinkedHashSet(applied)
        next.add(changeId)
        if (!records.write(RECORD_NAME, wireJson.encodeToString(Saved(pairingId, next)))) return false
        applied.add(changeId)
        return true
    }

    fun clear(): Boolean {
        if (!records.write(RECORD_NAME, "")) return false
        activePairingId = null
        applied.clear()
        return true
    }

    companion object {
        internal const val RECORD_NAME = "applied-settings"

        /** True when an `ask_life` reply payload contains at least one `"kind":"setting"` act (row A096). */
        fun replyHasSettingAct(text: String): Boolean {
            val obj = runCatching { wireJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return false
            val acts = obj["acts"] as? JsonArray ?: return false
            return acts.any { elem ->
                ((elem as? JsonObject)?.get("kind") as? JsonPrimitive)?.contentOrNull == "setting"
            }
        }
    }
}

/**
 * Builds screen context attached to an ask as refs/title only, never body text (`ThreadRequests`, row A052).
 * Caps `title` at 500 chars and returns null when nothing meaningful is open.
 */
fun screenContextFor(open: String? = null, tab: String? = null, title: String? = null, visible: List<String>? = null): AskedFrom? {
    val cleanOpen = open?.trim()?.ifEmpty { null }
    val cleanTab = tab?.trim()?.ifEmpty { null }
    val cleanTitle = title?.trim()?.ifEmpty { null }?.take(500)
    if (cleanOpen == null && cleanTab == null && cleanTitle == null) return null
    return AskedFrom(open = cleanOpen, tab = cleanTab, title = cleanTitle, visible = visible?.takeLast(20)?.ifEmpty { null })
}
