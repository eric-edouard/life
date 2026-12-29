package com.ericedouard.life.messaging

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Reads the compact rich notification payload for one chat (`read_chat_notification`, zero AI calls). */
suspend fun LifeAPI.readChatNotification(pushId: String? = null, chat: String? = null): ChatNotificationPayload {
    val text = call("read_chat_notification", buildJsonObject {
        pushId?.let { put("pushId", it) }
        chat?.let { put("chat", it) }
    })
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}

@Serializable
data class ChatNotificationCall(val missed: Boolean = false, val video: Boolean = false)

@Serializable
data class ChatNotificationMessage(
    val at: String,
    val call: ChatNotificationCall? = null,
    val fromMe: Boolean = false,
    val id: String,
    val kind: String = "text",
    val mediaLabel: String? = null,
    val replyToSnippet: String? = null,
    val senderName: String = "",
    val senderPicture: String? = null,
    val text: String = "",
    val translatedText: String? = null,
    val unavailable: ChatMessage.Unavailable? = null,
    val voiceDurationMs: Long? = null,
)

@Serializable
data class ChatNotificationReaction(
    val at: String,
    val emoji: String,
    val onText: String? = null,
    val senderName: String = "",
)

@Serializable
data class ChatNotificationPayload(
    val canSend: Boolean = false,
    val cantSendReason: String? = null,
    val chatPicture: ChatPicture? = null,
    val chatRef: String,
    val isAlreadyRead: Boolean = false,
    val isGroup: Boolean = false,
    val messages: List<ChatNotificationMessage> = emptyList(),
    val name: String = "",
    val networkLabel: String = "",
    val partyKind: String? = null,
    val person: String? = null,
    val pushId: String,
    val reaction: ChatNotificationReaction? = null,
    val source: String = "",
    val unreadNewCount: Int = 0,
) {
    /** Newest visible message id, or reaction timestamp key, for foreground toast deduplication. */
    val newestKey: String?
        get() = reaction?.let { "reaction:${it.at}:${it.emoji}" } ?: messages.lastOrNull()?.id

    /** Newest incoming message ref for read receipts and `seenUpTo`. */
    val newestMessageRef: MessageRef?
        get() = messages.lastOrNull()?.id?.let(MessageRef::parse)
}

/** Shared section 2 notification copy formatter (text, media, voice, reaction, call, translation, multi-line summary). */
object ChatNotificationCopy {
    private const val REACTION_QUOTE_MAX = 60
    private const val SUMMARY_LINE_MAX = 40
    private const val SUMMARY_COUNT = 3

    fun title(payload: ChatNotificationPayload): String =
        payload.name.trim().ifEmpty { "New message" }

    fun subtitle(payload: ChatNotificationPayload): String {
        val label = payload.networkLabel.trim()
        return when {
            payload.unreadNewCount > 1 && label.isNotEmpty() -> "$label · ${payload.unreadNewCount} new messages"
            payload.unreadNewCount > 1 -> "${payload.unreadNewCount} new messages"
            else -> label
        }
    }

    /** Formats one message for Android `MessagingStyle` (sender name is shown separately by `Person`). */
    fun styleText(message: ChatNotificationMessage): String =
        formatMessage(message, includeSender = false, includeTranslation = true)

    /** Formats one message line for collapsed previews, toasts, and multi-message summaries. */
    fun formatMessage(
        message: ChatNotificationMessage,
        includeSender: Boolean,
        includeTranslation: Boolean = true,
    ): String {
        val base = baseText(message)
        val withTranslation = if (includeTranslation) {
            val translated = message.translatedText?.trim().orEmpty()
            if (translated.isNotEmpty() && translated != base) "$base\n$translated" else base
        } else {
            base
        }
        val sender = message.senderName.trim()
        return if (includeSender && !message.fromMe && sender.isNotEmpty()) "$sender: $withTranslation" else withTranslation
    }

    fun formatReaction(reaction: ChatNotificationReaction, isGroup: Boolean): String {
        val quote = reaction.onText?.trim()?.takeIf { it.isNotEmpty() }?.let { clip(it, REACTION_QUOTE_MAX) }
        val sender = reaction.senderName.trim()
        return if (isGroup && sender.isNotEmpty()) {
            if (quote != null) "$sender reacted ${reaction.emoji} to “$quote”" else "$sender reacted ${reaction.emoji}"
        } else {
            if (quote != null) "Reacted ${reaction.emoji} to “$quote”" else "Reacted ${reaction.emoji}"
        }
    }

    /** Collapsed notification / foreground toast body following UI Spec section 2. */
    fun summaryBody(payload: ChatNotificationPayload): String {
        payload.reaction?.let { return formatReaction(it, payload.isGroup) }
        val msgs = payload.messages
        if (msgs.isEmpty()) return "New message"
        if (msgs.size == 1) return formatMessage(msgs[0], includeSender = payload.isGroup, includeTranslation = true)
        val shown = msgs.takeLast(SUMMARY_COUNT)
        return shown.mapIndexed { index, msg ->
            val isLast = index == shown.lastIndex
            val line = formatMessage(msg, includeSender = payload.isGroup, includeTranslation = false)
            if (isLast) line else clip(line, SUMMARY_LINE_MAX)
        }.joinToString("\n")
    }

    internal fun formatDuration(durationMs: Long): String {
        val totalSeconds = (durationMs / 1_000L).coerceAtLeast(0L)
        val minutes = totalSeconds / 60L
        val seconds = totalSeconds % 60L
        return "%d:%02d".format(minutes, seconds)
    }

    private fun baseText(message: ChatNotificationMessage): String {
        message.unavailable?.let { return it.line }
        if (message.call?.missed == true) {
            return if (message.call.video) "Missed video call" else "Missed call"
        }
        val trimmed = message.text.trim()
        val label = message.mediaLabel?.trim().orEmpty()
        return when (message.kind) {
            "photo" -> if (trimmed.isNotEmpty()) "Photo: $trimmed" else "Photo"
            "video" -> if (trimmed.isNotEmpty()) "Video: $trimmed" else "Video"
            "gif" -> if (trimmed.isNotEmpty()) "GIF: $trimmed" else "GIF"
            "voice" -> when {
                trimmed.isNotEmpty() -> "Voice message: $trimmed"
                message.voiceDurationMs != null && message.voiceDurationMs > 0L ->
                    "Voice message, ${formatDuration(message.voiceDurationMs)}"
                else -> "Voice message"
            }
            "sticker" -> label.ifEmpty { "Sticker" }
            "file" -> label.ifEmpty { "File" }
            "link" -> label.ifEmpty { trimmed.ifEmpty { "Link" } }
            "location" -> "Location"
            "call" -> label.ifEmpty { "Call" }
            else -> trimmed.ifEmpty { label.ifEmpty { "New message" } }
        }
    }

    internal fun clip(text: String, max: Int): String =
        if (text.length <= max) text else text.take((max - 1).coerceAtLeast(1)).trimEnd() + "…"
}
