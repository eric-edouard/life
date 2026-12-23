package com.ericedouard.life.pendant

/** The records held back from his computer now, as the iPhone's `NotOnTheMac`. */
data class NotOnComputer(
    /** Still on the pendant; null when it hasn't said lately. */
    val pendant: Long?,
    val phone: Long,
    val recordMillis: Long = OmiRecord.MILLIS,
) {
    /** Never claimed while the pendant's side is unknown. */
    val isNothing: Boolean get() = pendant == 0L && phone == 0L

    val total: Long get() = (pendant ?: 0) + phone

    companion object {
        /** A copy this recent still says what the pendant holds: the next one is due by then. */
        private const val RECENT_MILLIS = LinkKeeper.COPY_EVERY_MILLIS + 60_000L

        fun of(status: PendantStatus, now: Long) = NotOnComputer(
            pendant = when {
                status.catchUp != null -> status.catchUp.left
                status.failure == null && status.omi.copiedAt?.let { now - it in 0..RECENT_MILLIS } == true -> 0
                else -> null
            },
            phone = status.queued,
            recordMillis = status.recordMillis,
        )
    }
}

/** "Upload first", then replace by itself: only a copy that ended after he asked, with all of it on his computer, is the end. */
fun NotOnComputer.isUploadedSince(asked: Long, status: PendantStatus) = isNothing && (status.omi.copiedAt ?: 0) >= asked
