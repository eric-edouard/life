package com.ericedouard.life.pendant

import kotlinx.serialization.Serializable

/** The first page a Limitless Pendant opened after this phone set its clock: within one start of the Pendant its clock is
 * its uptime plus an offset that only a set changes, so this times every other page of that start. */
@Serializable data class ClockAnchor(val page: Long, val boot: Long, val uptime: Long, val openedAt: Long)

/**
 * When a Limitless page was recorded: the iPhone's `ClockModel`, for a phone that never reads the Pendant's clock before it
 * sets it, so its drift between two sets isn't corrected. Pages are store pages, with their flash life's band.
 */
class LimitlessClock(private val store: PendantStore) {
    /** When `page` was opened, epoch ms; null when nothing trustworthy says. */
    fun openedAt(page: Long, of: LimitlessPage): Long? {
        val own = of.openedAt?.takeIf { it > EARLIEST_MILLIS }
        val uptime = of.uptime ?: return own
        // A start number used again never matches: uptime must run the way the pages do.
        val anchors = anchorsOf(page, of).filter { (it.page <= page) == (it.uptime <= uptime) }
        val anchor = anchors.lastOrNull { it.page <= page } ?: anchors.firstOrNull() ?: return own
        return anchor.openedAt + uptime - anchor.uptime
    }

    /** Whether the anchor of the start `of` belongs to is still to come: the Pendant is in it now, as far as is known. */
    fun isAwaited(page: Long, of: LimitlessPage) =
        of.uptime != null && Band.base(Band.of(page)) == store.lifeBase && of.boot == store.pendantBoot && anchorsOf(page, of).isEmpty()

    private fun anchorsOf(page: Long, of: LimitlessPage) =
        store.clockAnchors.filter { Band.of(it.page) == Band.of(page) && it.boot == of.boot }

    companion object {
        /** 2020-01-01: at or below it, the Pendant's clock was never set since its start. */
        private const val EARLIEST_MILLIS = 1_577_836_800_000L

        /** The anchor `of` gives when it is the first page of a clock this phone set. */
        fun anchor(page: Long, of: LimitlessPage): ClockAnchor? {
            val uptime = of.uptime ?: return null
            return of.openedAt?.takeIf { it > EARLIEST_MILLIS }?.let { ClockAnchor(page, of.boot, uptime, it) }
        }
    }
}
