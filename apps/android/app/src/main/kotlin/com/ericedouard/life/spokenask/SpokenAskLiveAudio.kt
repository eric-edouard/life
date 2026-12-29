package com.ericedouard.life.spokenask

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first

/** Newest live Limitless page metadata for silence-before-press proof. */
data class LivePageEnd(val boot: Long, val pageIndex: Long, val endsWithStopSession: Boolean, val hasAudio: Boolean)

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

    @Volatile var transcriptionOn: Boolean? = null
        private set
    @Volatile private var enabledAt = Long.MIN_VALUE

    fun resetTranscription() {
        transcriptionOn = null
        enabledAt = Long.MIN_VALUE
    }

    /** Settings may arrive after wake detection starts. Only a known transition clears live audio, but a press takes none
     * from before the first reading that says on: it may have been off until then. */
    fun transcription(enabled: Boolean?, now: Long = System.currentTimeMillis()) {
        val old = transcriptionOn
        if (enabled == null || enabled == old) return
        if (old != null) clear()
        if (enabled) enabledAt = now
        transcriptionOn = enabled
    }

    private val covered = MutableStateFlow(0L)
    private val _latestPageEnd = MutableStateFlow<LivePageEnd?>(null)
    internal val latestPageEnd: StateFlow<LivePageEnd?> = _latestPageEnd.asStateFlow()
    @Volatile var epoch = 0L
        private set

    internal fun hasCoverage(at: Long): Boolean = covered.value >= at

    /** The newest live Limitless page and how it ends, sound or not. Call it once the page's packets are appended. */
    fun recordPageEnd(boot: Long, pageIndex: Long, endsWithStopSession: Boolean, hasAudio: Boolean) {
        synchronized(liveOpusPackets) {
            val newest = _latestPageEnd.value
            if (newest != null && newest.boot == boot && pageIndex < newest.pageIndex) return
            _latestPageEnd.value = LivePageEnd(boot, pageIndex, endsWithStopSession, hasAudio)
        }
    }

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
            _latestPageEnd.value = null
            epoch++
        }
    }

    internal suspend fun awaitCoverage(at: Long) {
        covered.first { it >= at }
    }

    /** Only the contiguous, audible suffix belongs in one timed Ogg. Never join across a redaction.
     * When `allowSilenceEnd` is true, silence after the last sound has been proved by the pendant's stop marker and status. */
    internal suspend fun contiguousWindow(
        cutoff: Long,
        at: Long,
        pairing: String,
        allowSilenceEnd: Boolean = false,
        provedPage: LivePageEnd? = null,
    ): HeyLifeAudioWindow? {
        if (isDictating() || isPlaybackHeard()) return null
        val quiet = pressIntervals().filter { it.pairingId == pairing && it.startMs < at }
        val from = maxOf(cutoff, enabledAt, quiet.maxOfOrNull { it.endMs } ?: cutoff)
        val packets = synchronized(liveOpusPackets) {
            if (allowSilenceEnd && provedPage != null && _latestPageEnd.value != provedPage) return null
            liveOpusPackets.filter { it.startMs + LIVE_PACKET_MS <= at }
        }
        val last = packets.lastOrNull() ?: return null
        if (last.startMs < from) return null
        if (allowSilenceEnd) {
            val page = provedPage ?: return null
            // Its sound must be on that page, or on the one before when that page only closes. Anything else is a page lost.
            val holdsLastSound = last.pageIndex == page.pageIndex || !page.hasAudio && last.pageIndex == page.pageIndex - 1
            if (!page.endsWithStopSession || last.boot != page.boot || !holdsLastSound) return null
        } else if (at - last.startMs >= 2 * LIVE_PACKET_MS) {
            return null
        }
        var first = packets.lastIndex
        while (packets.size - first < (at - cutoff) / LIVE_PACKET_MS) {
            val b = packets[first]
            if (b.startMs - cutoff < LIVE_PACKET_MS) break
            // Inspect the predecessor even outside the clip. Consecutive pages prove a silent gap.
            val a = packets.getOrNull(first - 1) ?: return null
            if (quiet.any { a.startMs < it.endMs && a.startMs + LIVE_PACKET_MS > it.startMs }) break
            val pages = b.pageIndex - a.pageIndex
            if (a.boot != b.boot || pages !in 0L..1L) return null
            val delta = b.startMs - a.startMs
            val uptime = if (a.uptimeMs != null && b.uptimeMs != null) b.uptimeMs - a.uptimeMs else delta
            if (delta <= 0 || uptime <= 0) return null
            if (delta >= 2 * LIVE_PACKET_MS || uptime >= 2 * LIVE_PACKET_MS) {
                if (pages != 1L) return null
                break
            }
            // What he said may start before transcription was known to be on: the recording knows.
            if (a.startMs < enabledAt) return null
            if (a.startMs < from) break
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
