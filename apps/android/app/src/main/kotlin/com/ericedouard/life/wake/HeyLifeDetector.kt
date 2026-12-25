package com.ericedouard.life.wake

import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Decoded 16 kHz mono PCM page from the pendant pipeline (never the phone's microphone). */
data class WakeAudioPage(
    val pageIndex: Long,
    val deviceTimeMillis: Long,
    val packetCount: Int,
    val receivedAtMillis: Long,
    val pcm: ShortArray,
)

/** Privacy-safe telemetry snapshot (codes, counts, instants only — zero audio or words). */
data class WakeDetectorHealth(
    val isActive: Boolean,
    val isLoaded: Boolean,
    val loadedModelSha: String?,
    val threshold: Float,
    val pagesProcessed: Long,
    val droppedPages: Int,
    val candidatesFound: Long,
    val lastScore: Float,
)

/**
 * On-device "Hey Life" detector coordinator (Android port of `apps/ios/Life/Pendant/HeyLifeDetector.swift`, C72/C73/C86).
 * - Never touches the phone's microphone; processes only decoded pendant PCM pages.
 * - Drops pages immediately when inactive, unloaded, or busy so storage and pendant ACK are never delayed.
 * - Verifies SHA-256 and runs one zero-PCM smoke frame before swapping the active model.
 * - Suppresses candidates overlapping active dictation or playback quiet ranges without consuming the refractory window.
 * - Unloads model memory on disable/disconnect and wipes cached `.onnx` files on pairing change.
 */
class HeyLifeDetector(
    private val cache: WakeModelCache,
    private val engineFactory: WakeWordEngineFactory = OnnxWakeWordEngine,
    private val download: suspend (ifNoneMatch: String?) -> WakeModelDownload,
    private val isQuiet: suspend (range: HeyLifeWakeGate.Range, nowMillis: Long) -> Boolean = { _, _ -> false },
    private val onWakeCandidate: (startMillis: Long, endMillis: Long, score: Float) -> Unit = { _, _, _ -> },
    private val nowMillis: () -> Long = System::currentTimeMillis,
) {
    private val stateLock = Any()
    private val workerLock = Mutex()
    private val busy = AtomicBoolean(false)
    private val droppedPages = AtomicInteger(0)
    private val pagesProcessed = AtomicLong(0)
    private val candidatesFound = AtomicLong(0)

    @Volatile private var isEnabled = false
    @Volatile private var isConnected = false
    @Volatile private var isLoaded = false
    @Volatile private var syncedThreshold: Float? = null
    @Volatile private var loadedModelSha: String? = null
    @Volatile private var activeThreshold: Float = WakeModelConstants.DEFAULT_THRESHOLD
    @Volatile private var lastScore: Float = 0f
    @Volatile private var pairingGeneration: Long = 0L
    @Volatile private var pendingCacheWipe = false

    private var session: WakeWordSession? = null
    private var lastPageIndex: Long? = null
    private val gate = HeyLifeWakeGate()

    val isActive: Boolean get() = isEnabled && isConnected

    fun health(): WakeDetectorHealth = WakeDetectorHealth(
        isActive = isActive,
        isLoaded = isLoaded,
        loadedModelSha = loadedModelSha,
        threshold = activeThreshold,
        pagesProcessed = pagesProcessed.get(),
        droppedPages = droppedPages.get(),
        candidatesFound = candidatesFound.get(),
        lastScore = lastScore,
    )

    /** Updates `voice.heyLife`, optional synced threshold (`voice.heyLifeThreshold`), and optional target model SHA. */
    suspend fun setEnabled(enabled: Boolean, threshold: Float? = null, modelSha: String? = null) {
        val validThreshold = WakeModelConstants.validThreshold(threshold)
        val targetSha = modelSha?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val (wasActive, nowActive, loaded, loadedSha) = synchronized(stateLock) {
            val was = isActive
            isEnabled = enabled
            if (validThreshold != null) syncedThreshold = validThreshold
            Quad(was, isActive, isLoaded, loadedModelSha)
        }
        when {
            nowActive && wasActive && loaded -> {
                if (targetSha != null && targetSha != loadedSha) {
                    syncAndLoad(isHotSwap = true, expectedTargetSha = targetSha)
                } else if (validThreshold != null) {
                    updateThreshold(validThreshold)
                }
            }
            nowActive -> syncAndLoad(isHotSwap = false, expectedTargetSha = null)
            !nowActive && wasActive -> unload()
        }
    }

    /** Updates pendant live-stream connectivity; unloads model memory when disconnected. */
    suspend fun setConnected(connected: Boolean) {
        val (wasActive, nowActive) = synchronized(stateLock) {
            val was = isActive
            isConnected = connected
            was to isActive
        }
        when {
            nowActive && (!wasActive || !isLoaded) -> syncAndLoad(isHotSwap = false, expectedTargetSha = null)
            !nowActive && wasActive -> unload()
        }
    }

    /** Synchronously fences in-flight loads/wakes and marks cached model bytes for wiping on pairing change. */
    fun fenceForPairingChange() {
        synchronized(stateLock) {
            isEnabled = false
            isLoaded = false
            syncedThreshold = null
            loadedModelSha = null
            pairingGeneration++
            pendingCacheWipe = true
        }
    }

    /** Executes any pending wipe queued by [fenceForPairingChange] without re-fencing a newer pairing. */
    suspend fun wipePendingForPairingChange() {
        workerLock.withLock { drainPendingCacheWipeLocked() }
    }

    /** Disables detection, releases model memory, fences stale work, and deletes cached `.onnx` files. */
    suspend fun resetForPairingChange() {
        fenceForPairingChange()
        wipePendingForPairingChange()
    }

    private fun drainPendingCacheWipeLocked() {
        val wipeGeneration = synchronized(stateLock) {
            if (!pendingCacheWipe) return
            pairingGeneration
        }
        releaseSessionLocked()
        cache.clear()
        synchronized(stateLock) {
            if (pairingGeneration == wipeGeneration) pendingCacheWipe = false
        }
    }

    /**
     * Non-blocking pendant page entry point. Returns `true` if accepted for processing,
     * `false` if dropped (inactive, unloaded, or busy — `droppedPages` incremented only when busy).
     */
    fun tryBeginPage(): Boolean {
        if (!isActive || !isLoaded) return false
        if (!busy.compareAndSet(false, true)) {
            droppedPages.incrementAndGet()
            return false
        }
        return true
    }

    /** Processes one page after [tryBeginPage] returned `true`; always clears `busy`. */
    suspend fun processAccepted(page: WakeAudioPage) {
        try {
            workerLock.withLock {
                val activeSession = session ?: return@withLock
                if (!isActive || !isLoaded) return@withLock
                val prev = lastPageIndex
                if (prev != null && page.pageIndex != prev + 1L) {
                    activeSession.reset()
                }
                lastPageIndex = page.pageIndex
                if (page.pcm.isEmpty()) {
                    droppedPages.incrementAndGet()
                    return@withLock
                }
                val score = try {
                    activeSession.predict(page.pcm)
                } catch (e: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    droppedPages.incrementAndGet()
                    return@withLock
                } catch (_: Exception) {
                    droppedPages.incrementAndGet()
                    return@withLock
                }
                lastScore = score
                pagesProcessed.incrementAndGet()
                val threshold = activeThreshold
                val candidate = gate.candidate(
                    score = score,
                    threshold = threshold,
                    deviceTimeMillis = page.deviceTimeMillis,
                    packetCount = page.packetCount,
                    receivedAtMillis = page.receivedAtMillis,
                ) ?: return@withLock
                val generation = pairingGeneration
                val shaBefore = loadedModelSha
                val suppressed = try {
                    isQuiet(candidate.range, nowMillis())
                } catch (e: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    true
                } catch (_: Exception) {
                    true
                }
                if (!isActive || !isLoaded || pairingGeneration != generation || loadedModelSha != shaBefore) {
                    return@withLock
                }
                if (!suppressed) {
                    gate.accept(candidate)
                    candidatesFound.incrementAndGet()
                    onWakeCandidate(candidate.startMillis, candidate.endMillis, score)
                }
            }
        } finally {
            busy.set(false)
        }
    }

    /** Convenience method for tests and callers that run sequentially on a worker coroutine. */
    suspend fun observe(page: WakeAudioPage): Boolean {
        if (!tryBeginPage()) return false
        processAccepted(page)
        return true
    }

    private suspend fun syncAndLoad(isHotSwap: Boolean, expectedTargetSha: String?) {
        val generation = synchronized(stateLock) { pairingGeneration }
        val etag = workerLock.withLock {
            drainPendingCacheWipeLocked()
            cache.cachedEtagIfModelPresent()
        }
        val result = try {
            download(etag)
        } catch (e: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Exception) {
            null
        }
        val stillValid = synchronized(stateLock) { isActive && pairingGeneration == generation }
        if (!stillValid) return
        workerLock.withLock {
            drainPendingCacheWipeLocked()
            val canCommit = { synchronized(stateLock) { isActive && pairingGeneration == generation } }
            if (!canCommit()) return@withLock
            if (result is WakeModelDownload.Downloaded) {
                when (val committed = cache.commit(result, expectedTargetSha, ::loadAndSmokeTest, canCommit)) {
                    is CommitResult.Committed -> {
                        if (!canCommit()) {
                            committed.session.close()
                            return@withLock
                        }
                        installLocked(committed.session, committed.meta.threshold, committed.sha)
                    }
                    is CommitResult.Rejected -> {
                        if (!isHotSwap && session == null) {
                            synchronized(stateLock) {
                                isLoaded = false
                                loadedModelSha = null
                            }
                        }
                    }
                }
                return@withLock
            }
            if (isHotSwap && session != null) return@withLock
            val (file, meta) = cache.activeModel() ?: return@withLock
            loadExistingLocked(file, meta)
        }
    }

    private suspend fun updateThreshold(next: Float) = workerLock.withLock {
        if (!isActive || !isLoaded) return@withLock
        activeThreshold = next
        runCatching { cache.updateThreshold(next) }
    }

    private suspend fun unload() {
        synchronized(stateLock) {
            isLoaded = false
            loadedModelSha = null
        }
        workerLock.withLock { releaseSessionLocked() }
    }

    private fun loadAndSmokeTest(file: File): WakeWordSession {
        val loaded = engineFactory.open(file)
        return try {
            // Smoke-test one 80 ms zero-PCM frame before swapping the live detector.
            loaded.predict(ShortArray(WakeModelConstants.CHUNK_SAMPLES))
            loaded.reset()
            loaded
        } catch (e: Throwable) {
            loaded.close()
            throw e
        }
    }

    private fun loadExistingLocked(file: File, meta: CachedWakeMeta) {
        val loaded = try {
            loadAndSmokeTest(file)
        } catch (_: Exception) {
            synchronized(stateLock) {
                isLoaded = false
                loadedModelSha = null
            }
            return
        }
        installLocked(loaded, meta.threshold, WakeModelConstants.shaPrefix(meta.sha256))
    }

    private fun installLocked(loaded: WakeWordSession, metaThreshold: Float, sha: String) {
        session?.close()
        session = loaded
        lastPageIndex = null
        gate.reset()
        synchronized(stateLock) {
            activeThreshold = syncedThreshold ?: metaThreshold
            isLoaded = true
            loadedModelSha = sha
        }
    }

    private fun releaseSessionLocked() {
        session?.close()
        session = null
        lastPageIndex = null
        gate.reset()
        activeThreshold = WakeModelConstants.DEFAULT_THRESHOLD
        synchronized(stateLock) {
            isLoaded = false
            loadedModelSha = null
        }
    }

    private data class Quad(val wasActive: Boolean, val nowActive: Boolean, val isLoaded: Boolean, val loadedSha: String?)
}
