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
        /** Whether `ask` stopped on one of these. An older ask keeps only its way to AI usage. */
        fun isFor(ask: ThreadEntry, isLatest: Boolean): Boolean = when (ask.action) {
            FailureAction.SET_UP_AI -> isLatest
            FailureAction.AGENTS_SETTINGS -> true
            null -> isLatest && ask.code == AskCode.SERVICE_OFF
            else -> false
        }

        /** `wasMissing`: a read since this ask failed showed what it lacked. Ready alone proves no repair: the ask may have
         * failed for something else. Null: nothing to offer. */
        fun of(ask: ThreadEntry, readiness: AskLifeReadiness, wasMissing: Boolean, isLatest: Boolean): FailedAskSetupStep? {
            if (!isFor(ask, isLatest)) return null
            val again = Again.takeIf { ask.again != null }
            val isRepaired = isLatest && wasMissing && readiness == AskLifeReadiness.Ready
            return when (ask.action) {
                FailureAction.SET_UP_AI -> if (isRepaired) again else SetUpAi
                FailureAction.AGENTS_SETTINGS -> again.takeIf { isRepaired } ?: AiUsage
                // An older computer says off for both, so only a known pause names its setting.
                else -> if (readiness == AskLifeReadiness.Paused) Automation else again
            }
        }
    }
}
