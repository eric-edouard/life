package com.ericedouard.life.messaging

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.ui.withoutTail
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

// What a chat's page says in words (the iPhone's `ChatPageLines`).

/** "Ana", "Ana and Ben", "Ana, Ben and Cleo". */
fun listed(names: List<String>): String =
    if (names.size < 2) names.joinToString() else "${names.dropLast(1).joinToString(", ")} and ${names.last()}"

private val PageChat.networkNames get() = listed(networks.map(::networkName))

/** Under its name: "WhatsApp", "Telegram · 7 people", "WhatsApp and iMessage". */
val PageChat.subline: String get() = if (isGroup) "$networkNames · $members people" else networkNames

/** Over the first message Life has. */
fun PageChat.startLine(first: Instant, clock: HisClock): String {
    val since = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH).withZone(clock.zone).format(first)
    return "Start of your $networkNames history ${if (isGroup) "in" else "with"} $name · since $since"
}

/** "Missed video call · 21:04", "Call · 12 min", "Video call · 1 h 5 min", "Call · 21:04" while its length is not known. */
fun ChatMessage.Call.line(time: String): String {
    val kind = if (video) "video call" else "call"
    if (missed) return "Missed $kind · $time"
    val seconds = seconds?.takeIf { it > 0 }
    val minutes = ((seconds ?: 0) / 60.0).roundToInt()
    val length = when {
        seconds == null -> time
        seconds < 60 -> "$seconds s"
        minutes < 60 -> "$minutes min"
        else -> "${minutes / 60} h ${minutes % 60} min"
    }
    return "${kind.replaceFirstChar(Char::uppercase)} · $length"
}

/** A day between messages: "Today", "Yesterday", "Thu 3 Dec", with its year before this one. */
fun dayLine(day: LocalDate, today: LocalDate): String = when (day) {
    today -> "Today"
    today.minusDays(1) -> "Yesterday"
    else -> DateTimeFormatter.ofPattern(if (day.year == today.year) "EEE d MMM" else "EEE d MMM yyyy", Locale.ENGLISH).format(day)
}

/** What a kind of message is called where it is not drawn. */
fun wordOf(kind: String?): String = when (kind) {
    "photo" -> "Photo"
    "video" -> "Video"
    "gif" -> "GIF"
    "voice" -> "Voice message"
    "sticker" -> "Sticker"
    "file" -> "File"
    "call" -> "Call"
    else -> "Message"
}

/** A quoted message's words, or why there are none. */
val ChatMessage.ReplyTo.line: String get() = if (gone) "Deleted" else preview ?: wordOf(kind)

val ChatMessage.isLine: Boolean get() = call != null || kind == "call" || kind == "system"

/** Where `text` holds web addresses, and what each opens. Only a web page: a stranger's words open nothing else. */
fun webLinks(text: String): List<Pair<IntRange, String>> = webAddress.findAll(text).map { match ->
    val address = withoutTail(match.value)
    match.range.first until match.range.first + address.length to if (address.startsWith("www.", ignoreCase = true)) "https://$address" else address
}.toList()

private val webAddress = Regex("""(?<![\w@./])(https?://|www\.)[^\s<>]*[\w/]\S*""", RegexOption.IGNORE_CASE)
