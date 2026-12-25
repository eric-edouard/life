package com.ericedouard.life.voice

import com.ericedouard.life.Pairing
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

    /**
     * Returns the cached audio file for `jobId` under `expectedPairing` (fetching if missing), or `null` when unpaired,
     * malformed, failed, cancelled, or when the active voice pairing changed before completion.
     */
    suspend fun file(jobId: String, expectedPairing: Pairing? = activePairing()): File? {
        val job = RecordingRef.normalizeUuid(jobId) ?: return null
        val targetPairing = expectedPairing ?: return null
        val expectedId = pairingIdOf(targetPairing)
        if (!isStillActive(expectedId)) return null

        val target = fileFor(expectedId, job)
        synchronized(ioLock) {
            if (target.isFile && target.length() > 0L) {
                return if (isStillActive(expectedId)) target else null
            }
        }

        val bytes = try {
            fetchAudio(targetPairing, job)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return null
        }
        if (bytes.isEmpty() || !isStillActive(expectedId)) return null

        return withContext(Dispatchers.IO) {
            synchronized(ioLock) {
                if (!isStillActive(expectedId)) return@synchronized null
                val written = writeAtomically(target, bytes) ?: return@synchronized null
                if (!isStillActive(expectedId)) {
                    runCatching { written.delete() }
                    return@synchronized null
                }
                written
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
