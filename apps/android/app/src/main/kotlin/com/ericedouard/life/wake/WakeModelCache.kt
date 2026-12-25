package com.ericedouard.life.wake

import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class CachedWakeMeta(
    val sha256: String,
    val threshold: Float,
    val name: String,
    val file: String? = null,
)

sealed interface CommitResult {
    data class Committed(val file: File, val meta: CachedWakeMeta, val sha: String, val session: WakeWordSession) : CommitResult
    data class Rejected(val reason: String) : CommitResult
}

/**
 * Content-addressed local cache for the owner's ONNX wake-word model (`noBackupFilesDir/wake-model/`).
 * Never committed, never backed up, SHA-256 verified before smoke-test and atomic `meta.json` flip.
 * Matches iOS `DetectorWorker` cache semantics.
 */
class WakeModelCache(private val directory: File) {
    private val json = Json { ignoreUnknownKeys = true }
    private val metaFile: File get() = File(directory, "meta.json")

    fun readMeta(): CachedWakeMeta? =
        if (!metaFile.isFile) null
        else runCatching { json.decodeFromString<CachedWakeMeta>(metaFile.readText()) }.getOrNull()

    /** Returns cached ETag only when its referenced `.onnx` file actually exists (avoids 304 deadlock). */
    fun cachedEtagIfModelPresent(): String? {
        val meta = readMeta() ?: return null
        val active = modelFile(meta) ?: return null
        return meta.sha256.takeIf { active.isFile }
    }

    fun activeModel(): Pair<File, CachedWakeMeta>? {
        val meta = readMeta() ?: return null
        val active = modelFile(meta) ?: return null
        return if (active.isFile) active to meta else null
    }

    fun updateThreshold(next: Float): Boolean {
        val valid = WakeModelConstants.validThreshold(next) ?: return false
        val meta = readMeta() ?: return false
        if (kotlin.math.abs(meta.threshold - valid) <= 0.0005f) return false
        writeAtomic(metaFile, json.encodeToString(meta.copy(threshold = valid)).toByteArray())
        return true
    }

    /** Verifies SHA-256 + optional target SHA, writes candidate file, runs `loadAndSmokeTest`, checks `canCommit`, flips `meta.json` atomically. */
    fun commit(
        downloaded: WakeModelDownload.Downloaded,
        expectedTargetSha: String? = null,
        loadAndSmokeTest: (File) -> WakeWordSession,
        canCommit: () -> Boolean = { true },
    ): CommitResult {
        val actualSha = WakeModelConstants.sha256Hex(downloaded.bytes)
        val expectedSha = WakeModelConstants.shaPrefix(downloaded.sha256)
        if (expectedSha.length != 64 || actualSha != expectedSha) {
            return CommitResult.Rejected("sha_mismatch")
        }
        val target = expectedTargetSha?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        if (target != null && actualSha != target) {
            return CommitResult.Rejected("target_sha_mismatch")
        }
        directory.mkdirs()
        val candidateName = "model-$actualSha.onnx"
        val candidateFile = File(directory, candidateName)
        var committed = false
        try {
            writeAtomic(candidateFile, downloaded.bytes)
            val session = loadAndSmokeTest(candidateFile)
            try {
                if (!canCommit()) {
                    session.close()
                    return CommitResult.Rejected("cancelled")
                }
                val safeThreshold = WakeModelConstants.validThreshold(downloaded.threshold)
                    ?: WakeModelConstants.DEFAULT_THRESHOLD
                val nextMeta = CachedWakeMeta(
                    sha256 = downloaded.sha256,
                    threshold = safeThreshold,
                    name = downloaded.name,
                    file = candidateName,
                )
                writeAtomic(metaFile, json.encodeToString(nextMeta).toByteArray())
                committed = true
                pruneUnused(keeping = candidateName)
                return CommitResult.Committed(candidateFile, nextMeta, actualSha, session)
            } catch (e: Throwable) {
                session.close()
                throw e
            }
        } catch (_: Exception) {
            return CommitResult.Rejected("load_failed")
        } finally {
            if (!committed) {
                val currentActive = readMeta()?.let(::modelFile)
                if (currentActive == null || currentActive.canonicalPath != candidateFile.canonicalPath) {
                    candidateFile.delete()
                }
            }
        }
    }

    fun clear() {
        if (directory.exists()) directory.deleteRecursively()
    }

    private fun modelFile(meta: CachedWakeMeta): File? {
        val name = meta.file?.takeIf { it.isNotBlank() && !it.contains('/') && !it.contains('\\') } ?: return null
        return File(directory, name)
    }

    private fun pruneUnused(keeping: String) {
        directory.listFiles()?.forEach { file ->
            if (file.isFile && file.name.endsWith(".onnx") && file.name != keeping) {
                file.delete()
            }
        }
    }

    private fun writeAtomic(target: File, bytes: ByteArray) {
        directory.mkdirs()
        val tmp = File(directory, ".${target.name}.${System.nanoTime()}.tmp")
        tmp.writeBytes(bytes)
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        } finally {
            if (tmp.exists()) tmp.delete()
        }
    }
}
