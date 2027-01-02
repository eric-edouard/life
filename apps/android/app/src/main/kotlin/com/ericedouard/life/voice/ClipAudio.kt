package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeError
import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Pairing-isolated disk cache of voice-server job audio (`GET /transcripts/{jobId}/audio`), ported from `ClipAudio.swift`.
 *
 * Guarantees:
 * - Partitioned under `<folder>/<sha256(voicePairingId)>/<jobUuid>.ogg`: never exposes raw tokens in file paths, and
 *   never serves or caches one pairing's clip under another pairing.
 * - Rejects malformed / non-UUID job IDs (no path traversal).
 * - Atomic temp-file rename so concurrent reads never see partial audio.
 * - Checks `activePairing()` before reading and again after fetching so re-pairing mid-download discards stale bytes.
 */
class ClipAudio(
    private val folder: File,
    private val pairingIdOf: (Pairing) -> String,
    private val activePairing: () -> Pairing?,
    private val fetchAudio: suspend (Pairing, String) -> ByteArray,
) {
    private val ioLock = Any()

    sealed interface Result {
        data class Ready(val file: File) : Result
        /** Server answered 404: the recording was kept as words only and has no audio. Do not retry. */
        data object NotKept : Result
        data object Failed : Result
    }

    /**
     * Returns the cached audio file for `jobId` under `expectedPairing` (fetching if missing), or `null` when unpaired,
     * malformed, failed, 404, cancelled, or when the active voice pairing changed before completion.
     */
    suspend fun file(jobId: String, expectedPairing: Pairing? = activePairing()): File? =
        (fetch(jobId, expectedPairing) as? Result.Ready)?.file

    /** Fetches or reads cached audio, distinguishing 404 (`NotKept`) from transient failures (`Failed`). */
    suspend fun fetch(jobId: String, expectedPairing: Pairing? = activePairing()): Result {
        val job = RecordingRef.normalizeUuid(jobId) ?: return Result.Failed
        val targetPairing = expectedPairing ?: return Result.Failed
        val expectedId = pairingIdOf(targetPairing)
        if (!isStillActive(expectedId)) return Result.Failed

        val target = fileFor(expectedId, job)
        synchronized(ioLock) {
            if (target.isFile && target.length() > 0L) {
                return if (isStillActive(expectedId)) Result.Ready(target) else Result.Failed
            }
        }

        val bytes = try {
            fetchAudio(targetPairing, job)
        } catch (e: CancellationException) {
            throw e
        } catch (e: LifeError.Failed) {
            return if (e.status == 404) Result.NotKept else Result.Failed
        } catch (_: Exception) {
            return Result.Failed
        }
        if (bytes.isEmpty() || !isStillActive(expectedId)) return Result.Failed

        return withContext(Dispatchers.IO) {
            synchronized(ioLock) {
                if (!isStillActive(expectedId)) return@synchronized Result.Failed
                val written = writeAtomically(target, bytes) ?: return@synchronized Result.Failed
                if (!isStillActive(expectedId)) {
                    runCatching { written.delete() }
                    return@synchronized Result.Failed
                }
                Result.Ready(written)
            }
        }
    }

    /** Deletes all cached voice clips (e.g. on unpair, pairing change, or hidden source). */
    fun clear() {
        synchronized(ioLock) {
            runCatching { folder.deleteRecursively() }
        }
    }

    /** Deletes cached clips belonging to any pairing other than `activePairingId`. */
    fun clearOthers(activePairingId: String?) {
        synchronized(ioLock) {
            val keep = activePairingId?.let(::pairingHash)
            val children = folder.listFiles() ?: return
            for (child in children) {
                if (keep == null || child.name != keep) {
                    runCatching { child.deleteRecursively() }
                }
            }
        }
    }

    private fun isStillActive(expectedId: String): Boolean =
        activePairing()?.let(pairingIdOf) == expectedId

    private fun fileFor(pairingId: String, normalizedJobUuid: String): File =
        File(File(folder, pairingHash(pairingId)), "$normalizedJobUuid.ogg")

    private fun writeAtomically(target: File, bytes: ByteArray): File? {
        val dir = target.parentFile ?: return null
        dir.mkdirs()
        val tmp = File(dir, "${target.name}.${UUID.randomUUID()}.tmp")
        return try {
            tmp.writeBytes(bytes)
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            target
        } catch (_: IOException) {
            runCatching { tmp.delete() }
            null
        }
    }

    companion object {
        internal fun pairingHash(pairingId: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(pairingId.toByteArray(StandardCharsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }.take(32)
        }
    }
}
