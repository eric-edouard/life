package com.ericedouard.life.watch

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Live watch -> phone command sent over `MessageClient` (`WatchWire.COMMAND_PATH`, C145 & C148).
 * Invariant: commands are NEVER queued on the watch. Either the phone executes now and replies, or the tap fails.
 */
@Serializable
sealed interface WatchCommand {
    val id: String

    /** Pause (`toRecord = false`) or resume (`toRecord = true`) Limitless recording (C145). */
    @Serializable
    @SerialName("set_recording")
    data class SetRecording(
        override val id: String,
        val toRecord: Boolean,
    ) : WatchCommand

    /** Answer a non-sensitive card from the watch (C148). Phone re-verifies non-sensitive & cardVersion before acting. */
    @Serializable
    @SerialName("answer_card")
    data class AnswerCard(
        override val id: String,
        val ref: String,
        val cardVersion: String,
        val action: CardAction,
        val replyText: String? = null,
    ) : WatchCommand

    @Serializable
    enum class CardAction {
        @SerialName("send") Send,
        @SerialName("reply") Reply,
        @SerialName("later") Later,
    }

    fun encode(): ByteArray = json.encodeToString(serializer(), this).toByteArray(Charsets.UTF_8)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }

        fun decode(bytes: ByteArray): WatchCommand? =
            runCatching { json.decodeFromString(serializer(), bytes.decodeToString()) }.getOrNull()
    }
}

/** Phone -> watch reply for a live [WatchCommand] (`WatchWire.REPLY_PATH`). */
@Serializable
data class WatchCommandReply(
    val id: String,
    val ok: Boolean,
    /** Short watch-face ready outcome (e.g. `"Paused"`, `"Sent"`, `"Not sent"`). */
    val outcome: String,
    /** Longer human explanation shown inside the watch app or TalkBack. */
    val detail: String? = null,
) {
    fun encode(): ByteArray = json.encodeToString(serializer(), this).toByteArray(Charsets.UTF_8)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }

        fun decode(bytes: ByteArray): WatchCommandReply? =
            runCatching { json.decodeFromString(serializer(), bytes.decodeToString()) }.getOrNull()
    }
}

/**
 * Temporary 1-minute face action outcome note shown on the watch face complication in place of status
 * (`FaceNote` in `FaceIntents.swift`, C147). Expires automatically back to normal glance after [untilMillis].
 */
@Serializable
data class FaceNote(
    val text: String,
    val detail: String? = null,
    val untilMillis: Long,
) {
    fun isActive(nowMillis: Long): Boolean = nowMillis < untilMillis

    fun encode(): String = json.encodeToString(serializer(), this)

    companion object {
        const val DEFAULT_DURATION_MILLIS = 60_000L
        const val SENDING_DURATION_MILLIS = 30_000L
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }

        fun decode(raw: String): FaceNote? = runCatching { json.decodeFromString(serializer(), raw) }.getOrNull()
    }
}

/** Pure complication rendering state shared by `LifeComplicationService` and JVM tests (C146 & C147). */
data class ComplicationReading(
    val shortText: String,
    val shortTitle: String?,
    val longText: String,
    val contentDescription: String,
    val batteryPercent: Int?,
    /** Non-null when a complication tap should request an explicit pause/resume rather than only opening the app. */
    val toggleRequest: WatchRecordingGlance.Request? = null,
) {
    companion object {
        fun of(snapshot: WatchSnapshot?, note: FaceNote?, nowMillis: Long): ComplicationReading {
            val activeNote = note?.takeIf { it.isActive(nowMillis) }
            if (activeNote != null) {
                return ComplicationReading(
                    shortText = WatchSnapshot.clean(activeNote.text, 14),
                    shortTitle = "Life",
                    longText = activeNote.detail ?: activeNote.text,
                    contentDescription = activeNote.detail ?: activeNote.text,
                    batteryPercent = snapshot?.recording?.battery,
                    toggleRequest = null,
                )
            }
            if (snapshot == null || snapshot.cleared) {
                return ComplicationReading(
                    shortText = "Life",
                    shortTitle = null,
                    longText = "Open Life on your phone",
                    contentDescription = "No status yet. Open Life on your phone.",
                    batteryPercent = null,
                )
            }
            val rec = snapshot.recording?.takeUnless { it.statusHeadline == "No pendant" }
            val waiting = snapshot.visibleWaitingCount(nowMillis)
            if (rec == null) {
                val waitText = waiting?.takeIf { it > 0 }?.let { "$it waiting" }
                return ComplicationReading(
                    shortText = "Life",
                    shortTitle = waiting?.takeIf { it > 0 }?.let { "$it wait" },
                    longText = if (waitText != null) "Life · $waitText" else "Life",
                    contentDescription = if (waitText != null) "Life. $waitText" else "Life",
                    batteryPercent = null,
                    toggleRequest = null,
                )
            }
            val headline = rec.headline(nowMillis)
            val shortWord = when (val r = rec.reading(nowMillis)) {
                is WatchRecordingGlance.Reading.Confirmed -> when (r.microphone) {
                    WatchRecordingGlance.Microphone.Recording -> "Rec"
                    WatchRecordingGlance.Microphone.Paused -> "Paused"
                    WatchRecordingGlance.Microphone.Unrecognized -> shortFallback(waiting)
                }
                is WatchRecordingGlance.Reading.LastKnown -> when (r.microphone) {
                    WatchRecordingGlance.Microphone.Recording -> "Rec?"
                    WatchRecordingGlance.Microphone.Paused -> "Paused?"
                    WatchRecordingGlance.Microphone.Unrecognized -> shortFallback(waiting)
                }
                WatchRecordingGlance.Reading.Unknown -> shortFallback(waiting)
            }
            val battery = rec.batteryLine(nowMillis)
            val title = battery ?: waiting?.takeIf { it > 0 }?.let { "$it wait" }
            val longParts = listOfNotNull(
                headline,
                battery,
                waiting?.takeIf { it > 0 }?.let { "$it waiting" },
            )
            val longLine = longParts.joinToString(" · ").ifEmpty { "Life" }
            return ComplicationReading(
                shortText = shortWord,
                shortTitle = title,
                longText = longLine,
                contentDescription = listOfNotNull("Life", headline, battery?.let { "Battery $it" }, waiting?.takeIf { it > 0 }?.let { "$it waiting" }).joinToString(". "),
                batteryPercent = rec.battery?.coerceIn(0, 100),
                toggleRequest = rec.toggle(nowMillis),
            )
        }

        private fun shortFallback(waiting: Int?): String = when {
            waiting == null -> "Life"
            waiting > 0 -> "$waiting"
            else -> "Clear"
        }
    }
}
