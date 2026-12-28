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
    val reservedAtElapsedMs: Long? = null,
) {
    val span get() = QuietSpan(startMs, endMs)

    fun repaired(): QuietRangeEntry {
        if (startMs !in FIRST_MS..LAST_MS || endMs !in FIRST_MS..LAST_MS) throw IOException("Invalid quiet time")
        val end = if (endMs > startMs) endMs else startMs + PlaybackQuiet.PIECE_MS
        if (end > LAST_MS || end - startMs > 86_400_000L) throw IOException("Invalid quiet duration")
        return if (end == endMs) this else copy(endMs = end)
    }

    companion object {
        // OffsetInstant accepts four-digit years.
        private const val FIRST_MS = -62_135_596_800_000L // 0001-01-01
        private const val LAST_MS = 253_402_300_799_999L // 9999-12-31
        const val SOURCE_PLAYBACK = "playback"
        const val SOURCE_DICTATION = "dictation"
    }
}

// Replace both timestamps in one write, dropping the second row when the intervals overlap again.
private fun List<QuietRangeEntry>.replacing(
    input: QuietRangeEntry, extra: QuietSpan?, elapsedMs: () -> Long,
): List<QuietRangeEntry> {
    val entry = if (input.finalized) input else input.copy(reservedAtElapsedMs = elapsedMs())
    val secondId = "${entry.id}:phone"
    val kept = filterNot { it.id == entry.id || it.id == secondId } + entry
    return if (extra == null) kept else kept + entry.copy(id = secondId, startMs = extra.startMs, endMs = extra.endMs)
}

/** Local durable outbox for quiet ranges (mirroring iOS `LibraryStore` + `UploadDriver`). */
interface QuietRangeOutbox {
    val elapsedMs: () -> Long get() = { System.nanoTime() / 1_000_000L }
    suspend fun save(entry: QuietRangeEntry, extra: QuietSpan? = null): Boolean
    suspend fun remove(id: String)
    suspend fun all(): List<QuietRangeEntry>

    suspend fun hasAnyReservation(): Boolean = all().isNotEmpty()

    /**
     * Flushes every due entry for `pairingId` in order. Removes an entry once accepted (2xx).
     * Stops and returns `false` on the first failure so pendant audio pages never upload past an unposted quiet range.
     */
    suspend fun flushDue(
        pairingId: String,
        activeSessionId: String,
        writer: QuietRangeWriter,
    ): Boolean {
        return try {
            all().map { it.repaired() }.filter {
                it.finalized || it.sessionId != activeSessionId || it.reservedAtElapsedMs == null ||
                    elapsedMs() - it.reservedAtElapsedMs >= PlaybackQuiet.RESERVE_MS
            }
                .all { flushEntry(it.copy(pairingId = pairingId), writer) }
        } catch (_: IOException) {
            false
        }
    }

    private suspend fun flushEntry(entry: QuietRangeEntry, writer: QuietRangeWriter): Boolean {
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
    private var entries = emptyList<QuietRangeEntry>()
    private val lock = Any()

    override suspend fun save(entry: QuietRangeEntry, extra: QuietSpan?): Boolean {
        synchronized(lock) { entries = entries.replacing(entry, extra, elapsedMs) }
        return true
    }

    override suspend fun remove(id: String) {
        synchronized(lock) { entries = entries.filterNot { it.id == id } }
    }

    override suspend fun all(): List<QuietRangeEntry> = synchronized(lock) { entries }
}

/**
 * Atomic JSON-file outbox stored in app-private `filesDir` (excluded from backups by `res/xml/no_backup.xml`).
 * Writes to a sibling temp file, fsyncs its descriptor, and atomically renames over the live file.
 */
class FileQuietRangeOutbox(
    private val file: File,
    override val elapsedMs: () -> Long = android.os.SystemClock::elapsedRealtime,
) : QuietRangeOutbox {
    private val mutex = Mutex()
    // Acknowledged dictation and playback can still be in the volatile live audio window.
    private val recent = mutableListOf<QuietRangeEntry>()

    suspend fun forPress(): List<QuietRangeEntry> = withContext(Dispatchers.IO) {
        mutex.withLock { (readLocked() + recent).map { it.repaired() } }
    }

    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun save(entry: QuietRangeEntry, extra: QuietSpan?): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            try {
                writeLocked(readLocked().replacing(entry, extra, elapsedMs))
            } catch (_: IOException) {
                false
            }
        }
    }

    override suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val current = readLocked()
            val next = current.filterNot { it.id == id }
            if (next.size != current.size && writeLocked(next)) {
                recent.removeAll { it.endMs < System.currentTimeMillis() - 120_000 }
                recent.addAll(current.filter { it.id == id })
            }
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
