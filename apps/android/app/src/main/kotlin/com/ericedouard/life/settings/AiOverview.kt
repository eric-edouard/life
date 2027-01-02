package com.ericedouard.life.settings

import com.ericedouard.life.answers.WireInstant
import java.time.Duration
import java.time.Instant
import kotlinx.serialization.Serializable

/** The AI accounts Life runs on, `read_settings`' `aiOverview`. */
@Serializable data class AiOverview(
    val memory: Memory,
    val askLife: User,
    val agents: User,
    /** The agents' second account, by its name, for when the first runs out. */
    val backup: String? = null,
    /** Each signed-in account's plan; null before it was read. */
    val accounts: List<AiAccount>? = null,
    val privacy: Activity? = null,
) {
    @Serializable data class Activity(val coverage: String, val events: List<Attempt>, val since: WireInstant? = null)

    @Serializable data class Attempt(val at: WireInstant, val recipient: String, val categories: List<String>, val outcome: String) {
        val materials: String get() = when (categories) {
            listOf("text") -> "Text"
            listOf("image") -> "Pictures"
            listOf("text", "image"), listOf("image", "text") -> "Text and pictures"
            else -> "Unknown"
        }
    }

    @Serializable data class Memory(val provider: String, val engine: String? = null, val status: String? = null, val usage: Usage? = null) {
        /** The memory's own login's reading, never one of `accounts`. */
        @Serializable data class Usage(val usedPercent: Double, val resetsAt: WireInstant? = null)

        /** The provider's display name when Memory AI is set up; null when deferred ("Not set up") or blank. */
        val configuredProvider: String?
            get() = provider.trim().takeIf { it.isNotEmpty() && !it.equals("Not set up", ignoreCase = true) }
    }

    /** Ask Life or the agents: `instanceId` is the row of `accounts` it runs on, `effective` its name and model. */
    @Serializable data class User(
        val effective: String,
        val instanceId: String? = null,
        val status: String? = null,
        val switch: Switch? = null,
        val hasNoAccount: Boolean? = null,
        /** Its account is known not to run. Null is no proof that it does: nothing may have been read. */
        val isUnready: Boolean? = null,
        /** Why Ask Life is off, `needed` or `paused`; null while it is on. */
        val setup: String? = null,
    ) {
        /** A move to another account, under way or failed. */
        @Serializable data class Switch(val status: String? = null, val target: String, val reason: String)

        /** The same, as one sentence's part. */
        val words: String get() = effective.replace(" · ", ", ")
    }

    /** Why Ask Life and his agents run on nothing, as the computer declares it; null while they are on (the iPhone's `offWords`). */
    val offWords: String?
        get() = when (askLife.setup) {
            null -> null
            "needed" -> "Not set up yet"
            "paused" -> "Automatic work is off"
            else -> "Off"
        }

    /** Who carries on when his usual AI runs out. */
    val backupWords: String
        get() = if (backup == null) "Nobody takes over" else if (askLife.setup != null) "Nobody takes over now" else "$backup takes over"

    fun account(id: String): AiAccount? = accounts?.firstOrNull { it.instanceId == id }
}

/** One AI account's plan as T3 last read it. Two accounts of one provider are two rows, told apart by `instanceId` alone. */
@Serializable data class AiAccount(
    val instanceId: String,
    val driver: String,
    val label: String,
    val windows: List<Window> = emptyList(),
    val savedResets: SavedResets? = null,
    /** When T3 last read it. */
    val checkedAt: WireInstant? = null,
    /** T3 may not read this account's plan until he allows it. */
    val needsUsageAccess: Boolean = false,
) {
    @Serializable data class Window(
        val id: String,
        val label: String,
        /** The models it counts; none: all of them. */
        val modelIds: List<String>? = null,
        val resetsAt: WireInstant? = null,
        /** Null once its reset has passed: unknown until it is read again. */
        val usedPercent: Double? = null,
        val windowDurationMins: Long? = null,
    ) {
        val left: Double? get() = usedPercent?.let { (1 - it / 100).coerceIn(0.0, 1.0) }

        /** Null when its use, reset or length is unknown, once it has reset, and once it is used up: never a guess. */
        fun pace(now: Instant): UsagePace? {
            val used = usedPercent?.takeIf { it <= 99 } ?: return null
            val end = resetsAt?.takeIf { it > now } ?: return null
            val whole = windowDurationMins?.takeIf { it > 0 }?.let { it * 60.0 } ?: return null
            val gone = ((whole - Duration.between(now, end).seconds) / whole).coerceIn(0.0, 1.0)
            val lead = used - gone * 100
            return UsagePace(if (lead > 5) UsagePace.State.Ahead else if (lead < -5) UsagePace.State.Under else UsagePace.State.On, 1 - gone)
        }
    }

    /** Resets his plan saved for him to use. */
    @Serializable data class SavedResets(val count: Int, val nextExpiresAt: WireInstant? = null, val options: List<Option>? = null) {
        @Serializable data class Option(val creditId: String, val count: Int, val label: String, val description: String = "", val expiresAt: WireInstant? = null)
    }
}

/** How a window's use compares with the time gone by in it: within 5 points of an even use is on pace. `evenLeft`: what an
 * even use would leave now, from 0 to 1. */
data class UsagePace(val state: State, val evenLeft: Double) {
    enum class State { Ahead, On, Under }

    /** Where its mark sits on a bar of what is left: inside it at both ends. */
    val place: Double get() = evenLeft.coerceIn(0.02, 0.98)

    val words: String
        get() = when (state) {
            State.Ahead -> "Ahead of pace"
            State.On -> "On pace"
            State.Under -> "Under pace"
        }

    /** The same for TalkBack, with what the mark shows. */
    val spoken: String
        get() = words + when (state) {
            State.Ahead -> ": it is being used faster than the time passes."
            State.On -> ": it lasts until it resets."
            State.Under -> ": some will be left when it resets."
        }
}
