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

/** Whether what he sends at `at`, after `last`, comes under a date line of its own: his bubble has it from his tap (the iPhone's `opensLine`). */
fun opensLine(last: ChatMessage?, at: Instant, zone: ZoneId): Boolean =
    last == null || last.at.atZone(zone).toLocalDate() != at.atZone(zone).toLocalDate() || Duration.between(last.at, at) >= PAUSE_GAP

private val RUN_ENDS_AFTER = Duration.ofMinutes(2)
private val PAUSE_GAP = Duration.ofHours(1)
