package com.ericedouard.life.pendant

import com.ericedouard.life.press.ButtonReport

import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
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
    private val onPress: (ButtonReport) -> Unit = {},
    private val onLiveAudio: (OmiLiveAudioBatch) -> Unit = {},
    private val afterDrain: suspend () -> Boolean = { false },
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
        val firstFrameAt: Long,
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

        val modeRef = AtomicReference<Mode?>(null)
        val liveFailed = AtomicBoolean(false)
        val storageFailed = AtomicBoolean(false)
        val closing = AtomicBoolean(false)
        val lastInfo = AtomicReference<OmiRingInfo?>(null)
        val idleJobRef = AtomicReference<Job?>(null)
        var tapsSubscribed = false
        // Drain any stale pre-connect brightness token; initial wantedLight is applied by OmiCopies.readFacts().
        store.lightAsked.tryReceive()

        fun clearPendingMark(): Boolean {
            val wasPending = markPending.getAndSet(false)
            while (liveMarks.tryReceive().isSuccess) Unit
            return wasPending
        }

        // Single connection-owned reader demultiplexes LIVE_MARK from control replies so no two waits race on omi.next().
        val readerJob = launch {
            try {
                while (true) {
                    when (val note = omi.nextUntimed()) {
                        is OmiNotification.LiveMark -> {
                            markPending.set(true)
                            liveMarks.trySend(Unit)
                        }
                        else -> controlReplies.send(note)
                    }
                }
            } catch (e: TimeoutCancellationException) {
                // Never swallow TimeoutCancellationException as normal coroutine cancellation.
                linkFailure.complete(e)
                controlReplies.close(e)
                liveMarks.close(e)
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
            override suspend fun next(): OmiNotification = withTimeout(replyTimeoutMillis) {
                controlReplies.receive()
            }
        }

        // Live audio processor state (owned strictly by liveProcessorJob; rescued on teardown after it stops).
        val reassembler = OmiLiveAudioReassembler()
        // The next frame's first fragment completes the previous frame.
        var frameAt: Long? = null
        fun accept(packet: LiveEvent.Packet): OmiLiveAudioReassembler.Result {
            if (packet.bytes.size > 3 && packet.bytes[2].toInt() == 0) frameAt = packet.receivedAt
            return reassembler.accept(packet.bytes)
        }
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

        fun enqueueDetectorFrames(frames: List<ByteArray>, at: Long, start: Long = at) {
            if (frames.isEmpty()) return
            if (batchStartMillis == null) batchStartMillis = start
            detectorFrames.addAll(frames)
            while (detectorFrames.size >= LIVE_BATCH_FRAMES) {
                emitDetectorChunk(LIVE_BATCH_FRAMES, at)
            }
        }

        fun packBufferedLiveFrames(at: Long, includeReassemblerTail: Boolean): Boolean {
            if (includeReassemblerTail) {
                reassembler.flush()?.let { tail ->
                    if (packStartMillis == null) packStartMillis = frameAt ?: at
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
            var firstFrameAt = start
            packed.records.forEachIndexed { offset, recordBytes ->
                val decoded = runCatching { OmiRecord.unpackFrames(recordBytes) }.getOrDefault(emptyList())
                persistQueue.addLast(
                    PackedLiveRecord(
                        seq = nextLiveSeq++,
                        timestampMillis = stampSeconds * 1000L,
                        record = recordBytes,
                        frames = decoded,
                        receivedAt = at,
                        firstFrameAt = firstFrameAt,
                        precededByGap = offset == 0 && hasPendingGap,
                    ),
                )
                firstFrameAt += decoded.size * PACKET_MILLIS
                if (offset == 0) hasPendingGap = false
            }
            return true
        }

        fun persistLiveRecord(item: PackedLiveRecord): Boolean {
            if (!outbox.hasRoom()) throw PhoneFull()
            val source = Uploader.sourceOf(address)
            val durable = synchronized(outbox) {
                val base = liveBandBase ?: store.startLiveBand(address, lastInfo.get()?.write).also { liveBandBase = it }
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
            storageFailed.set(true)
            liveFailed.set(true)
            modeRef.set(null)
            idleJobRef.getAndSet(null)?.cancel()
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
                enqueueDetectorFrames(item.frames, item.receivedAt, item.firstFrameAt)
            }
            publishLiveUploads(force = forcePublish, at = at)
            return true
        }

        fun armIdleFlush() {
            if (closing.get() || liveFailed.get()) return
            val job = launch {
                delay(idleFlushMillis)
                if (!closing.get()) liveEvents.trySend(LiveEvent.IdleFlush)
            }
            idleJobRef.getAndSet(job)?.cancel()
            if (closing.get()) {
                job.cancel()
                idleJobRef.compareAndSet(job, null)
            }
        }

        val liveProcessorJob = launch {
            for (event in liveEvents) {
                val activeMode = modeRef.get()
                when (event) {
                    is LiveEvent.Packet -> {
                        if (activeMode == null || liveFailed.get()) continue
                        val completedAt = frameAt ?: event.receivedAt
                        val (frames, droppedGap) = accept(event)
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
                                    // Never flush the newly accepted post-gap fragment into the pre-gap record.
                                    if (!packBufferedLiveFrames(event.receivedAt, includeReassemblerTail = false)) {
                                        failLiveStorage()
                                        continue
                                    }
                                    hasPendingGap = true
                                }
                                if (frames.isNotEmpty()) {
                                    if (packStartMillis == null) {
                                        packStartMillis = completedAt
                                    }
                                    packFrames.addAll(frames)
                                    if (packFrames.size >= PACK_FRAME_COUNT) {
                                        if (!packBufferedLiveFrames(event.receivedAt, includeReassemblerTail = false)) {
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
                        if (activeMode == null || liveFailed.get()) continue
                        val at = now()
                        when (activeMode) {
                            Mode.Custody -> emitAllDetectorFrames(includeReassemblerTail = true, at = at)
                            Mode.PhonePersisted -> {
                                if (!packBufferedLiveFrames(at, includeReassemblerTail = true)) {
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
                            if (activeMode == Mode.PhonePersisted && !liveFailed.get()) {
                                val at = now()
                                if (packBufferedLiveFrames(at, includeReassemblerTail = true)) {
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
            // Set mode BEFORE subscribing so early packets arriving during the GATT handshake aren't dropped.
            modeRef.set(targetMode)
            return try {
                withTimeout(replyTimeoutMillis) {
                    omi.startLiveAudio { bytes -> liveEvents.trySend(LiveEvent.Packet(bytes, now())) }
                }
                store.change { it.copy(isOmiLive = true) }
                if (!tapsSubscribed) {
                    tapsSubscribed = true
                    runCatching {
                        omi.startButtonTaps {
                            val at = now()
                            val source = Uploader.sourceOf(address)
                            onPress(ButtonReport(source, at))
                            if (modeRef.get() == Mode.PhonePersisted) {
                                liveEvents.trySend(LiveEvent.FlushNow(CompletableDeferred()))
                            } else {
                                markPending.set(true)
                                liveMarks.trySend(Unit)
                            }
                        }
                    }
                }
                true
            } catch (e: LinkLost) {
                modeRef.set(null)
                throw e
            } catch (e: TimeoutCancellationException) {
                modeRef.set(null)
                liveFailed.set(true)
                runCatching { omi.stopLiveAudio() }
                store.change { it.copy(isOmiLive = false) }
                false
            } catch (e: CancellationException) {
                modeRef.set(null)
                throw e
            } catch (_: Throwable) {
                modeRef.set(null)
                liveFailed.set(true)
                runCatching { omi.stopLiveAudio() }
                store.change { it.copy(isOmiLive = false) }
                false
            }
        }

        suspend fun negotiateCustody(): Boolean {
            if (modeRef.get() != null || liveFailed.get()) return modeRef.get() != null
            val granted: Boolean = try {
                withTimeout<Boolean>(replyTimeoutMillis) {
                    omi.send(OmiCommand.CustodyEnable())
                    while (true) {
                        val reply = controlReplies.receive()
                        if (reply is OmiNotification.Ack) {
                            return@withTimeout reply.status == 0 &&
                                reply.grantedCaps != null &&
                                (reply.grantedCaps and OmiCustody.LIVE_PERSIST_CAP) != 0
                        }
                    }
                    @Suppress("UNREACHABLE_CODE")
                    false
                }
            } catch (e: LinkLost) {
                throw e
            } catch (_: TimeoutCancellationException) {
                false
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                false
            }
            if (!granted) {
                liveFailed.set(true)
                store.change { it.copy(isOmiLive = false) }
                return false
            }
            return subscribeLive(Mode.Custody)
        }

        fun rescuePhonePersistedFrames() {
            if (storageFailed.get()) return
            val wasPhonePersisted = modeRef.get() == Mode.PhonePersisted || liveBandBase != null || packFrames.isNotEmpty() || persistQueue.isNotEmpty()
            if (!wasPhonePersisted) return
            // Drain any packets queued in `liveEvents` before teardown cancelled `liveProcessorJob`.
            while (true) {
                val pending = liveEvents.tryReceive().getOrNull() ?: break
                if (pending is LiveEvent.Packet) {
                    val completedAt = frameAt ?: pending.receivedAt
                    val (frames, droppedGap) = accept(pending)
                    if (droppedGap) {
                        packBufferedLiveFrames(pending.receivedAt, includeReassemblerTail = false)
                        hasPendingGap = true
                    }
                    if (frames.isNotEmpty()) {
                        if (packStartMillis == null) packStartMillis = completedAt
                        packFrames.addAll(frames)
                    }
                }
            }
            val at = now()
            packBufferedLiveFrames(at, includeReassemblerTail = true)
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
                clearPendingMark()
                val drained = copies.copyResult(
                    omi = demuxDevice,
                    settled = settled,
                    onInfo = { info ->
                        lastInfo.set(info)
                        // Ring firmware without live-persist capability: subscribe IMMEDIATELY after INFO, BEFORE READ.
                        if (!info.recordsWhileHeld && modeRef.get() == null && !liveFailed.get()) {
                            subscribeLive(Mode.PhonePersisted)
                        }
                    },
                    onLiveMark = {
                        markPending.set(true)
                        liveMarks.trySend(Unit)
                    },
                )

                // Failed subscribe or storage write during drain -> disconnect now that no drain is running.
                if (liveFailed.get()) {
                    // Re-assert alert because OmiCopies calls alerts.saved(true) when offline drain finishes.
                    if (storageFailed.get()) alerts.saved(false)
                    return@coroutineScope
                }

                // Firmware update check / post-copy outcome hook (O4): release BLE link cleanly when true.
                if (afterDrain()) return@coroutineScope

                val info = drained.info
                if (info != null && info.recordsWhileHeld) {
                    // Custody firmware: ONLY negotiate once the drain caught up and every ADVANCE_ID was ACKed.
                    if (!drained.caughtUp) {
                        // Ring changed mid-drain (RING_ID_MISMATCH): drain again immediately before custody.
                        continue
                    }
                    if (modeRef.get() == null) {
                        if (!negotiateCustody()) return@coroutineScope
                    }
                } else if (modeRef.get() != Mode.PhonePersisted) {
                    // Unsupported or failed pre-custody live -> let go so the Omi records to its SD card.
                    return@coroutineScope
                }

                // If a LIVE_MARK arrived during the drain (custody mode), drain again immediately and clear the coalesced token.
                if (modeRef.get() == Mode.Custody && clearPendingMark()) continue

                // Idle while live: release wakelock and wait for next wake (LIVE_MARK, pause timeout, link drop, or storage failure).
                rest()
                val shouldDisconnect = waitIdle(omi, disconnectSignal, liveMarks, linkFailure, modeRef.get())
                if (shouldDisconnect || liveFailed.get()) {
                    if (storageFailed.get()) alerts.saved(false)
                    return@coroutineScope
                }

                // In phone-persisted mode, an explicit sync wake flushes any buffered live audio too.
                if (modeRef.get() == Mode.PhonePersisted) {
                    val flushed = CompletableDeferred<Unit>()
                    liveEvents.trySend(LiveEvent.FlushNow(flushed))
                    flushed.await()
                    if (liveFailed.get()) {
                        if (storageFailed.get()) alerts.saved(false)
                        return@coroutineScope
                    }
                }
                stayAwake()
            }
        } finally {
            withContext(NonCancellable) {
                closing.set(true)
                readerJob.cancel()
                liveEvents.close()
                liveProcessorJob.join()
                idleJobRef.getAndSet(null)?.cancel()
                rescuePhonePersistedFrames()
                runCatching { omi.stopLiveAudio() }
                store.change { it.copy(isOmiLive = false) }
            }
        }
    }

    /** Returns true when live audio failed and the link must disconnect immediately; false to run the next cycle. */
    private suspend fun waitIdle(
        omi: OmiDevice,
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
            while (true) {
                val result = select<Boolean?> {
                    linkFailure.onAwait { throw it }
                    disconnectSignal.onReceive { true }
                    store.lightAsked.onReceive { level ->
                        copies.applyWantedLight(omi, level)
                        null
                    }
                    if (mode == Mode.Custody) {
                        liveMarks.onReceive { false }
                    }
                    pauseDone.onReceive { false }
                }
                if (result != null) return@coroutineScope result
            }
            @Suppress("UNREACHABLE_CODE")
            false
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
