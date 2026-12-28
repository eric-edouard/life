package com.ericedouard.life.wake

/**
 * Pure wake-candidate gating ported verbatim from iOS `Kit/Sources/AudioPipeline/HeyLife/HeyLifeWakeGate.swift`:
 * computes page and wake intervals on the device clock when valid (falling back to `receivedAtMillis`),
 * enforces the 2.0 s refractory window, and never consumes the refractory window until the caller calls [accept].
 */
class HeyLifeWakeGate(lastCandidateMillis: Long? = null) {
    data class Range(val startMillis: Long, val endMillis: Long) {
        fun overlaps(other: Range): Boolean = startMillis < other.endMillis && other.startMillis < endMillis
    }

    data class PageSpan(
        val interval: Range,
        val hasValidDeviceClock: Boolean,
        val pageEndMillis: Long,
    )

    data class Candidate(
        val startMillis: Long,
        val endMillis: Long,
        val range: Range,
        val refractoryKey: Long,
    )

    var lastCandidateMillis: Long? = lastCandidateMillis
        private set

    fun reset() {
        lastCandidateMillis = null
    }

    /** First pass: checks `score >= threshold`, finiteness, and refractory window without consuming it. */
    fun candidate(
        score: Float,
        threshold: Float,
        deviceTimeMillis: Long,
        packetCount: Int,
        receivedAtMillis: Long,
    ): Candidate? {
        if (!score.isFinite() || !threshold.isFinite() || score < threshold) return null
        val span = pageSpan(deviceTimeMillis, packetCount, receivedAtMillis)
        val refractoryKey = if (span.hasValidDeviceClock) deviceTimeMillis else span.pageEndMillis
        val previous = lastCandidateMillis
        if (previous != null && refractoryKey - previous < REFRACTORY_MILLIS) return null
        val endMillis = if (span.hasValidDeviceClock) span.pageEndMillis else receivedAtMillis
        val startMillis = endMillis - WAKE_SPAN_MILLIS
        return Candidate(
            startMillis = startMillis,
            endMillis = endMillis,
            range = Range(startMillis, endMillis),
            refractoryKey = refractoryKey,
        )
    }

    /** Commits a non-suppressed candidate, advancing the refractory window. */
    fun accept(candidate: Candidate) {
        lastCandidateMillis = candidate.refractoryKey
    }

    companion object {
        const val REFRACTORY_MILLIS: Long = 2_000L
        const val WAKE_SPAN_MILLIS: Long = 1_500L
        /** Matches iOS `ClockModel.earliestPlausibleMillis` (2020-01-01T00:00:00Z). */
        const val EARLIEST_PLAUSIBLE_MILLIS: Long = 1_577_836_800_000L
        /** Matches iOS `DeviceKind.packetMillis`. */
        const val PACKET_MILLIS: Long = 20L

        fun pageSpan(deviceTimeMillis: Long, packetCount: Int, receivedAtMillis: Long): PageSpan {
            var mulOverflow = false
            val durationMs = try {
                Math.multiplyExact(packetCount.toLong(), PACKET_MILLIS)
            } catch (_: ArithmeticException) {
                mulOverflow = true
                0L
            }
            var addOverflow = false
            val pageEndMs = if (!mulOverflow) {
                try {
                    Math.addExact(deviceTimeMillis, durationMs)
                } catch (_: ArithmeticException) {
                    addOverflow = true
                    0L
                }
            } else {
                0L
            }
            val hasValidDeviceClock =
                deviceTimeMillis > EARLIEST_PLAUSIBLE_MILLIS && !mulOverflow && !addOverflow
            if (hasValidDeviceClock) {
                val end = maxOf(pageEndMs, deviceTimeMillis)
                return PageSpan(Range(deviceTimeMillis, end), hasValidDeviceClock = true, pageEndMillis = pageEndMs)
            }
            val safeDuration = if (mulOverflow) 0L else maxOf(0L, durationMs)
            val start = receivedAtMillis - safeDuration
            return PageSpan(Range(start, receivedAtMillis), hasValidDeviceClock = false, pageEndMillis = receivedAtMillis)
        }
    }
}

/**
 * Policy for `voice.heyLifeCheck` (`#5496`): `wake` is the default — once his voice on "Hey Life" is confirmed,
 * clearly non-owner speech after it is cut while unsure/short words stay marked partly unconfirmed.
 * `everything` enforces the stricter check across every turn.
 */
enum class WakeCheckMode(val wire: String) {
    Wake("wake"),
    Everything("everything"),
    ;

    val isWakeEnough: Boolean get() = this == Wake

    companion object {
        fun of(raw: String?): WakeCheckMode =
            if (raw?.trim() == Everything.wire) Everything else Wake
    }
}
