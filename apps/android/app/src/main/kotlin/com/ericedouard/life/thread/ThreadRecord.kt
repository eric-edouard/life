package com.ericedouard.life.thread

import com.ericedouard.life.ReadCache
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.files.ThreadFile
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

/** A follow-up message queued behind an active turn, persisted so closing the app never drops it. */
@Serializable
data class QueuedAsk(
    val id: String = UUID.randomUUID().toString(),
    val words: String,
    val files: List<ThreadFile> = emptyList(),
    val from: AskedFrom = AskedFrom(tab = "thread"),
    val matter: String? = null,
    val key: String = AskKey.written(),
)

/** What this phone alone knows of the thread: his asks Life's record does not hold yet, and what changed on the phone
 * since the last one Life answered. On disk before an ask leaves, among what belongs to the pairing. */
@Serializable
internal data class PhoneSide(
    val pairingId: String,
    val asks: List<ThreadEntry> = emptyList(),
    val changes: List<PhoneChange> = emptyList(),
    /** The last value seen of each permission: only a change is told. */
    val known: Map<String, String> = emptyMap(),
    /** Failures he asked again as new asks, by key and by Life's number: the new ask stands for them. */
    val retiredKeys: Set<String> = emptySet(),
    val retiredEntries: Set<Int> = emptySet(),
    /** The matter he asked an entry on, by Life's number: Life's record of the thread does not say. */
    val matters: Map<Int, String> = emptyMap(),
    /** Up to when he has read Life's words on this phone; null until the thread first showed. */
    val readThrough: WireInstant? = null,
    /** Follow-up messages queued behind an active turn, sent once when the thread is idle. */
    val queuedAsks: List<QueuedAsk> = emptyList(),
) {
    fun hasRetired(record: WireEntry) = record.id in retiredEntries || record.askKey in retiredKeys

    companion object {
        private const val NAME = "asks"
        /** Asks that ended without Life's record taking them over, and the ones on a matter it took; one still to go is never dropped. */
        private const val ENDED = 50

        fun read(records: AnswerRecords, pairingId: String): PhoneSide {
            val kept = records.read(NAME)?.let { runCatching { wireJson.decodeFromString<PhoneSide>(it) }.getOrNull() }
                ?.takeIf { it.pairingId == pairingId } ?: return PhoneSide(pairingId)
            return kept.copy(asks = kept.asks.map {
                when {
                    it.phase != ThreadEntry.Phase.Sending -> it
                    // His Stop holds: Life's record alone may still bring its answer.
                    it.isStopping -> it.copy(phase = ThreadEntry.Phase.Stopped, isStopping = false)
                    // The app ended before its call left: Life never got it.
                    !it.mayHaveGone -> it.copy(phase = ThreadEntry.Phase.Waiting)
                    else -> it
                }
            })
        }

        fun write(records: AnswerRecords, side: PhoneSide) {
            val ended = side.asks.filterNot { it.isUnsettled }.takeLast(ENDED).toSet()
            records.write(NAME, wireJson.encodeToString(side.copy(asks = side.asks.filter { it.isUnsettled || it in ended }, matters = side.matters.toList().takeLast(ENDED).toMap())))
        }
    }
}

/** Life's record of the thread as this phone read it, the older pages too, and what Life said he deleted. */
@Serializable
internal data class History(
    val entries: List<WireEntry> = emptyList(),
    val deletedIds: Set<Int> = emptySet(),
    val deletedKeys: Set<String> = emptySet(),
) {
    fun forgetting(deleted: History) = History(
        entries.filterNot { it.id in deleted.deletedIds || it.askKey in deleted.deletedKeys }, deletedIds + deleted.deletedIds, deletedKeys + deleted.deletedKeys,
    )
}

/** Keeps the history to show before Life answers: the newest `KEPT` entries, one write after another. */
internal class HistoryFile(private val reads: ReadCache) {
    private val writing = Mutex()

    suspend fun read(pairingId: String): History? = withContext(Dispatchers.IO) {
        reads.read(pairingId, NAME)?.let { runCatching { wireJson.decodeFromString<History>(it) }.getOrNull() }
    }

    /** `newest` is asked when this write's turn comes, so an older one never lands last. */
    suspend fun write(pairingId: String, newest: () -> History) = withContext(Dispatchers.IO) {
        writing.withLock {
            val history = newest()
            reads.write(pairingId, NAME, wireJson.encodeToString(history.copy(entries = history.entries.takeLast(KEPT))))
        }
    }

    private companion object {
        const val NAME = "history"
        const val KEPT = 300
    }
}
