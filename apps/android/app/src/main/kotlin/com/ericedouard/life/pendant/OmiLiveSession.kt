package com.ericedouard.life.pendant

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/** One non-blocking batch of live 20 ms Opus frames from an Omi (`C24`/`C25`). */
data class OmiLiveAudioBatch(
    val pageIndex: Long,
    val startMillis: Long,
    val packets: List<ByteArray>,
    val receivedAtMillis: Long,
)

/**
 * Owns one Omi BLE connection's ring drain + live audio lifecycle (`DrainCoordinator+OmiLive.swift` counterpart, C24 & C25).
 *
 * Hard invariants:
 * 1. Mode comes strictly from `INFO` capability flags (`info.recordsWhileHeld`), NEVER from firmware version strings alone.
 * 2. **Custody mode (`OMI_CAP_LIVE_PERSIST` + `ringId`):** only AFTER the drain caught up and every `ADVANCE_ID` was ACKed,
 *    sends `CUSTODY_ENABLE` (`0x14`), waits for the exact 3-byte ACK granting `0x02`, then subscribes. The Omi's SD card
 *    remains the sole saved copy; live audio never writes to `Outbox` and never moves `ADVANCE_ID`.
 * 3. **Ring mode without live-persist (3.0.20–3.0.22):** subscribes immediately after `INFO` (before the offline READ loop,
 *    never after it). Live frames are packed into 444-byte `OmiRecord`s and persisted durably to `Outbox` under a disjoint
 *    band (`PendantStore.startLiveBand`) BEFORE [onLiveAudio] hears them. Live records NEVER send `ADVANCE`.
 * 4. **Failure & teardown safety:** when live sound ends for any reason, complete received frames are rescued to disk
 *    (in phone-persisted mode). On any failed write or subscription, unsubscribes immediately and, once no drain is
 *    running, returns so `LinkKeeper` disconnects and the Omi resumes recording to its SD card.
 * 5. **Connection-scoped waits:** every channel, timer, and ACK wait lives strictly inside one `serve()` call; an answer
 *    from a previous connection can never affect a later one.
 */
class OmiLiveSession(
    private val address: String,
    private val store: PendantStore,
    private val outbox: Outbox,
    private val alerts: PendantAlerts,
    private val copies: OmiCopies,
    private val stayAwake: () -> Unit,
    private val rest: () -> Unit,
    private val upload: (isNew: Boolean) -> Unit,
    private val onPress: (Press) -> Unit = {},
    private val onLiveAudio: (OmiLiveAudioBatch) -> Unit = {},
    private val pauseBetweenDrains: suspend () -> Unit = { store.nextCopy.pause(LinkKeeper.COPY_EVERY_MILLIS) },
    private val now: () -> Long = System::currentTimeMillis,
    private val replyTimeoutMillis: Long = REPLY_TIMEOUT_MILLIS,
    private val idleFlushMillis: Long = IDLE_FLUSH_MILLIS,
    private val publishThrottleMillis: Long = PUBLISH_THROTTLE_MILLIS,
    private val persistQueueLimit: Int = PERSIST_QUEUE_LIMIT,
) {
    enum class Mode { Custody, PhonePersisted }

    private sealed interface LiveEvent {
        data class Packet(val bytes: ByteArray, val receivedAt: Long) : LiveEvent
        data object IdleFlush : LiveEvent
        data class FlushNow(val done: CompletableDeferred<Unit>) : LiveEvent
    }

    private data class PackedLiveRecord(
        val seq: Long,
        val timestampMillis: Long,
        val record: ByteArray,
        val frames: List<ByteArray>,
        val receivedAt: Long,
        val precededByGap: Boolean,
    )

    /**
     * Runs this Omi connection until it must be let go of (returns cleanly so `LinkKeeper` disconnects & rests)
     * or throws on link/drain failure.
     */
    suspend fun serve(omi: OmiDevice, settled: () -> Unit) = coroutineScope {
        val controlReplies = Channel<OmiNotification>(Channel.UNLIMITED)
        val liveMarks = Channel<Unit>(Channel.CONFLATED)
        val disconnectSignal = Channel<Unit>(Channel.CONFLATED)
        val liveEvents = Channel<LiveEvent>(Channel.UNLIMITED)
        val linkFailure = CompletableDeferred<Throwable>()
        val markPending = AtomicBoolean(false)

        var mode: Mode? = null
        var liveFailed = false
        var storageFailed = false
        var tapsSubscribed = false
        var lastInfo: OmiRingInfo? = null

        // Single connection-owned reader demultiplexes LIVE_MARK from control replies so no two waits race on omi.next().
        val readerJob = launch {
            try {
                while (true) {
                    when (val note = omi.next()) {
                        is OmiNotification.LiveMark -> {
                            markPending.set(true)
                            liveMarks.trySend(Unit)
                        }
                        else -> controlReplies.send(note)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                linkFailure.complete(e)
                controlReplies.close(e)
                liveMarks.close(e)
            }
        }

        // Adapter exposing the demultiplexed control stream to RingDrain / OmiCopies for this connection alone.
        val demuxDevice = object : OmiDevice by omi {
            override suspend fun next(): OmiNotification = controlReplies.receive()
        }

        // Live audio processor state (owned strictly by liveProcessorJob; rescued on teardown after it stops).
        val reassembler = OmiLiveAudioReassembler()
        val detectorFrames = ArrayList<ByteArray>()
        var batchStartMillis: Long? = null
        var batchIndex = 0L
        val packFrames = ArrayList<ByteArray>()
        var packStartMillis: Long? = null
        var lastTimestampMillis: Long? = null
        var nextLiveSeq = 0L
        var liveBandBase: Long? = null
        var hasPendingGap = false
        var lastPublishedAt = 0L
        var pendingUploads = false
        val persistQueue = ArrayDeque<PackedLiveRecord>()
        var idleJob: Job? = null

        fun emitDetectorChunk(count: Int, at: Long) {
            if (count <= 0 || detectorFrames.size < count) return
            val chunk = ArrayList<ByteArray>(count)
            repeat(count) { chunk += detectorFrames.removeAt(0) }
            val start = batchStartMillis ?: at
            batchStartMillis = if (detectorFrames.isEmpty()) null else start + count * PACKET_MILLIS
            val idx = batchIndex++
            onLiveAudio(OmiLiveAudioBatch(idx, start, chunk, at))
        }

        fun emitAllDetectorFrames(includeReassemblerTail: Boolean, at: Long) {
            if (includeReassemblerTail) {
                reassembler.flush()?.let { tail ->
                    if (batchStartMillis == null) batchStartMillis = at
                    detectorFrames += tail
                }
            }
            if (detectorFrames.isNotEmpty()) emitDetectorChunk(detectorFrames.size, at)
        }

        fun enqueueDetectorFrames(frames: List<ByteArray>, at: Long) {
            if (frames.isEmpty()) return
            if (batchStartMillis == null) batchStartMillis = at
            detectorFrames.addAll(frames)
            while (detectorFrames.size >= LIVE_BATCH_FRAMES) {
                emitDetectorChunk(LIVE_BATCH_FRAMES, at)
            }
        }

        fun packBufferedLiveFrames(at: Long, force: Boolean): Boolean {
            if (force) {
                reassembler.flush()?.let { tail ->
                    if (packStartMillis == null) packStartMillis = maxOf(lastTimestampMillis ?: 0L, at)
                    packFrames += tail
                }
            }
            if (packFrames.isEmpty()) return true
            val start = packStartMillis ?: at
            val monotonic = maxOf(lastTimestampMillis ?: 0L, start)
            val stampSeconds = (monotonic / 1000L).coerceAtLeast(0L)
            val packed = OmiRecord.pack(stampSeconds, packFrames)
            packFrames.clear()
            packStartMillis = null
            lastTimestampMillis = monotonic

            if (persistQueue.size + packed.records.size > persistQueueLimit) return false
            packed.records.forEachIndexed { offset, recordBytes ->
                val decoded = runCatching { OmiRecord.unpackFrames(recordBytes) }.getOrDefault(emptyList())
                persistQueue.addLast(
                    PackedLiveRecord(
                        seq = nextLiveSeq++,
                        timestampMillis = stampSeconds * 1000L,
                        record = recordBytes,
                        frames = decoded,
                        receivedAt = at,
                        precededByGap = offset == 0 && hasPendingGap,
                    ),
                )
                if (offset == 0) hasPendingGap = false
            }
            return true
        }

        fun persistLiveRecord(item: PackedLiveRecord): Boolean {
            if (!outbox.hasRoom()) throw PhoneFull()
            val source = Uploader.sourceOf(address)
            val durable = synchronized(outbox) {
                val base = liveBandBase ?: store.startLiveBand(address, lastInfo?.write).also { liveBandBase = it }
                outbox.append(source, listOf(base + item.seq to item.record))
            }
            return durable == 1
        }

        fun publishLiveUploads(force: Boolean, at: Long) {
            if (!pendingUploads) return
            if (!force && at - lastPublishedAt < publishThrottleMillis) return
            outbox.close()
            store.change { it.copy(queued = outbox.count) }
            upload(true)
            lastPublishedAt = at
            pendingUploads = false
        }

        suspend fun failLiveStorage() {
            storageFailed = true
            liveFailed = true
            mode = null
            idleJob?.cancel()
            idleJob = null
            packFrames.clear()
            persistQueue.clear()
            detectorFrames.clear()
            batchStartMillis = null
            store.change { it.copy(isOmiLive = false) }
            alerts.saved(false)
            runCatching { omi.stopLiveAudio() }
            disconnectSignal.trySend(Unit)
        }

        suspend fun drainPersistQueue(at: Long, forcePublish: Boolean): Boolean {
            while (persistQueue.isNotEmpty()) {
                val item = persistQueue.removeFirst()
                val stored = try {
                    persistLiveRecord(item)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    failLiveStorage()
                    return false
                }
                if (!stored) {
                    failLiveStorage()
                    return false
                }
                pendingUploads = true
                store.lastRecordAt = item.receivedAt
                if (item.precededByGap) {
                    emitAllDetectorFrames(includeReassemblerTail = false, at = item.receivedAt)
                    batchIndex += 1
                }
                // Gate wake-detector delivery strictly AFTER durable fsync'd disk persistence.
                enqueueDetectorFrames(item.frames, item.receivedAt)
            }
            publishLiveUploads(force = forcePublish, at = at)
            return true
        }

        fun armIdleFlush() {
            idleJob?.cancel()
            idleJob = launch {
                delay(idleFlushMillis)
                liveEvents.trySend(LiveEvent.IdleFlush)
            }
        }

        val liveProcessorJob = launch {
            for (event in liveEvents) {
                val activeMode = mode
                when (event) {
                    is LiveEvent.Packet -> {
                        if (activeMode == null || liveFailed) continue
                        val (frames, droppedGap) = reassembler.accept(event.bytes)
                        when (activeMode) {
                            Mode.Custody -> {
                                if (droppedGap) {
                                    emitAllDetectorFrames(includeReassemblerTail = false, at = event.receivedAt)
                                    batchIndex += 1
                                }
                                if (frames.isNotEmpty()) enqueueDetectorFrames(frames, event.receivedAt)
                                armIdleFlush()
                            }
                            Mode.PhonePersisted -> {
                                if (droppedGap) {
                                    if (!packBufferedLiveFrames(event.receivedAt, force = true)) {
                                        failLiveStorage()
                                        continue
                                    }
                                    hasPendingGap = true
                                }
                                if (frames.isNotEmpty()) {
                                    if (packStartMillis == null) {
                                        packStartMillis = maxOf(lastTimestampMillis ?: 0L, event.receivedAt)
                                    }
                                    packFrames.addAll(frames)
                                    if (packFrames.size >= PACK_FRAME_COUNT) {
                                        if (!packBufferedLiveFrames(event.receivedAt, force = false)) {
                                            failLiveStorage()
                                            continue
                                        }
                                    }
                                }
                                if (!drainPersistQueue(event.receivedAt, forcePublish = false)) continue
                                armIdleFlush()
                            }
                        }
                    }
                    LiveEvent.IdleFlush -> {
                        if (activeMode == null || liveFailed) continue
                        val at = now()
                        when (activeMode) {
                            Mode.Custody -> emitAllDetectorFrames(includeReassemblerTail = true, at = at)
                            Mode.PhonePersisted -> {
                                if (!packBufferedLiveFrames(at, force = true)) {
                                    failLiveStorage()
                                    continue
                                }
                                if (!drainPersistQueue(at, forcePublish = true)) continue
                                emitAllDetectorFrames(includeReassemblerTail = false, at = at)
                            }
                        }
                    }
                    is LiveEvent.FlushNow -> {
                        try {
                            if (activeMode == Mode.PhonePersisted && !liveFailed) {
                                val at = now()
                                if (packBufferedLiveFrames(at, force = true)) {
                                    if (drainPersistQueue(at, forcePublish = true)) {
                                        emitAllDetectorFrames(includeReassemblerTail = false, at = at)
                                    }
                                } else {
                                    failLiveStorage()
                                }
                            }
                        } finally {
                            event.done.complete(Unit)
                        }
                    }
                }
            }
        }

        suspend fun subscribeLive(targetMode: Mode): Boolean {
            return try {
                withTimeout(replyTimeoutMillis) {
                    omi.startLiveAudio { bytes -> liveEvents.trySend(LiveEvent.Packet(bytes, now())) }
                }
                mode = targetMode
                store.change { it.copy(isOmiLive = true) }
                if (!tapsSubscribed) {
                    tapsSubscribed = true
                    runCatching {
                        omi.startButtonTaps {
                            val at = now()
                            val source = Uploader.sourceOf(address)
                            onPress(Press("$source-$at", source, at))
                            if (mode == Mode.PhonePersisted) {
                                liveEvents.trySend(LiveEvent.FlushNow(CompletableDeferred()))
                            } else {
                                markPending.set(true)
                                liveMarks.trySend(Unit)
                            }
                        }
                    }
                }
                true
            } catch (e: CancellationException) {
                if (e is TimeoutCancellationException) {
                    liveFailed = true
                    runCatching { omi.stopLiveAudio() }
                    store.change { it.copy(isOmiLive = false) }
                    false
                } else {
                    throw e
                }
            } catch (_: Throwable) {
                liveFailed = true
                runCatching { omi.stopLiveAudio() }
                store.change { it.copy(isOmiLive = false) }
                false
            }
        }

        suspend fun negotiateCustody(): Boolean {
            if (mode != null || liveFailed) return mode != null
            val granted = try {
                withTimeout(replyTimeoutMillis) {
                    omi.send(OmiCommand.CustodyEnable())
                    while (true) {
                        val reply = controlReplies.receive()
                        if (reply is OmiNotification.Ack) {
                            return@withTimeout reply.status == 0 &&
                                reply.grantedCaps != null &&
                                (reply.grantedCaps and OmiCustody.LIVE_PERSIST_CAP) != 0
                        }
                    }
                }
            } catch (e: CancellationException) {
                if (e is TimeoutCancellationException) {
                    false
                } else {
                    throw e
                }
            } catch (_: Throwable) {
                false
            }
            if (!granted) {
                liveFailed = true
                store.change { it.copy(isOmiLive = false) }
                return false
            }
            return subscribeLive(Mode.Custody)
        }

        fun rescuePhonePersistedFrames() {
            if (storageFailed) return
            val wasPhonePersisted = mode == Mode.PhonePersisted || liveBandBase != null || packFrames.isNotEmpty() || persistQueue.isNotEmpty()
            if (!wasPhonePersisted) return
            // Drain any packets queued in `liveEvents` before teardown cancelled `liveProcessorJob`.
            while (true) {
                val pending = liveEvents.tryReceive().getOrNull() ?: break
                if (pending is LiveEvent.Packet) {
                    val (frames, droppedGap) = reassembler.accept(pending.bytes)
                    if (droppedGap) {
                        packBufferedLiveFrames(pending.receivedAt, force = true)
                        hasPendingGap = true
                    }
                    if (frames.isNotEmpty()) {
                        if (packStartMillis == null) packStartMillis = maxOf(lastTimestampMillis ?: 0L, pending.receivedAt)
                        packFrames.addAll(frames)
                    }
                }
            }
            val at = now()
            packBufferedLiveFrames(at, force = true)
            var wroteAny = false
            while (persistQueue.isNotEmpty()) {
                val item = persistQueue.removeFirst()
                val ok = runCatching { persistLiveRecord(item) }.getOrDefault(false)
                if (!ok) break
                wroteAny = true
                store.lastRecordAt = item.receivedAt
            }
            if (wroteAny || pendingUploads) {
                runCatching {
                    outbox.close()
                    store.change { it.copy(queued = outbox.count) }
                    upload(true)
                }
                pendingUploads = false
            }
        }

        try {
            while (true) {
                markPending.set(false)
                val drained = copies.copyResult(
                    omi = demuxDevice,
                    settled = settled,
                    onInfo = { info ->
                        lastInfo = info
                        // Ring firmware without live-persist capability: subscribe IMMEDIATELY after INFO, BEFORE READ.
                        if (!info.recordsWhileHeld && mode == null && !liveFailed) {
                            subscribeLive(Mode.PhonePersisted)
                        }
                    },
                    onLiveMark = {
                        markPending.set(true)
                        liveMarks.trySend(Unit)
                    },
                )

                // Failed subscribe or storage write during drain -> disconnect now that no drain is running.
                if (liveFailed) return@coroutineScope

                val info = drained.info
                if (info != null && info.recordsWhileHeld) {
                    // Custody firmware: ONLY negotiate once the drain caught up and every ADVANCE_ID was ACKed.
                    if (!drained.caughtUp) {
                        // Ring changed mid-drain (RING_ID_MISMATCH): drain again immediately before custody.
                        continue
                    }
                    if (mode == null) {
                        if (!negotiateCustody()) return@coroutineScope
                    }
                } else if (mode != Mode.PhonePersisted) {
                    // Unsupported or failed pre-custody live -> let go so the Omi records to its SD card.
                    return@coroutineScope
                }

                // If a LIVE_MARK arrived during the drain (custody mode), drain again immediately without waiting.
                if (mode == Mode.Custody && markPending.getAndSet(false)) continue

                // Idle while live: release wakelock and wait for next wake (LIVE_MARK, pause timeout, link drop, or storage failure).
                rest()
                val shouldDisconnect = waitIdle(disconnectSignal, liveMarks, linkFailure, mode)
                if (shouldDisconnect || liveFailed) return@coroutineScope

                // In phone-persisted mode, an explicit sync wake flushes any buffered live audio too.
                if (mode == Mode.PhonePersisted) {
                    val flushed = CompletableDeferred<Unit>()
                    liveEvents.trySend(LiveEvent.FlushNow(flushed))
                    flushed.await()
                    if (liveFailed) return@coroutineScope
                }
                stayAwake()
            }
        } finally {
            withContext(NonCancellable) {
                idleJob?.cancel()
                readerJob.cancel()
                liveEvents.close()
                liveProcessorJob.join()
                rescuePhonePersistedFrames()
                runCatching { omi.stopLiveAudio() }
                store.change { it.copy(isOmiLive = false) }
            }
        }
    }

    /** Returns true when live audio failed and the link must disconnect immediately; false to run the next cycle. */
    private suspend fun waitIdle(
        disconnectSignal: Channel<Unit>,
        liveMarks: Channel<Unit>,
        linkFailure: CompletableDeferred<Throwable>,
        mode: Mode?,
    ): Boolean = coroutineScope {
        val pauseDone = Channel<Unit>(Channel.CONFLATED)
        val pauseJob = launch {
            pauseBetweenDrains()
            pauseDone.trySend(Unit)
        }
        try {
            select<Boolean> {
                linkFailure.onAwait { throw it }
                disconnectSignal.onReceive { true }
                if (mode == Mode.Custody) {
                    liveMarks.onReceive { false }
                }
                pauseDone.onReceive { false }
            }
        } finally {
            pauseJob.cancel()
        }
    }

    companion object {
        /** 25 x 20 ms Opus frames = 500 ms per live wake-detector batch (matches iOS `omiLiveBatchFrames`). */
        const val LIVE_BATCH_FRAMES = 25

        /** 5 x 20 ms Opus frames = 100 ms per packed 444-byte `OmiRecord` (matches native Omi firmware cadence). */
        const val PACK_FRAME_COUNT = 5

        /** 20 ms per Opus frame. */
        const val PACKET_MILLIS = 20L

        /** Flush partial trailing speech after 250 ms of silence (matches iOS `omiLiveIdleFlush`). */
        const val IDLE_FLUSH_MILLIS = 250L

        /** Reply timeout for `CUSTODY_ENABLE` ACK and live audio subscription. */
        const val REPLY_TIMEOUT_MILLIS = 10_000L

        /** Minimum interval between steady-state outbox closes/uploads in phone-persisted live mode. */
        const val PUBLISH_THROTTLE_MILLIS = 5_000L

        /** Upper bound on queued live records (~50 s) before failing safe to disconnect. */
        const val PERSIST_QUEUE_LIMIT = 512
    }
}
