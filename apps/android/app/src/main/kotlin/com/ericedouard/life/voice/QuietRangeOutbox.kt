package com.ericedouard.life.voice

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * One persisted quiet-range reservation or finalized span (`quiet-ranges-outbox.json`).
 * While playback is live, `finalized == false` holds the 30 s reservation locally on disk (never posted to the
 * append-only server yet). Stopping replaces the same `id` with `finalized == true` and `endMs = now + 2_000`.
 * A crash leaves `finalized == false` with a stale `sessionId` so the next launch / `Uploader` posts the full
 * 30 s reservation before any pendant audio pages are uploaded.
 */
@Serializable
data class QuietRangeEntry(
    val id: String,
    val pairingId: String,
    val startMs: Long,
    val endMs: Long,
    val finalized: Boolean,
    val sessionId: String,
    val source: String = SOURCE_PLAYBACK,
) {
    // Older builds could close or renew after a clock rollback. Cover both readings,
    // including the padding already subtracted from the start and added to the end.
    val span: QuietSpan get() {
        val start = startMs.coerceIn(FIRST_MS, LAST_MS)
        val end = endMs.coerceIn(FIRST_MS, LAST_MS)
        if (start < end) return QuietSpan(start, end)
        val margin = PlaybackQuiet.RESERVE_MS + PlaybackQuiet.PADDING_MS
        return QuietSpan(maxOf(FIRST_MS, end - margin), minOf(LAST_MS, start + margin))
    }

    fun isDue(nowMs: Long, activeSessionId: String): Boolean =
        finalized || nowMs >= endMs || sessionId != activeSessionId

    companion object {
        // OffsetInstant accepts four-digit years.
        private const val FIRST_MS = -62_135_596_800_000L // 0001-01-01
        private const val LAST_MS = 253_402_300_799_999L // 9999-12-31
        const val SOURCE_PLAYBACK = "playback"
        const val SOURCE_DICTATION = "dictation"
    }
}

/** Local durable outbox for quiet ranges (mirroring iOS `LibraryStore` + `UploadDriver`). */
interface QuietRangeOutbox {
    suspend fun save(entry: QuietRangeEntry): Boolean
    suspend fun remove(id: String)
    suspend fun all(): List<QuietRangeEntry>

    suspend fun due(pairingId: String, nowMs: Long, activeSessionId: String): List<QuietRangeEntry> =
        // Quiet spans travel with the phone's pages. Only the current pairing may send them.
        all().filter { it.isDue(nowMs, activeSessionId) }.map { it.copy(pairingId = pairingId) }

    suspend fun hasAnyReservation(): Boolean = all().isNotEmpty()

    /**
     * Flushes every due entry for `pairingId` in order. Removes an entry once accepted (2xx).
     * Stops and returns `false` on the first failure so pendant audio pages never upload past an unposted quiet range.
     */
    suspend fun flushDue(
        pairingId: String,
        nowMs: Long,
        activeSessionId: String,
        writer: QuietRangeWriter,
    ): Boolean {
        for (entry in due(pairingId, nowMs, activeSessionId)) {
            if (!flushEntry(entry, writer)) return false
        }
        return true
    }

    suspend fun flushEntry(entry: QuietRangeEntry, writer: QuietRangeWriter): Boolean {
        val source = entry.source.takeIf { it.isNotBlank() && it.length <= 200 } ?: QuietRangeEntry.SOURCE_PLAYBACK
        for (piece in PlaybackQuiet.pieces(entry.span)) {
            val pieceId = PlaybackQuiet.pieceId(entry.id, piece)
            val ok = try {
                writer.write(pieceId, piece, entry.pairingId, source)
            } catch (_: Exception) {
                false
            }
            if (!ok) return false
        }
        remove(entry.id)
        return true
    }
}

/** In-memory outbox for pure JVM tests that don't need cross-process persistence. */
class MemoryQuietRangeOutbox : QuietRangeOutbox {
    private val entries = LinkedHashMap<String, QuietRangeEntry>()
    private val lock = Any()

    override suspend fun save(entry: QuietRangeEntry): Boolean {
        synchronized(lock) { entries[entry.id] = entry }
        return true
    }

    override suspend fun remove(id: String) {
        synchronized(lock) { entries.remove(id) }
    }

    override suspend fun all(): List<QuietRangeEntry> = synchronized(lock) { entries.values.toList() }
}

/**
 * Atomic JSON-file outbox stored in app-private `filesDir` (excluded from backups by `res/xml/no_backup.xml`).
 * Writes to a sibling temp file, fsyncs its descriptor, and atomically renames over the live file.
 */
class FileQuietRangeOutbox(private val file: File) : QuietRangeOutbox {
    private val mutex = Mutex()
    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun save(entry: QuietRangeEntry): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            try {
                val next = readLocked().filterNot { it.id == entry.id } + entry
                writeLocked(next)
            } catch (_: IOException) {
                false
            }
        }
    }

    override suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val current = readLocked()
            val next = current.filterNot { it.id == id }
            if (next.size != current.size) writeLocked(next)
        }
    }

    override suspend fun all(): List<QuietRangeEntry> = withContext(Dispatchers.IO) {
        mutex.withLock { readLocked() }
    }

    /** Fails closed when an existing outbox file cannot be read or decoded, so audio never uploads with unknown coverage. */
    private fun readLocked(): List<QuietRangeEntry> {
        if (!file.exists()) return emptyList()
        return try {
            json.decodeFromString<List<QuietRangeEntry>>(file.readText())
        } catch (e: Exception) {
            throw IOException("Quiet range outbox unreadable", e)
        }
    }

    private fun writeLocked(entries: List<QuietRangeEntry>): Boolean = try {
        file.parentFile?.mkdirs()
        if (entries.isEmpty()) {
            if (file.exists()) file.delete()
            true
        } else {
            val tmp = File(file.parentFile, "${file.name}.tmp")
            FileOutputStream(tmp).use { out ->
                out.write(json.encodeToString(entries).toByteArray(Charsets.UTF_8))
                out.flush()
                out.fd.sync()
            }
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            true
        }
    } catch (_: Exception) {
        File(file.parentFile, "${file.name}.tmp").delete()
        false
    }

    companion object {
        const val FILE_NAME = "quiet-ranges-outbox.json"

        /** Generates a fresh process-local session ID so entries from a crashed prior process flush immediately. */
        val PROCESS_SESSION_ID: String = UUID.randomUUID().toString()
    }
}
