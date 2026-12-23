package com.ericedouard.life.pendant

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

/**
 * Holds one pendant's link for good: waits for it to come in range, serves it, and starts over when the link drops. A
 * link that fails or drops soon waits longer each time, even one that copied: a pendant at the edge of range can't drain
 * either battery.
 */
class LinkKeeper<L : AutoCloseable>(
    /** Waits until the pendant is there. */
    private val open: suspend () -> L,
    /** Works on the link. Returns when the pendant must be let go of to go on recording; throws when the link or a copy
     * fails. Calls `settled` after each copy that worked: the second on one link shows it holds. */
    private val serve: suspend (link: L, settled: () -> Unit) -> Unit,
    private val report: (LinkState) -> Unit,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    suspend fun hold(): Nothing {
        var failures = 0
        while (true) {
            // After a failure, what went wrong stays said until a link holds.
            if (failures == 0) report(LinkState.Waiting)
            try {
                var copies = 0
                open().use { link -> serve(link) { if (++copies > 1) failures = 0 } }
                failures = 0
                report(LinkState.LetGo)
                pause(COPY_EVERY_MILLIS)
            } catch (e: Exception) {
                // A timeout is a failure; this caller being stopped is not.
                if (e is CancellationException) currentCoroutineContext().ensureActive()
                report(LinkState.Failed(e))
                pause(RETRY_MILLIS.shl(minOf(failures++, 10)).coerceAtMost(COPY_EVERY_MILLIS))
            }
        }
    }

    companion object {
        /** Between two copies, on a held link or not. Doze may stretch it: the pendant keeps recording meanwhile. */
        const val COPY_EVERY_MILLIS = 5 * 60_000L
        const val RETRY_MILLIS = 2_000L
    }
}

sealed interface LinkState {
    /** Not in range, or connecting. */
    data object Waiting : LinkState

    /** Copied, and let go of so it records (an Omi before custody firmware). */
    data object LetGo : LinkState

    data class Failed(val cause: Exception) : LinkState
}
