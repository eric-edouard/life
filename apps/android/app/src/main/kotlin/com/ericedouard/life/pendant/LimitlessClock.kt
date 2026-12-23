package com.ericedouard.life.pendant

import java.io.File
import kotlinx.serialization.Serializable

/** The first page a Limitless Pendant opened after this phone set its clock: within one start of the Pendant its clock is
 * its uptime plus an offset that only a set changes, so this times every other page of that start. */
@Serializable data class ClockAnchor(val page: Long, val boot: Long, val uptime: Long, val openedAt: Long)

/**
 * When a Limitless page was recorded: the iPhone's `ClockModel`, for a phone that never reads the Pendant's clock before it
 * sets it, so its drift between two sets isn't corrected. Pages are store pages, with their flash life's band.
 */
class LimitlessClock(private val store: PendantStore, private val now: () -> Long = System::currentTimeMillis) {
    /** When `page` was opened, epoch ms; null when nothing trustworthy says. */
    fun openedAt(page: Long, of: LimitlessPage): Long? {
        val own = of.openedAt?.takeIf(::isPlausible)
        val uptime = of.uptime ?: return own
        // A start number used again never matches: uptime must run the way the pages do.
        val anchors = anchorsOf(page, of).filter { (it.page <= page) == (it.uptime <= uptime) }
        val anchor = anchors.lastOrNull { it.page <= page } ?: anchors.firstOrNull() ?: return own
        return (anchor.openedAt + uptime - anchor.uptime).takeIf(::isPlausible) ?: own
    }

    /** The server refuses a date that can't be, and the pages it goes with: a corrupt one is left out, and the server reads the page's own clock. */
    private fun isPlausible(millis: Long) = isPlausible(millis, now())

    /** Whether the anchor of the start `of` belongs to is still to come: the Pendant is in it now, as far as is known, and is
     * still this phone's. */
    fun isAwaited(page: Long, of: LimitlessPage) =
        store.lifeOmi != null && store.lifeOmi.equals(store.recorder, ignoreCase = true) && of.uptime != null && Band.base(Band.of(page)) == store.lifeBase && of.boot == store.pendantBoot && anchorsOf(page, of).isEmpty()

    /** The Pendant started again since its clock was last set, so its pages don't say when they were recorded. The first
     * page of the clock this phone set does, for all of them, and the server keeps what a page is first sent with. */
    fun holdsBack(file: File) =
        Outbox.sourceOf(file) == Uploader.LIMITLESS_SOURCE && Outbox.records(file).any { (page, raw) -> isAwaited(page, LimitlessPage(raw)) }

    private fun anchorsOf(page: Long, of: LimitlessPage) =
        store.clockAnchors.filter { Band.of(it.page) == Band.of(page) && it.boot == of.boot }

    companion object {
        /** 2020-01-01: at or below it, the Pendant's clock was never set since its start. */
        private const val EARLIEST_MILLIS = 1_577_836_800_000L

        private const val AHEAD_MILLIS = 86_400_000L

        private fun isPlausible(millis: Long, now: Long) = millis > EARLIEST_MILLIS && millis < now + AHEAD_MILLIS

        /** The anchor `of` gives when it is the first page of a clock this phone set. */
        fun anchor(page: Long, of: LimitlessPage, now: Long): ClockAnchor? {
            val uptime = of.uptime ?: return null
            return of.openedAt?.takeIf { isPlausible(it, now) }?.let { ClockAnchor(page, of.boot, uptime, it) }
        }
    }
}
