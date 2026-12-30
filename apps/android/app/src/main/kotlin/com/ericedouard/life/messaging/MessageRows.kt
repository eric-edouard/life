package com.ericedouard.life.messaging

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Where a message sits among its neighbours, as bubbles show them (the iPhone's `ChatRuns`). */
data class MessageRow(
    val message: ChatMessage,
    /** The day it opens; null when the message before is of the same one. */
    val newDay: LocalDate?,
    /** The first and the last of what one person wrote in a row. */
    val opensRun: Boolean, val closesRun: Boolean,
    /** The network a person's merged chats went on through from here. */
    val newNetwork: String?,
    val isFirstUnread: Boolean,
    /** Follows an hour or more of quiet on the same day (`ChatPageStore.pauses`). */
    val isPause: Boolean = false,
)

/** `messages` oldest first. */
fun messageRows(messages: List<ChatMessage>, firstUnread: Set<String>, zone: ZoneId): List<MessageRow> {
    val rows = messages.mapIndexed { index, message ->
        val before = messages.getOrNull(index - 1)
        val day = message.at.atZone(zone).toLocalDate()
        val newDay = day.takeIf { before == null || before.at.atZone(zone).toLocalDate() != it }
        val network = sourceOf(message.chat).takeIf { before != null && sourceOf(before.chat) != it }
        val isFirstUnread = message.id in firstUnread
        val isPause = before != null && newDay == null && Duration.between(before.at, message.at) >= PAUSE_GAP
        val opens = before == null || before.writer != message.writer || newDay != null || network != null || isFirstUnread || isPause ||
            Duration.between(before.at, message.at) > RUN_ENDS_AFTER
        MessageRow(message, newDay, opens, closesRun = true, network, isFirstUnread, isPause)
    }
    return rows.mapIndexed { index, row -> row.copy(closesRun = rows.getOrNull(index + 1)?.opensRun != false) }
}

/** What he sends, as the message it will be. */
fun pendingMessage(
    chat: String, sentAtMs: Long, text: String = "", id: Int = 0, files: List<ChatMessage.File> = emptyList(),
    replyTo: ChatMessage.ReplyTo? = null, translation: ChatMessage.Translation? = null,
) = ChatMessage("pending-$id", chat, Instant.ofEpochMilli(sentAtMs), fromMe = true, text = text, files = files, replyTo = replyTo, translation = translation)

/** What he sends, placed after `before` as its messages will be, so nothing moves as they take its place. */
fun pendingRows(sent: List<ChatMessage>, before: ChatMessage?, zone: ZoneId): List<MessageRow> =
    messageRows(listOfNotNull(before) + sent, emptySet(), zone).takeLast(sent.size)

/** `message` as the one that answers it will quote it. */
fun quoteOf(message: ChatMessage) = ChatMessage.ReplyTo(
    id = message.id, senderName = if (message.fromMe) "You" else message.sender?.name, kind = message.kind, preview = message.text.ifBlank { null },
)

/** The file of a message he is sending; `picture`: its size, when this phone has its picture. */
fun OwnerComposedMessage.File.asPending(picture: Pair<Int, Int>?) = ChatMessage.File(
    kind = when (type.substringBefore('/')) {
        "image" -> "photo"
        "video" -> "video"
        else -> "file"
    },
    name = name, token = upload, mime = type, size = size,
    // Life tells no size for a HEIC: its message is a square.
    width = picture?.first?.takeUnless { type.startsWith("image/hei") }, height = picture?.second?.takeUnless { type.startsWith("image/hei") },
)

private val RUN_ENDS_AFTER = Duration.ofMinutes(2)
private val PAUSE_GAP = Duration.ofHours(1)
