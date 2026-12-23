package com.ericedouard.life.messaging

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ListedNetwork
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/** The networks its marks show, newest first: a merged row's chats' (two at most), else its own. */
val ChatRow.networks: List<String>
    get() = merged?.sortedByDescending { it.last.at }?.map { it.source }?.distinct()?.take(2) ?: listOf(source)

/** Its newest message: "You: …" for his, "Ben: …" in a group, the words alone in a 1:1. */
val ChatRow.previewLine: String
    get() = (if (last.fromMe) "You" else last.senderName.takeIf { isGroup })?.let { "$it: ${last.preview}" } ?: last.preview

val ChatRow.isUnread: Boolean get() = unread > 0 || marks.markedUnread

/** "999+" past what the badge holds. */
val ChatRow.unreadCount: String get() = if (unread > 999) "999+" else "$unread"

fun ChatRow.isMuted(now: Instant): Boolean =
    marks.mutedUntil == "always" || marks.mutedUntil?.let(::wireInstant)?.let { it > now } == true

/** "08:12" today, "Tue" within the week, "3 Dec" this year, "3 Dec 2025" before. */
fun HisClock.rowTime(at: Instant, now: Instant): String {
    val (day, today) = at.atZone(zone).toLocalDate() to now.atZone(zone).toLocalDate()
    val pattern = when {
        day >= today -> return time(at)
        ChronoUnit.DAYS.between(day, today) <= 6 -> "EEE"
        day.year == today.year -> "d MMM"
        else -> "d MMM yyyy"
    }
    return DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(day)
}

/** Who is typing, in place of its second line; null: nobody. */
fun ChatRow.typingLine(names: List<String>): String? = typingLine(names, isGroup)

fun typingLine(names: List<String>, isGroup: Boolean): String? = when {
    names.isEmpty() -> null
    !isGroup -> "typing…"
    names.size == 1 -> "${names[0]} is typing"
    else -> "${listed(names)} are typing"
}

/** What TalkBack reads for a row, in one breath. */
fun ChatRow.spoken(time: String, isMuted: Boolean, typing: String? = null): String {
    val people = picture?.takeIf { it.stack.size > 1 }?.let { it.stack.size + it.more }
    return listOfNotNull(
        name, time, typing ?: draft?.let { "Draft: ${it.preview}" } ?: previewLine, people?.let { "$it people" },
        "Pinned".takeIf { marks.pinned != null }, "Muted".takeIf { isMuted },
        if (unread > 0) "$unread unread" else "Unread".takeIf { marks.markedUnread }, networks.joinToString(" and ", transform = ::networkName),
    ).joinToString(", ")
}

/** Why a network's chats may be incomplete, and what still works; null when nothing is wrong or known to be. */
val ListedNetwork.notice: Pair<String, String>?
    get() {
        val title = when (state) {
            "connecting" -> "$label is connecting"
            "signed_out" -> if (reads) "$label sending paused" else "$label is signed out"
            "down" -> if (reads) "$label is read only" else "$label isn’t connected"
            else -> return null
        }
        val said = why.takeIf { source == "whatsapp" && state == "down" }
        return title to (said ?: if (reads) "You can still read your chats" else "New messages may be missing here")
    }

fun networkName(source: String): String = NETWORK_NAMES[source] ?: source.replaceFirstChar(Char::uppercase)

private val NETWORK_NAMES = mapOf(
    "whatsapp" to "WhatsApp", "imessage" to "iMessage", "messenger" to "Messenger", "instagram" to "Instagram",
    "linkedin" to "LinkedIn", "telegram" to "Telegram", "line" to "LINE",
)
