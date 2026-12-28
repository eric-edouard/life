package com.ericedouard.life.spokenask

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** Ogg Opus window handed to live preview and verified auto-send. */
class HeyLifeAudioWindow(
    val ogg: ByteArray,
    val fromMs: Long,
    val toMs: Long,
    val isContinuation: Boolean = false,
)

/** One timestamped live Opus packet carrying pendant boot, page index, and uptime metadata for loss/restart checks. */
class LiveOpusPacket(
    val startMs: Long,
    val boot: Long,
    val pageIndex: Long,
    val uptimeMs: Long?,
    val data: ByteArray,
)

/** Minimal quiet-range interval used to avoid adding a `spokenask -> voice` or `heylife -> wake` dependency edge. */
data class QuietInterval(val pairingId: String, val startMs: Long, val endMs: Long)

/** Pure quiet overlap check across playback, active phone dictation, and queued quiet-range outbox spans. */
fun isHeyLifeRangeQuiet(
    startMs: Long,
    endMs: Long,
    isPlaybackHeard: Boolean,
    isDictating: Boolean,
    outboxIntervals: List<QuietInterval>,
    pairingId: String?,
): Boolean {
    if (isPlaybackHeard || isDictating) return true
    if (pairingId == null) return false
    return outboxIntervals.any { it.pairingId == pairingId && it.startMs < endMs && startMs < it.endMs }
}

/**
 * Checks whether a live Opus window crossed a pendant restart (`boot` changed or `uptime` went backwards) or lost
 * more than `maxLostMs` of real audio above single-packet jitter (`packetMs`).
 */
fun hasExcessiveLossOrRestart(
    packets: List<LiveOpusPacket>,
    packetMs: Long = SpokenAskLiveAudio.LIVE_PACKET_MS,
    maxLostMs: Long = 200L,
): Boolean {
    if (packets.size < 2) return false
    var lostMs = 0L
    for (i in 1 until packets.size) {
        val left = packets[i - 1]
        val right = packets[i]
        if (left.boot != right.boot) return true
        val gap = if (right.pageIndex != left.pageIndex && left.uptimeMs != null && right.uptimeMs != null) {
            val delta = right.uptimeMs - left.uptimeMs
            if (delta < 0L) return true
            delta - packetMs
        } else {
            right.startMs - (left.startMs + packetMs)
        }
        if (gap > packetMs) {
            lostMs += gap
            if (lostMs > maxLostMs) return true
        }
    }
    return false
}

/**
 * Shared volatile ring buffer of live pendant Opus packets, window encoding, loss/restart checks, and quiet guards.
 * Kept apart from wake detection and "Hey Life" session following so other spoken-ask triggers can share it.
 */
class SpokenAskLiveAudio(
    private val isPlaybackHeard: () -> Boolean,
    private val isDictating: () -> Boolean,
    private val readQuietIntervals: suspend () -> List<QuietInterval>,
    private val encodeOggOpus: (List<ByteArray>) -> ByteArray?,
    private val pressIntervals: suspend () -> List<QuietInterval> = readQuietIntervals,
) {
    private val liveOpusPackets = ArrayDeque<LiveOpusPacket>()

    private val covered = MutableStateFlow(0L)
    @Volatile var epoch = 0L
        private set

    /** Appends live Opus packets and trims the ring buffer to the bounded volatile window. */
    fun append(packets: List<LiveOpusPacket>, receivedAtMillis: Long) {
        synchronized(liveOpusPackets) {
            for (packet in packets) {
                liveOpusPackets.addLast(packet)
            }
            trimLocked(receivedAtMillis)
            covered.value = liveOpusPackets.lastOrNull()?.let { it.startMs + LIVE_PACKET_MS } ?: 0L
        }
    }

    /** Clears all retained live Opus packets from RAM. */
    fun clear() {
        synchronized(liveOpusPackets) {
            liveOpusPackets.clear()
            covered.value = 0
            epoch++
        }
    }

    /** Only the contiguous, audible suffix belongs in one timed Ogg. Never join across a redaction. */
    suspend fun pressWindow(at: Long, previousAt: Long?, pairing: String): HeyLifeAudioWindow? {
        withTimeoutOrNull(2_000) { covered.first { it >= at } } ?: return null
        if (isDictating() || isPlaybackHeard()) return null
        val cutoff = maxOf(at - 30_000, previousAt ?: Long.MIN_VALUE)
        val quiet = pressIntervals().filter { it.pairingId == pairing && it.startMs < at }
        val from = maxOf(cutoff, quiet.maxOfOrNull { it.endMs } ?: cutoff)
        val packets = synchronized(liveOpusPackets) {
            liveOpusPackets.filter { it.startMs >= from && it.startMs + LIVE_PACKET_MS <= at }
        }
        val last = packets.lastOrNull() ?: return null
        if (at - last.startMs >= 2 * LIVE_PACKET_MS) return null
        var first = packets.lastIndex
        while (first > 0 && packets.size - first < 1_500) {
            val a = packets[first - 1]
            val b = packets[first]
            // Omi timestamps each batch on receipt. Sub-packet jitter is normal, skipped batch numbers aren't.
            if (a.boot != b.boot || b.pageIndex - a.pageIndex !in 0L..1L ||
                b.startMs - a.startMs !in 1L until 2 * LIVE_PACKET_MS ||
                (a.uptimeMs != null && b.uptimeMs != null && b.uptimeMs - a.uptimeMs !in 1L until 2 * LIVE_PACKET_MS)
            ) break
            first--
        }
        val ogg = encodeOggOpus(packets.subList(first, packets.size).map { it.data }) ?: return null
        if (ogg.isEmpty()) return null
        return HeyLifeAudioWindow(ogg, packets[first].startMs, last.startMs + LIVE_PACKET_MS)
    }

    suspend fun maySend(clip: HeyLifeAudioWindow, pairing: String): Boolean {
        val ranges = pressIntervals()
        return !isHeyLifeRangeQuiet(clip.fromMs, clip.toMs, isPlaybackHeard(), isDictating(), ranges, pairing)
    }

    /** Snapshots packets in `[startCutoffMs, throughMs]`, checks loss/restart, and encodes them to Ogg Opus. */
    fun encodeWindow(
        startCutoffMs: Long,
        throughMs: Long?,
        isContinuation: Boolean,
    ): HeyLifeAudioWindow? {
        val snapshot = synchronized(liveOpusPackets) {
            liveOpusPackets.filter { pkt ->
                pkt.startMs >= startCutoffMs && (throughMs == null || pkt.startMs <= throughMs)
            }
        }
        if (snapshot.isEmpty() || hasExcessiveLossOrRestart(snapshot, packetMs = LIVE_PACKET_MS)) return null
        val ogg = encodeOggOpus(snapshot.map { it.data }) ?: return null
        return HeyLifeAudioWindow(
            ogg = ogg,
            fromMs = snapshot.first().startMs,
            toMs = snapshot.last().startMs + LIVE_PACKET_MS,
            isContinuation = isContinuation,
        )
    }

    /** Checks whether `[startMs, endMs]` overlaps playback, dictation, or a queued quiet range for `pairingId`. */
    suspend fun isRangeQuiet(startMs: Long, endMs: Long, pairingId: String?): Boolean {
        val outboxEntries = runCatching { readQuietIntervals() }.getOrDefault(emptyList())
        return isHeyLifeRangeQuiet(
            startMs = startMs,
            endMs = endMs,
            isPlaybackHeard = isPlaybackHeard(),
            isDictating = isDictating(),
            outboxIntervals = outboxEntries,
            pairingId = pairingId,
        )
    }

    private fun trimLocked(now: Long) {
        val cutoff = now - LIVE_BUFFER_MAX_MS
        while (liveOpusPackets.isNotEmpty() && liveOpusPackets.first().startMs < cutoff) {
            liveOpusPackets.removeFirst()
        }
        while (liveOpusPackets.size > LIVE_MAX_PACKETS) {
            liveOpusPackets.removeFirst()
        }
    }

    companion object {
        const val LIVE_PACKET_MS = 20L
        private const val LIVE_BUFFER_MAX_MS = 120_000L
        private const val LIVE_MAX_PACKETS = 6_000
    }
}
