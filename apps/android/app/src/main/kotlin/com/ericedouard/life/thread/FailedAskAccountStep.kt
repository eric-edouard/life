package com.ericedouard.life.thread

import com.ericedouard.life.settings.MacStep

/** What an ask that failed for its AI account offers now (the iPhone's `FailedAskAccountStep`). */
internal enum class FailedAskAccountStep {
    /** The computer says no account is in: this phone signs in. */
    SignInHere,
    /** Unread, waiting there, or another account is in: only the computer can tell more. */
    AtComputer,
    /** It was missing while this ask stood here, and is in now. */
    Repaired;

    companion object {
        /** `wasMissing`: an earlier read, since this ask failed, said so. Done alone proves no repair: another account may be in. */
        fun of(status: MacStep.Status?, wasMissing: Boolean): FailedAskAccountStep = when {
            status == MacStep.Status.Needed || status == MacStep.Status.Broken -> SignInHere
            status == MacStep.Status.Done && wasMissing -> Repaired
            else -> AtComputer
        }
    }
}
