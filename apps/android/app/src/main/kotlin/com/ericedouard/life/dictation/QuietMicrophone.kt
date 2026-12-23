package com.ericedouard.life.dictation

import android.content.Context
import android.os.SystemClock
import java.io.OutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/** The phone's microphone, with the time it is on kept for his computer, so the pendant's copy of what he says to the phone is left out. */
class QuietMicrophone(private val context: Context, private val ranges: QuietRanges, private val leaveOut: () -> Unit) {
    /** Never on the main thread. `isWanted` is asked just before it opens. Throws `DictationStartError`; `out` is closed in the end, whatever happens. */
    fun open(out: OutputStream, longest: Long, isWanted: () -> Boolean, ended: () -> Unit): Open {
        var range: String? = null
        try {
            val startedAt = System.currentTimeMillis()
            val since = SystemClock.elapsedRealtime()
            val quiet = ranges.open(startedAt).also { range = it }
            if (!isWanted()) throw DictationStartError(DictationProblem.NotStarted)
            return Open(PhoneMicrophone.open(context, out, longest, ended), quiet, startedAt, since)
        } catch (e: Exception) {
            range?.let(ranges::drop)
            out.close()
            throw e
        }
    }

    inner class Open internal constructor(
        private val microphone: PhoneMicrophone, private val quiet: String, private val startedAt: Long, private val since: Long,
    ) {
        fun level() = microphone.level()

        suspend fun stop() = withContext(NonCancellable + Dispatchers.IO) {
            try {
                microphone.stop()
            } finally {
                ranges.close(quiet, startedAt, SystemClock.elapsedRealtime() - since)
                leaveOut()
            }
        }
    }
}
