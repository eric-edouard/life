package com.ericedouard.life.pendant

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.withTimeoutOrNull

/** When the next copy comes: after its pause, or as soon as he asks (`ask`), and more often while he looks at the page. */
class NextCopy {
    private val asked = Channel<Unit>(Channel.CONFLATED)

    /** The Pendant page is in front of him. */
    val isWatched = MutableStateFlow(false)

    fun ask() {
        asked.trySend(Unit)
    }

    /** `watchedMillis`: the pause while he looks, on a link that is held. An Omi let go of keeps the whole pause: each link costs it speech. */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun pause(millis: Long, watchedMillis: Long = millis) {
        // Asked while a copy ran: that copy was the answer.
        asked.tryReceive()
        withTimeoutOrNull(millis) {
            merge(asked.receiveAsFlow(), isWatched.transformLatest { if (it) { delay(watchedMillis); emit(Unit) } }).first()
        }
    }
}
