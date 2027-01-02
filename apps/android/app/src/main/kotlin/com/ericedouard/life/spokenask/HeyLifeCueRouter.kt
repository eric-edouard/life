package com.ericedouard.life.spokenask

/**
 * Pure decision and deduplication router for eyes-free Hey Life cues (`#5390` + `#5494`).
 * Mirrors `HeyLifeCueRouter.swift`: 4 distinct cues, at most once per `(askId, kind)`, main-thread haptics only,
 * quiet/recording suppression, and exact silent refusal lines so false wakes never buzz or chime.
 */
class HeyLifeCueRouter {
    enum class Kind(val rawValue: String) {
        WAKE("hey-life-wake"),
        SENT("hey-life-sent"),
        ANSWERED("hey-life-answered"),
        FAILURE("hey-life-failure"),
    }

    enum class Haptic { LIGHT, ERROR }

    sealed interface Output {
        data object Silent : Output
        data class Sound(val kind: Kind) : Output
        data class PlayHaptic(val haptic: Haptic) : Output
    }

    data class Context(
        val isOnMainScreen: Boolean = false,
        val isQuiet: Boolean = false,
        val isRecording: Boolean = false,
    )

    private data class Key(val askId: String, val kind: Kind)

    private val played = mutableSetOf<Key>()

    fun markPlayed(askId: String, kind: Kind) {
        played += Key(askId, kind)
        pruneIfNeeded(askId)
    }

    /** Claims `(ask.id, WAKE)` when a fallback background notification should play the wake cue once. */
    fun shouldAttachWakeSound(
        ask: SpokenAskState,
        isFirst: Boolean,
        isInForeground: Boolean,
        context: Context,
    ): Boolean {
        if (!isFirst || isInForeground || kindFor(ask) != Kind.WAKE || context.isQuiet || context.isRecording) {
            return false
        }
        val added = played.add(Key(ask.id, Kind.WAKE))
        if (added) pruneIfNeeded(ask.id)
        return added
    }

    /** Evaluates one `SpokenAskState` transition and returns the cue to emit (at most once per `(askId, kind)`). */
    fun follow(ask: SpokenAskState?, context: Context): Output {
        val kind = ask?.let(::kindFor) ?: return Output.Silent
        if (!played.add(Key(ask.id, kind))) return Output.Silent
        pruneIfNeeded(ask.id)
        if (context.isOnMainScreen) {
            return when (kind) {
                Kind.WAKE, Kind.SENT -> Output.PlayHaptic(Haptic.LIGHT)
                Kind.ANSWERED -> Output.Silent
                Kind.FAILURE -> if (ask.sent != null) Output.Silent else Output.PlayHaptic(Haptic.ERROR)
            }
        }
        if (context.isQuiet || context.isRecording) return Output.Silent
        return Output.Sound(kind)
    }

    fun clear() {
        played.clear()
    }

    private fun pruneIfNeeded(keepingAskId: String) {
        if (played.size > 48) {
            played.retainAll { it.askId == keepingAskId }
        }
    }

    companion object {
        const val SPOKEN_CANCELLED_LINE = "Hey Life was heard, but you cancelled it."
        const val SPOKEN_NO_REQUEST_LINE = "Hey Life was heard, with no request for Life."

        fun isCalmWakeDismissal(line: String): Boolean {
            val trimmed = line.trim()
            return trimmed == SPOKEN_CANCELLED_LINE || trimmed == SPOKEN_NO_REQUEST_LINE
        }

        private val NON_FAILURE_SEND_HELD_LINES = setOf(
            "waiting for a connection",
            "stopped",
            "you stopped this.",
        )

        /** Exact refusal/false-wake lines from `#5494`, stop lines, and calm wake-dismissal lines that stay silent. */
        val nonFailureEntryLines: Set<String> = setOf(
            "stopped",
            "you stopped this.",
            "that wasn’t your voice, so life did nothing.",
            "life didn’t recognize your voice. say \"hey life\" to try again.",
            "life doesn’t know your voice yet. teach it in life’s setup on your computer, or in settings › pendant › voices and words › voice recognition on iphone.",
            "life didn’t know your voice yet, so it did nothing.",
            "life couldn’t check your voice. say \"hey life\" to try again.",
            "someone else was talking when you pressed. say it again if you meant life.",
            "life wasn’t sure that was for it. say it again.",
            "life didn’t hear \"hey life\", so it did nothing.",
            "that request was too old. say it again if you still want it.",
            "life couldn’t tell what you said before the press. say it again.",
            "hey life was heard, but you cancelled it.",
            "hey life was heard, with no request for life.",
        )

        fun kindFor(ask: SpokenAskState): Kind? = when (val phase = ask.phase) {
            SpokenAskState.Phase.Listening -> when {
                ask.sent == null && !ask.isContinuation -> Kind.WAKE
                ask.sent != null -> when (val held = ask.sendHeld) {
                    null -> Kind.SENT
                    else -> normalize(held).let { if (it.isEmpty() || it in NON_FAILURE_SEND_HELD_LINES) null else Kind.FAILURE }
                }
                else -> null
            }
            SpokenAskState.Phase.Transcribing -> when {
                ask.sent == null -> null
                ask.sendHeld == null -> Kind.SENT
                else -> normalize(ask.sendHeld).let { if (it.isEmpty() || it in NON_FAILURE_SEND_HELD_LINES) null else Kind.FAILURE }
            }
            is SpokenAskState.Phase.Answering -> Kind.SENT
            is SpokenAskState.Phase.Answered -> Kind.ANSWERED
            is SpokenAskState.Phase.Ended -> when (phase.reason) {
                HeyLifeEnd.TranscriptionOff, HeyLifeEnd.NoNews -> Kind.FAILURE
                HeyLifeEnd.PendantDropped,
                HeyLifeEnd.LiveLost,
                HeyLifeEnd.Offline,
                HeyLifeEnd.MacNotAnswering,
                HeyLifeEnd.UploadFailed,
                HeyLifeEnd.WakeRefused,
                HeyLifeEnd.SpokenCancelled,
                -> null
            }
            is SpokenAskState.Phase.EntryEnded -> {
                val normalized = normalize(phase.line)
                if (normalized.isEmpty() || normalized in nonFailureEntryLines) null else Kind.FAILURE
            }
        }

        private fun normalize(text: String): String = text
            .trim()
            .replace('\'', '\u2019')
            .replace('\u2018', '\u2019')
            .replace('\u201C', '"')
            .replace('\u201D', '"')
            .lowercase()
    }
}
