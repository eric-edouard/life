package com.ericedouard.life.thread

import com.ericedouard.life.settings.MacStep

/** The one button under an ask that failed for its AI account (the iPhone's `FailedAskAccountStep`): always one that works. */
internal enum class FailedAskAccountStep {
    /** Life refused it for a sign-in, and the computer says no account is in: this phone signs in. */
    SignInHere,
    /** Anything else, an older ask whose account is in since included: the way to the computer stays. */
    AtComputer,
    /** Its account was missing while this ask stood here, and is in now: the same ask again (`ThreadEntry.again`). */
    Repaired;

    companion object {
        /** `wasMissing`: an earlier read, since this ask failed, said so. Done alone proves no repair: another account may be in. */
        fun of(ask: ThreadEntry, status: MacStep.Status?, wasMissing: Boolean, isLatest: Boolean): FailedAskAccountStep = when {
            ask.action != FailureAction.SIGN_IN -> AtComputer
            status == MacStep.Status.Needed -> SignInHere
            status == MacStep.Status.Done && wasMissing && isLatest && ask.again != null -> Repaired
            else -> AtComputer
        }
    }
}
