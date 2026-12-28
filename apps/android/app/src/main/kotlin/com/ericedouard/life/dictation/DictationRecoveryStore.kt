package com.ericedouard.life.dictation

import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Crash-safe on-disk recovery store for dictation audio (port of Swift `DictationRecoveryStore.swift`, A072).
 * Raw 16 kHz mono Int16 PCM is written beside atomic JSON metadata in app-private no-backup storage and deleted ONLY
 * on confirmed draft insertion, explicit user cancel/discard, or expiry (`KEPT_FOR_MILLIS`).
 */
class DictationRecoveryStore(private val directory: File) {
    @Serializable
    data class PendingRecording(val id: String, val target: String, val createdAtMs: Long)

    data class Started(val recording: PendingRecording, val pcmFile: File)

    /** Creates the recovery directory, writes atomic metadata, and returns the `.pcm` file for progressive capture. */
    @Synchronized
    fun begin(target: String, createdAtMs: Long, id: String = UUID.randomUUID().toString()): Started {
        directory.mkdirs()
        val entry = PendingRecording(id = id, target = target, createdAtMs = createdAtMs)
        val tmp = File(directory, "$id.json.tmp")
        tmp.writeText(json.encodeToString(entry))
        check(tmp.renameTo(metaFile(id))) { "Could not save dictation metadata." }
        val pcm = pcmFile(id)
        if (!pcm.exists()) pcm.createNewFile()
        return Started(entry, pcm)
    }

    /** All unlanded non-empty recordings (newest first). Deletes entries older than `KEPT_FOR_MILLIS`. */
    @Synchronized
    fun pending(target: String? = null, nowMs: Long = System.currentTimeMillis()): List<PendingRecording> {
        val files = directory.listFiles() ?: return emptyList()
        return files.mapNotNull { file ->
            if (!file.name.endsWith(".json")) return@mapNotNull null
            val entry = runCatching { json.decodeFromString<PendingRecording>(file.readText()) }.getOrNull()
                ?: return@mapNotNull null
            if (nowMs - entry.createdAtMs > KEPT_FOR_MILLIS) {
                delete(entry.id)
                return@mapNotNull null
            }
            if (target != null && entry.target != target) return@mapNotNull null
            if (pcmFile(entry.id).length() > 0L) entry else null
        }.sortedByDescending { it.createdAtMs }
    }

    /** Most recent unlanded recording with audio for `target`. Never returns another field's recording. */
    fun latestPending(target: String, nowMs: Long = System.currentTimeMillis()): PendingRecording? =
        pending(target = target, nowMs = nowMs).firstOrNull()

    // Keep the recovery file until insertion, but never prefer a failed copy to the full in-memory audio.
    private val incomplete = ConcurrentHashMap.newKeySet<String>()

    internal fun writePcm(id: String, write: () -> Unit) {
        try {
            write()
        } catch (_: IOException) {
            markIncomplete(id)
        }
    }

    internal fun markIncomplete(id: String) { incomplete.add(id) }

    internal fun isIncomplete(id: String?): Boolean = id != null && id in incomplete

    fun loadPcm(id: String): ByteArray = if (isIncomplete(id)) byteArrayOf() else pcmFile(id).readBytes()

    /** Deletes `.pcm` and `.json` for `id`. Call ONLY after confirmed draft insertion, expiry or discard. */
    @Synchronized
    fun delete(id: String) {
        pcmFile(id).delete()
        incomplete.remove(id)
        metaFile(id).delete()
        File(directory, "$id.json.tmp").delete()
    }

    /** Deletes every pending recording belonging to `target`, leaving other fields untouched. */
    @Synchronized
    fun deleteAll(target: String) {
        for (entry in pending(target = target)) delete(entry.id)
    }

    private fun pcmFile(id: String) = File(directory, "$id.pcm")
    private fun metaFile(id: String) = File(directory, "$id.json")

    companion object {
        /** 7 days, matching Swift `DictationRecoveryStore.keptFor`. */
        const val KEPT_FOR_MILLIS = 7L * 86_400_000L
        private val json = Json { ignoreUnknownKeys = true }
    }
}
