package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.Integration

/**
 * Exact Android port of iOS `Kit/Sources/LifeReadState/HeyLifeSetup.swift` (rows C87, C159, C70).
 * A missing/unread fact stays null (never says Ready). A paused pendant is a choice, NEVER a blocker.
 */
data class HeyLifeSetup(
    val needsWords: Boolean = false,
    val voice: Voice? = null,
    val hasPendant: Boolean,
    val isOn: Boolean? = null,
    val readiness: HeyLifeReadiness? = null,
    val isComputerAway: Boolean = false,
    val isPendantAway: Boolean = false,
    val isAiSignedOut: Boolean = false,
    val hasHeard: Boolean = false,
) {
    enum class Voice { Unknown, Known }

    enum class Step(val line: String, val needsHim: Boolean, val fixLabel: String?) {
        Unread("Unknown right now", false, "Check again"),
        Words("Your computer can’t turn speech into words yet.", true, "Set up speech"),
        ComputerAway("Computer offline. Reconnecting…", true, "Check again"),
        Voice("It doesn’t know your voice yet.", true, "Record your voice"),
        NeedsPendant("Needs a pendant", false, "Pair a pendant"),
        Off("Off. Life still hears you, and answers later.", false, null),
        PendantAway("Pendant out of range. Move it closer.", true, "Open pendant"),
        MoreVoice("Voice needs more clips.", true, "Record another sample"),
        AiSignedOut("AI account signed out.", true, "Sign in again"),
        TryIt("Say it once to try it.", false, "Practice “Hey Life”"),
        Ready("Ready. It answers only you.", false, null),
    }

    val next: Step
        get() = when {
            needsWords -> Step.Words
            isComputerAway || readiness?.voiceServerReachable == false -> Step.ComputerAway
            voice == null -> Step.Unread
            voice == Voice.Unknown -> Step.Voice
            !hasPendant -> Step.NeedsPendant
            isOn == false -> Step.Off
            isPendantAway -> Step.PendantAway
            isOftenRefused -> Step.MoreVoice
            isAiSignedOut -> Step.AiSignedOut
            isOn == null || readiness == null -> Step.Unread
            readiness.wakes.verified > 0 || hasHeard -> Step.Ready
            else -> Step.TryIt
        }

    fun line(isReading: Boolean): String =
        if (next == Step.Unread && isReading) "Checking…" else next.line

    private val isOftenRefused: Boolean
        get() {
            val wakes = readiness?.wakes ?: return false
            return wakes.refusedForVoice > 0 && wakes.refusedForVoice >= wakes.verified
        }

    companion object {
        fun isAiSignedOut(ai: Integration?): Boolean {
            if (ai == null) return false
            if (ai.needsSignIn == true) return true
            if (ai.state != Integration.State.WaitingOnUser && ai.state != Integration.State.Broken) return false
            return ai.requirements.any { (it.kind == "sign_in" || it.kind == "key") && it.done == false }
        }
    }
}

/** Compares readiness wake counts before and after a live "Hey Life" try (row C70). */
enum class HeyLifeVoiceCheck {
    Himself,
    NotSure,
    ;

    companion object {
        fun of(before: HeyLifeReadiness?, now: HeyLifeReadiness?): HeyLifeVoiceCheck? {
            val b = before?.wakes ?: return null
            val n = now?.wakes ?: return null
            return when {
                n.verified > b.verified -> Himself
                n.refusedForVoice > b.refusedForVoice -> NotSure
                else -> null
            }
        }
    }
}
