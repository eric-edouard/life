package com.ericedouard.life.watch

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Shared Wearable Data Layer contract between `:app` (phone) and `:wear` (watch).
 * The watch holds ZERO auth tokens or pairing secrets: the phone pushes sanitized read-only snapshots here,
 * and pushes an explicit `cleared = true` snapshot with a higher sequence on unpair, re-pair, or hidden-reveal.
 */
object WatchWire {
    /** DataClient path for the latest snapshot (latest-wins over Wearable Data Layer). */
    const val SNAPSHOT_PATH = "/life/watch/snapshot"
    /** DataMap key storing UTF-8 JSON of [WatchSnapshot]. */
    const val SNAPSHOT_KEY = "snapshot"
    /** Reserved MessageClient prefix for W1b watch -> phone actions (never queued). */
    const val COMMAND_PREFIX = "/life/watch/cmd/"
    /** Watch -> phone live command path (`MessageClient`, never queued). */
    const val COMMAND_PATH = "${COMMAND_PREFIX}run"
    /** Phone -> watch live command reply path (`MessageClient`). */
    const val REPLY_PATH = "${COMMAND_PREFIX}reply"
}

/**
 * Pendant recording & status glance for the watch (`RecordingGlance.swift` + Android `PendantGlance`).
 * The phone stamps `currentUntilMillis` and `batteryCurrentUntilMillis`; the watch only compares with its own clock.
 */
@Serializable
data class WatchRecordingGlance(
    val connected: Boolean,
    val microphone: Microphone? = null,
    val reportedAtMillis: Long? = null,
    /** Until when `microphone` counts as current; null if already stale/disconnected; `Long.MAX_VALUE` for held pause. */
    val currentUntilMillis: Long? = null,
    val pending: Pending? = null,
    val failed: Request? = null,
    val battery: Int? = null,
    val batteryCurrentUntilMillis: Long? = null,
    val batteryLow: Boolean = false,
    val heard: Heard? = null,
    /** Honest status line from Android `PendantGlance` (covers Omi pendants that never report recording state). */
    val statusHeadline: String? = null,
    val statusDetail: String? = null,
    val needsAttention: Boolean = false,
) {
    @Serializable enum class Microphone {
        @SerialName("recording") Recording,
        @SerialName("paused") Paused,
        @SerialName("unrecognized") Unrecognized,
    }

    @Serializable enum class Request {
        @SerialName("pause") Pause,
        @SerialName("resume") Resume,
    }

    @Serializable enum class Sound {
        @SerialName("hearing") Hearing,
        @SerialName("quiet") Quiet,
    }

    @Serializable data class Pending(val request: Request, val untilMillis: Long)
    @Serializable data class Heard(val sound: Sound, val atMillis: Long)

    sealed interface Reading {
        data class Confirmed(val microphone: Microphone, val atMillis: Long) : Reading
        data class LastKnown(val microphone: Microphone, val atMillis: Long) : Reading
        data object Unknown : Reading
    }

    enum class Change { None, Evidence, Sound, State }

    fun reading(nowMillis: Long): Reading {
        val mic = microphone ?: return Reading.Unknown
        val at = reportedAtMillis ?: return Reading.Unknown
        val isCurrent = connected && currentUntilMillis != null && nowMillis < currentUntilMillis
        return if (isCurrent) Reading.Confirmed(mic, at) else Reading.LastKnown(mic, at)
    }

    fun pendingRequest(nowMillis: Long): Request? = pending?.takeIf { nowMillis < it.untilMillis }?.request

    fun batteryIsCurrent(nowMillis: Long): Boolean =
        batteryCurrentUntilMillis != null && nowMillis < batteryCurrentUntilMillis

    /** Low only while the level is current: an old low reading may have been charged since. */
    fun batteryIsLow(nowMillis: Long): Boolean = batteryLow && batteryIsCurrent(nowMillis)

    fun batteryLine(nowMillis: Long): String? = battery?.let { level ->
        if (batteryIsCurrent(nowMillis)) "$level%" else "Last $level%"
    }

    /** What a watch tap would ask for (used by W1b): never a blind toggle when disconnected or waiting. */
    fun toggle(nowMillis: Long): Request? {
        if (!connected || pendingRequest(nowMillis) != null) return null
        return when (microphone) {
            Microphone.Recording -> Request.Pause
            Microphone.Paused -> Request.Resume
            Microphone.Unrecognized, null -> null
        }
    }

    fun headline(nowMillis: Long): String {
        val waiting = pendingRequest(nowMillis)
        if (waiting != null) return if (waiting == Request.Pause) "Pausing…" else "Resuming…"
        return when (val r = reading(nowMillis)) {
            is Reading.Confirmed -> when (r.microphone) {
                Microphone.Recording -> "Recording"
                Microphone.Paused -> "Paused"
                Microphone.Unrecognized -> statusHeadline ?: "Connected"
            }
            is Reading.LastKnown -> when (r.microphone) {
                Microphone.Recording -> "Last known: Recording"
                Microphone.Paused -> "Last known: Paused"
                Microphone.Unrecognized -> statusHeadline ?: "Out of reach"
            }
            Reading.Unknown -> statusHeadline ?: if (connected) "Connected" else "Out of reach"
        }
    }

    fun soundLine(): String? = when (heard?.sound) {
        Sound.Hearing -> "Hearing speech"
        Sound.Quiet -> "Quiet"
        null -> null
    }

    /** Timestamps after `nowMillis` when this reading ages out and should re-render. */
    fun changeDatesAfter(nowMillis: Long): List<Long> =
        listOfNotNull(currentUntilMillis, pending?.untilMillis, batteryCurrentUntilMillis)
            .filter { it > nowMillis && it < Long.MAX_VALUE }
            .sorted()

    /** Diffs against previously sent glance to avoid spamming Data Layer on noisy sound ticks (`RecordingGlance.swift`). */
    fun changeFrom(shown: WatchRecordingGlance): Change {
        val sameState = copy(
            heard = shown.heard,
            battery = shown.battery,
            batteryCurrentUntilMillis = shown.batteryCurrentUntilMillis,
            reportedAtMillis = shown.reportedAtMillis,
            currentUntilMillis = shown.currentUntilMillis,
            pending = shown.pending,
        ) == shown && pending?.request == shown.pending?.request
        if (!sameState) return Change.State
        if (heard?.sound != shown.heard?.sound) return Change.Sound
        val at = reportedAtMillis
        val shownAt = shown.reportedAtMillis
        return if (at != null && shownAt != null && at - shownAt >= REFRESH_AFTER_MILLIS) Change.Evidence else Change.None
    }

    companion object {
        const val SOUND_STEP_MILLIS = 60_000L
        const val REFRESH_AFTER_MILLIS = 180_000L
    }
}

/** One waiting card summarized safely for the watch wrist (never includes tokens or sensitive draft bodies). */
@Serializable
data class WatchCard(
    val ref: String,
    val title: String,
    val cardVersion: String = "",
    val hasDraft: Boolean = false,
    /** Sanitized recipient/channel line for non-sensitive drafts; ALWAYS null when [isSensitive] is true. */
    val recipient: String? = null,
    /** Clipped preview of non-sensitive draft text; ALWAYS null when [isSensitive] is true. */
    val draftPreview: String? = null,
    val deadlineMillis: Long? = null,
    /** True for sign-in, admin, verifiesOwner, or unlocksHost cards (draft redacted, phone-only action). */
    val isSensitive: Boolean = false,
    val canSend: Boolean = false,
    val canReply: Boolean = false,
    val canLater: Boolean = false,
)

/** Next upcoming calendar event summarized for the watch. */
@Serializable
data class WatchEvent(
    val title: String,
    val startsAtMillis: Long,
    val place: String? = null,
)

/**
 * Complete phone -> watch snapshot pushed over Wearable Data Layer (`WatchWire.SNAPSHOT_PATH`).
 * Contains NO auth tokens, NO pairing credentials, and NO hidden-in-Life content.
 */
@Serializable
data class WatchSnapshot(
    val sequence: Long,
    val sentAtMillis: Long,
    /** True when the phone unpaired or switched pairings: watch wipes its local copy immediately. */
    val cleared: Boolean = false,
    val recording: WatchRecordingGlance? = null,
    val cardsReadAtMillis: Long? = null,
    val waitingCount: Int = 0,
    val cards: List<WatchCard> = emptyList(),
    val nextEventReadAtMillis: Long? = null,
    val nextEvent: WatchEvent? = null,
    val workReadAtMillis: Long? = null,
    val working: List<String> = emptyList(),
) {
    /** Waiting cards still fresh enough to display (`< 12h` old). */
    fun visibleCards(nowMillis: Long): List<WatchCard> {
        if (cleared) return emptyList()
        val readAt = cardsReadAtMillis ?: return emptyList()
        return if (nowMillis - readAt >= DROPPED_AFTER_MILLIS) emptyList() else cards
    }

    /** Total waiting card count if fresh (`< 12h`), else null. */
    fun visibleWaitingCount(nowMillis: Long): Int? {
        if (cleared) return null
        val readAt = cardsReadAtMillis ?: return null
        return if (nowMillis - readAt >= DROPPED_AFTER_MILLIS) null else waitingCount
    }

    fun isCardsStale(nowMillis: Long): Boolean {
        val readAt = cardsReadAtMillis ?: return false
        return nowMillis - readAt in STALE_AFTER_MILLIS until DROPPED_AFTER_MILLIS
    }

    /** Upcoming event still in the future and fresh (`< 12h` old). */
    fun visibleEvent(nowMillis: Long): WatchEvent? {
        if (cleared) return null
        val readAt = nextEventReadAtMillis ?: return null
        if (nowMillis - readAt >= DROPPED_AFTER_MILLIS) return null
        return nextEvent?.takeIf { it.startsAtMillis > nowMillis }
    }

    /** Active agent work lines (shown only while `< 1h` fresh). */
    fun visibleWork(nowMillis: Long): List<String> {
        if (cleared) return emptyList()
        val readAt = workReadAtMillis ?: return emptyList()
        return if (nowMillis - readAt >= STALE_AFTER_MILLIS) emptyList() else working
    }

    /** The pendant's status, none when the phone has no pendant. */
    val pendant: WatchRecordingGlance? get() = recording?.takeUnless { it.statusHeadline == "No pendant" }

    /** Nothing here is recent enough to show. An empty list the phone just read is news, not this. */
    fun hasNoNews(nowMillis: Long): Boolean =
        cleared || (pendant == null && visibleWaitingCount(nowMillis) == null &&
            visibleEvent(nowMillis) == null && visibleWork(nowMillis).isEmpty())

    /** Whether content or freshness timestamps differ meaningfully from `previous`. */
    fun hasContentChangeFrom(previous: WatchSnapshot?): Boolean {
        if (previous == null) return true
        if (cleared != previous.cleared) return true
        if (cleared) return false
        if (waitingCount != previous.waitingCount || cards != previous.cards ||
            nextEvent != previous.nextEvent || working != previous.working
        ) return true
        if ((cardsReadAtMillis == null) != (previous.cardsReadAtMillis == null) ||
            (nextEventReadAtMillis == null) != (previous.nextEventReadAtMillis == null) ||
            (workReadAtMillis == null) != (previous.workReadAtMillis == null)
        ) return true
        fun isRefreshed(nowAt: Long?, prevAt: Long?) =
            nowAt != null && prevAt != null && nowAt - prevAt >= FRESHNESS_REFRESH_MILLIS
        if (isRefreshed(cardsReadAtMillis, previous.cardsReadAtMillis) ||
            isRefreshed(nextEventReadAtMillis, previous.nextEventReadAtMillis) ||
            isRefreshed(workReadAtMillis, previous.workReadAtMillis)
        ) return true
        val prevRec = previous.recording
        val curRec = recording
        if ((prevRec == null) != (curRec == null)) return true
        if (curRec != null && prevRec != null) {
            return curRec.changeFrom(prevRec) != WatchRecordingGlance.Change.None
        }
        return false
    }

    fun encode(): String = json.encodeToString(this)

    companion object {
        const val STALE_AFTER_MILLIS = 60 * 60_000L
        const val FRESHNESS_REFRESH_MILLIS = STALE_AFTER_MILLIS / 2
        const val DROPPED_AFTER_MILLIS = 12 * 60 * 60_000L
        const val MAX_CARDS = 4
        const val MAX_TITLE_CHARS = 96
        const val MAX_DRAFT_CHARS = 120
        const val MAX_WORK_LINES = 3

        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }
        private val CONTROL_CHARS = Regex("[\\p{Cntrl}&&[^\n\t]]")

        fun decode(raw: String): WatchSnapshot? = runCatching { json.decodeFromString<WatchSnapshot>(raw) }.getOrNull()

        /** Explicit wipe snapshot pushed on unpair or pairing change. */
        fun cleared(sequence: Long, sentAtMillis: Long): WatchSnapshot =
            WatchSnapshot(sequence = sequence, sentAtMillis = sentAtMillis, cleared = true)

        /** Monotonic ordering gate (`RecordingGlance.shouldAccept`): never lets a delayed delivery overwrite newer state. */
        fun shouldAccept(incoming: WatchSnapshot, current: WatchSnapshot?): Boolean {
            if (current == null) return true
            if (incoming == current) return false
            if (incoming.sequence != current.sequence) return incoming.sequence > current.sequence
            return incoming.sentAtMillis > current.sentAtMillis
        }

        /** Sanitizes and clips one card for the watch; sensitive cards ALWAYS have draftPreview and watch actions stripped. */
        fun card(
            ref: String,
            title: String,
            cardVersion: String = "",
            hasDraft: Boolean,
            recipient: String? = null,
            draft: String?,
            deadlineMillis: Long?,
            isSensitive: Boolean,
            canSend: Boolean = false,
            canReply: Boolean = false,
            canLater: Boolean = false,
        ): WatchCard = WatchCard(
            ref = ref,
            title = clean(title, MAX_TITLE_CHARS),
            cardVersion = cardVersion,
            hasDraft = hasDraft && !isSensitive,
            recipient = if (isSensitive || recipient.isNullOrBlank()) null else clean(recipient, MAX_TITLE_CHARS),
            draftPreview = if (isSensitive || draft.isNullOrBlank()) null else clean(draft, MAX_DRAFT_CHARS),
            deadlineMillis = deadlineMillis,
            isSensitive = isSensitive,
            canSend = canSend && !isSensitive,
            canReply = canReply && !isSensitive,
            canLater = canLater && !isSensitive,
        )

        fun clean(text: String, maxChars: Int): String {
            val cleaned = CONTROL_CHARS.replace(text, "").trim().replace(Regex("\\s+"), " ")
            if (cleaned.length <= maxChars) return cleaned
            return cleaned.take((maxChars - 1).coerceAtLeast(1)).trimEnd() + "…"
        }
    }
}
