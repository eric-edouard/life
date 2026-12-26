package com.ericedouard.life.sealedpage

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import kotlin.math.roundToInt

/**
 * Bounded LRU store of measured visual heights keyed by `(digest, widthBucket, fontScaleBucket)`,
 * ported from `RichVisualHeightStore` (`RichVisualWebKit.swift`).
 * Persists only truncated SHA-256 digests and integer dp heights (zero HTML or PII), soft-failing on corrupt disk.
 */
class VisualHeightStore(
    private val file: File? = null,
    capacity: Int = DEFAULT_CAPACITY,
    private val ioScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
    @Serializable
    data class Entry(val key: String, val digest: String, val heightDp: Int)

    private val capacity = maxOf(capacity, 1)
    private val lock = Any()
    private val ioLock = Any()
    private val entries = mutableListOf<Entry>()
    private val indexByKey = mutableMapOf<String, Int>()
    private var pendingWrite: Job? = null

    init {
        loadFromDisk()
    }

    val count: Int
        get() = synchronized(lock) { entries.size }

    /** Exact cached height for `(digest, widthBucket, fontScaleBucket)` only; null for another width or text scale. */
    fun exactHeight(key: String): Int? = synchronized(lock) {
        val idx = indexByKey[key] ?: return null
        entries.getOrNull(idx)?.heightDp
    }

    /** Exact height first, else most recent bounded-LRU height for `digest` (matching iOS `RichVisualHeightStore.height`). */
    fun height(key: String, digest: String): Int? = synchronized(lock) {
        exactHeight(key) ?: entries.lastOrNull { it.digest == digest }?.heightDp
    }

    /** Stores a measured height (clamped to 44..2400 dp), updating LRU order in memory and persisting on `Dispatchers.IO`. */
    fun store(heightDp: Int, key: String, digest: String) {
        if (heightDp <= 0 || key.isEmpty() || digest.isEmpty()) return
        val clamped = heightDp.coerceIn(MIN_HEIGHT_DP, MAX_HEIGHT_DP)
        synchronized(lock) {
            indexByKey[key]?.let { existing ->
                if (existing in entries.indices) entries.removeAt(existing)
            }
            entries.add(Entry(key, digest, clamped))
            if (entries.size > capacity) {
                entries.subList(0, entries.size - capacity).clear()
            }
            rebuildIndex()
            if (file != null) {
                pendingWrite?.cancel()
                pendingWrite = ioScope.launch {
                    val job = coroutineContext[Job]
                    synchronized(ioLock) {
                        if (job?.isActive == true) writeCurrentToDiskLocked()
                    }
                }
            }
        }
    }

    /** Synchronously flushes the current in-memory snapshot to disk (for deterministic tests). */
    fun flush() {
        val job = synchronized(lock) {
            pendingWrite.also { pendingWrite = null }
        }
        job?.cancel()
        synchronized(ioLock) {
            writeCurrentToDiskLocked()
        }
    }

    /** Empties all cached heights (in memory immediately, and removes disk cache on `Dispatchers.IO`). */
    fun clear() {
        synchronized(lock) {
            entries.clear()
            indexByKey.clear()
            pendingWrite?.cancel()
            pendingWrite = null
        }
        if (file != null) {
            ioScope.launch {
                synchronized(ioLock) { runCatching { file.delete() } }
            }
        }
    }

    private fun rebuildIndex() {
        indexByKey.clear()
        entries.forEachIndexed { idx, entry -> indexByKey[entry.key] = idx }
    }

    private fun loadFromDisk() {
        val target = file ?: return
        if (!target.exists()) return
        val loaded = runCatching {
            json.decodeFromString<List<Entry>>(target.readText())
                .filter { it.key.isNotEmpty() && it.digest.isNotEmpty() && it.heightDp in MIN_HEIGHT_DP..MAX_HEIGHT_DP }
                .takeLast(capacity)
        }.getOrDefault(emptyList())
        synchronized(lock) {
            entries.clear()
            entries.addAll(loaded)
            rebuildIndex()
        }
    }

    private fun writeCurrentToDiskLocked() {
        val target = file ?: return
        val snapshot = synchronized(lock) { entries.toList() }
        runCatching {
            target.parentFile?.mkdirs()
            val temp = File(target.parentFile, "${target.name}.tmp")
            temp.writeText(json.encodeToString(snapshot))
            if (!temp.renameTo(target)) {
                temp.copyTo(target, overwrite = true)
                temp.delete()
            }
        }
    }

    companion object {
        const val MIN_HEIGHT_DP = 44
        const val MAX_HEIGHT_DP = 2400
        const val DEFAULT_HEIGHT_DP = 460
        const val DEFAULT_CAPACITY = 300
        const val FILE_NAME = "visual-resting-heights.json"

        private val json = Json { ignoreUnknownKeys = true }

        /** Rounds container width to 16 dp buckets (matches iOS `RichVisualHeightStore.widthBucket`). */
        fun widthBucket(widthDp: Int): Int {
            val safe = maxOf(widthDp, 1)
            return ((safe + 8) / 16) * 16
        }

        /** Quantizes Android `fontScale` to integer percent (`1.0f` -> `100`, `2.0f` -> `200`). */
        fun fontScaleBucket(fontScale: Float): Int {
            val safe = if (fontScale.isFinite() && fontScale > 0f) fontScale.coerceIn(0.5f, 3.0f) else 1f
            return (safe * 100f).roundToInt()
        }

        /** Cache key for `(digest, widthBucket, fontScaleBucket)`. */
        fun key(digest: String, widthDp: Int, fontScale: Float): String =
            "$digest:${widthBucket(widthDp)}:${fontScaleBucket(fontScale)}"
    }
}
