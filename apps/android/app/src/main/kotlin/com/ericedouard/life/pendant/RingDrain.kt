package com.ericedouard.life.pendant

/** The Omi's ring over one link: a command goes out once written, `next` is its next notification. Both throw once the
 * link is lost or the Omi stays silent. */
interface OmiRing {
    suspend fun send(command: OmiCommand)

    suspend fun next(): OmiNotification
}

/**
 * Copies an Omi's ring to the outbox and frees what is saved, as the iPhone's `OmiCodec` and `OmiWindow` do: INFO, then
 * window after window of READ from the ring's oldest record, each stored and fsync'd before its ADVANCE, and the next
 * READ only once that is answered.
 *
 * A ring without an id (before custody firmware, `docs/voice/research/omi.md`) frees a record as soon as Bluetooth delivered it, a
 * risk the owner accepted. Its window is no smaller for it: such an Omi may drop its audio while a phone holds it, so each
 * stop costs speech at every copy, against a phone that rarely dies in one. One with an id frees only on
 * ADVANCE_ID, which names the ring, and refuses if it was cleared since.
 *
 * Pages are `PendantStore.ringBaseFor(seq)` + the ring number. A new ring id, a write number at or below what the phone
 * holds, or a number that comes back with other bytes is a cleared ring: a new life. So is another Omi's ring. The drain
 * alone begins one, so what an Omi let go of still brings stays in its own.
 */
class RingDrain(
    private val ring: OmiRing,
    /** Its address. */
    private val omi: String,
    private val store: PendantStore,
    private val outbox: Outbox,
    /** Runs once `INFO` has been read and the flash life prepared, BEFORE the offline READ loop begins. */
    private val onInfo: suspend (OmiRingInfo) -> Unit = {},
    /** Invoked if a `LIVE_MARK` (`0x06`) arrives on `storageControl` during this drain. */
    private val onLiveMark: (OmiNotification.LiveMark) -> Unit = {},
    /** On INFO and after each window saved and freed: how many of the ring's records are left, as of INFO, and how many it can hold. */
    private val onWindow: (left: Long, capacity: Long) -> Unit = { _, _ -> },
) {
    data class Drained(
        val records: Int,
        val recordsWhileHeld: Boolean,
        val caughtUp: Boolean = true,
        val info: OmiRingInfo? = null,
    )

    suspend fun run(): Drained {
        val info = info()
        synchronized(outbox) {
            // A life from before its Omi was noted is this one's: until then no other could be chosen.
            val isAnother = store.lifeOmi.let { it != null && it != omi }
            val boundary = store.highestRingBoundary
            val resetBelowBoundary = info.ringId == null && boundary != null && info.write < boundary
            if (isAnother || resetBelowBoundary || info.startsNewLife(store.lastSeq, store.ringId)) {
                store.newLife(omi, info.ringId)
            } else {
                if (store.lifeOmi == null) store.lifeOmi = omi
                if (store.sharedThrough == null) store.sharedThrough = store.lastSeq
            }
        }
        // Pre-custody live audio subscribes right after INFO, before or beside the drain (never after it).
        onInfo(info)
        onWindow(info.write - info.read, info.capacity)
        var next = info.read
        var stored = 0
        var caughtUp = true
        try {
            while (next < info.write) {
                if (!outbox.hasRoom()) throw PhoneFull()
                val read = read(next, minOf(WINDOW, info.write - next).toInt())
                stored += read.stored
                next = read.advanceTo ?: throw ProtocolException("nothing came from $next")
                // Cleared since INFO: the next drain meets the new ring; do not treat this cycle as caught up.
                if (!isFreed(info.ringId, next)) {
                    caughtUp = false
                    break
                }
                onWindow(info.write - next, info.capacity)
            }
        } finally {
            outbox.close()
        }
        return Drained(stored, info.recordsWhileHeld, caughtUp = caughtUp, info = info)
    }

    /** The ring's numbers. Just connected, the Omi may still be mounting its SD card: asked again, then said. */
    private suspend fun info(): OmiRingInfo {
        repeat(INFO_TRIES) {
            ring.send(OmiCommand.Info)
            while (true) {
                when (val reply = ring.next()) {
                    is OmiNotification.Info -> return reply.info
                    is OmiNotification.Ack -> if (reply.status != 0) break
                    is OmiNotification.LiveMark -> onLiveMark(reply)
                    else -> {}
                }
            }
        }
        throw StorageNotReady()
    }

    /** One window's records, stored as they come: at most `FLUSH_MILLIS` after, and what came is kept when the link drops. */
    private suspend fun read(start: Long, count: Int): DrainedRun {
        val run = DrainedRun(start, ::store)
        val stream = OmiRecordStream()
        try {
            ring.send(OmiCommand.Read(start, count))
            var flushed = System.nanoTime()
            while (true) {
                when (val reply = ring.next()) {
                    is OmiNotification.ReadBegin -> stream.begin(reply.start)
                    is OmiNotification.Data -> run.add(stream.append(reply.bytes))
                    is OmiNotification.Done -> break
                    is OmiNotification.Ack -> if (reply.status != 0) throw ProtocolException("READ refused: ${reply.status}")
                    is OmiNotification.LiveMark -> onLiveMark(reply)
                    is OmiNotification.Info -> {}
                }
                if (System.nanoTime() - flushed >= FLUSH_MILLIS * 1_000_000) {
                    run.flush()
                    flushed = System.nanoTime()
                }
            }
        } finally {
            run.flush()
        }
        return run
    }

    /** Under the outbox's lock, so an upload that moves this life to another band comes before or after, never within. */
    private fun store(records: List<Pair<Long, ByteArray>>) = synchronized(outbox) {
        var left = records
        while (left.isNotEmpty()) {
            val shared = store.sharedThrough ?: -1
            // Group by (isShared, ringBaseFor(seq)) so pre-live and post-live ranges each land in their own band.
            val firstSeq = left.first().first
            val isShared = firstSeq <= shared
            val base = store.ringBaseFor(firstSeq)
            val part = left.takeWhile { (seq, _) -> (seq <= shared) == isShared && store.ringBaseFor(seq) == base }
            val source = if (isShared) Uploader.SHARED_SOURCE else Uploader.sourceOf(omi)
            val durable = outbox.append(source, part.map { (seq, record) -> base + seq to record })
            if (durable > 0) store.lastSeq = maxOf(store.lastSeq, part.take(durable).maxOf { it.first })
            left = left.drop(durable)
            if (durable < part.size) store.newLife(omi, store.ringId)
        }
    }

    /** Frees every record below `to` and waits for the answer: the Omi drops a command still queued when the link goes. */
    private suspend fun isFreed(ringId: Long?, to: Long): Boolean {
        ring.send(if (ringId != null) OmiCommand.AdvanceId(ringId, to) else OmiCommand.Advance(to))
        while (true) {
            when (val reply = ring.next()) {
                is OmiNotification.LiveMark -> onLiveMark(reply)
                is OmiNotification.Ack -> return when (reply.status) {
                    0 -> true
                    OmiStatus.RING_ID_MISMATCH -> false
                    else -> throw ProtocolException("ADVANCE refused: ${reply.status}")
                }
                else -> {}
            }
        }
    }

    companion object {
        const val WINDOW = 500L
        const val INFO_TRIES = 3
        private const val FLUSH_MILLIS = 1_000L
    }
}

/** The Omi answers that its SD card isn't ready, again and again: seen in the field until it was restarted (#4635). */
class StorageNotReady : Exception("Your Omi’s storage isn’t answering. Turn the Omi off and on.")

class PhoneFull : Exception("This phone is full. Free some space to copy your recordings.")
