package com.ericedouard.life.answers

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.decodeFromJsonElement
import java.time.Instant

/**
 * His answers taken while Life was out of reach, one per card, kept to go in order when it is back: each with the key of
 * its tap and the pairing it was decided for, so none is sent twice or to another Life. Never a change of a draft, never
 * one that a check of his was for.
 */
class AnswerQueue(private val records: AnswerRecords, private val now: () -> Instant = Instant::now) {
    @Serializable data class Entry(val request: AnswerRequest, val key: String, val pairingId: String, val at: WireInstant)

    /** What the last flush did, said once: how many went, how many were dropped. */
    data class Catchup(val sent: Int, val dropped: Int)

    private val held = MutableStateFlow(restored())
    val entries: StateFlow<List<Entry>> get() = held
    /** The cards whose queued answer is on its way: "Saving…", with no Cancel. */
    private val saving = MutableStateFlow(emptySet<String>())
    val savingRefs: StateFlow<Set<String>> get() = saving
    private val catchup = MutableStateFlow<Catchup?>(null)
    val caughtUp: StateFlow<Catchup?> get() = catchup
    private var isFlushing = false
    /** Moved on by `startOver`: a flush begun before it touches nothing after. */
    private var turn = 0

    operator fun get(ref: String): Entry? = held.value.firstOrNull { it.request.ref == ref }
    fun holds(ref: String): Boolean = get(ref) != null
    fun isSaving(ref: String): Boolean = ref in saving.value

    /** A later answer to the card replaces the earlier. */
    fun add(request: AnswerRequest, key: String, pairingId: String) {
        if (!mayWait(request)) return
        keep(held.value.filterNot { it.request.ref == request.ref } + Entry(request, key, pairingId, now()))
    }

    /** Takes a queued answer back, so the card is open again; refused once it is on its way. */
    fun cancel(ref: String) { if (!isSaving(ref)) remove(ref) }

    fun saidCaughtUp() { catchup.value = null }

    /** Another Life, or none: only what waits for `pairingId` stays. */
    fun startOver(pairingId: String?) {
        turn += 1
        saving.value = emptySet()
        catchup.value = null
        keep(held.value.filter { it.pairingId == pairingId })
    }

    /** Life is back at pairing `pairingId`: each answer goes in order through `send`. One past his own time or of another
     * pairing is dropped; one that surely did nothing and may be tried again waits for the next flush. */
    suspend fun flush(pairingId: String, send: suspend (Entry) -> ActionState) {
        if (isFlushing || held.value.isEmpty()) return
        isFlushing = true
        var (sent, dropped) = 0 to 0
        val turn = turn
        try {
            for (entry in held.value) {
                val ref = entry.request.ref
                // Cancelled or answered otherwise while an earlier one was on its way.
                if (get(ref)?.key != entry.key) continue
                val isExpired = entry.request.until?.let { (wireInstant(it) ?: Instant.MIN) <= now() } == true
                if (isExpired || entry.pairingId != pairingId) {
                    remove(ref)
                    dropped += 1
                    continue
                }
                saving.value += ref
                val state = send(entry)
                if (turn != this.turn) return
                // An answer still running on the card: its entry stays, with no Cancel, until a flush sees it end.
                if (state is ActionState.Running) continue
                saving.value -= ref
                if (state is ActionState.Failed && state.failure.canTryAgain) continue
                if (state is ActionState.Succeeded) sent += 1 else dropped += 1
                if (get(ref)?.key == entry.key) remove(ref)
            }
            if (sent + dropped > 0) catchup.value = Catchup(sent, dropped)
        } finally {
            isFlushing = false
        }
    }

    private fun remove(ref: String) = keep(held.value.filterNot { it.request.ref == ref })

    private fun keep(entries: List<Entry>) {
        if (entries == held.value) return
        held.value = entries
        records.write(NAME, wireJson.encodeToString(entries))
    }

    /** Entry by entry: one in a shape this app no longer reads is dropped alone, its card still in his inbox. */
    private fun restored(): List<Entry> =
        runCatching { records.read(NAME)?.let(wireJson::parseToJsonElement) as? JsonArray }.getOrNull().orEmpty()
            .mapNotNull { runCatching { wireJson.decodeFromJsonElement<Entry>(it) }.getOrNull() }
            .filter { mayWait(it.request) }

    private fun mayWait(request: AnswerRequest) = !request.changesDraft && !request.isUndo && request.ownerVerified == null

    private companion object { const val NAME = "queued_answers" }
}
