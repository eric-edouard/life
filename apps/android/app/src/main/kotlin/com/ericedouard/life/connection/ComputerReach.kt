package com.ericedouard.life.connection

import com.ericedouard.life.connector.LifeError
import kotlinx.serialization.Serializable

/**
 * Whether his computer answers this phone, told him once each way (the iPhone's `MacReach`): down when it stayed silent
 * for `DOWN_AFTER_MILLIS` with the phone online all along, back at its next answer. The phone is the watcher because a
 * computer that is down can't say so. A change counts as told only once its notification was posted (`told`).
 */
@Serializable
data class ComputerReach(val silentSince: Long? = null, private val isToldDown: Boolean = false) {
    enum class Change { Down, Back }

    /** What one read's end says about the computer. */
    enum class Evidence {
        Answered, Silent, PhoneOffline, Unknown;

        companion object {
            fun of(error: Throwable?, hasNetwork: Boolean): Evidence = when (error) {
                // Its own refusal is the computer answering; an unknown-phone refusal never counts as back.
                null, is LifeError.Refused -> Answered
                LifeError.UnknownPhone -> Unknown
                LifeError.Unreachable -> if (hasNetwork) Silent else PhoneOffline
                // A proxy's page in front of a computer that is gone.
                is LifeError.Failed -> if (error.isGateways) Silent else Unknown
                else -> Unknown
            }
        }
    }

    /** A read ended at `at` (epoch milliseconds): where that leaves it, and the change to tell him, if any. */
    fun heard(evidence: Evidence, at: Long): Pair<ComputerReach, Change?> = when (evidence) {
        Evidence.Unknown -> this to null
        Evidence.PhoneOffline -> copy(silentSince = null) to null
        Evidence.Answered -> copy(silentSince = null) to Change.Back.takeIf { isToldDown }
        Evidence.Silent -> {
            val since = silentSince ?: at
            copy(silentSince = since) to Change.Down.takeIf { !isToldDown && at - since >= DOWN_AFTER_MILLIS }
        }
    }

    /** His notification of `change` was posted. */
    fun told(change: Change) = copy(isToldDown = change == Change.Down)

    companion object {
        const val DOWN_AFTER_MILLIS = 120_000L
    }
}
