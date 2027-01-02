package com.ericedouard.life.thread

import com.ericedouard.life.settings.ai.AskLifeReadiness

/** The one button under an ask that found Ask Life not set up, paused or with no account chosen (the iPhone's
 * `FailedAskSetupStep`). Each opens a place; only his tap there changes anything. */
internal enum class FailedAskSetupStep {
    /** The computer's own AI setup. */
    SetUpAi,
    /** Where he turned Ask Life off. */
    Automation,
    /** Where he picks Ask Life's account. */
    AiUsage,
    /** The same ask again (`ThreadEntry.again`). */
    Again;

    companion object {
        /** Whether `ask` stopped on one of these. An older one has nothing to offer here. */
        fun isFor(ask: ThreadEntry, isLatest: Boolean): Boolean = when (ask.action) {
            FailureAction.SET_UP_AI -> true
            FailureAction.AGENTS_SETTINGS -> isLatest
            null -> isLatest && ask.code == AskCode.SERVICE_OFF
            else -> false
        }

        /** `wasMissing`: a read since this ask failed showed its account missing. Ready alone proves no repair of a missing
         * choice, which may have failed for something else; `SET_UP_AI` itself says setup was missing. Null: nothing to offer. */
        fun of(ask: ThreadEntry, readiness: AskLifeReadiness, wasMissing: Boolean, isLatest: Boolean): FailedAskSetupStep? {
            if (!isLatest || !isFor(ask, isLatest)) return null
            val again = Again.takeIf { ask.again != null }
            val isReady = readiness == AskLifeReadiness.Ready
            return when (ask.action) {
                FailureAction.SET_UP_AI -> if (isReady) again else SetUpAi
                FailureAction.AGENTS_SETTINGS -> again.takeIf { isReady && wasMissing } ?: AiUsage
                // An older computer says off for both, so only a known pause names its setting.
                else -> if (readiness == AskLifeReadiness.Paused) Automation else again
            }
        }
    }
}
