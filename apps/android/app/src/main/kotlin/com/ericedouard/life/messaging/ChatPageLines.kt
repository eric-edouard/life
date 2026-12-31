package com.ericedouard.life.messaging

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.ui.newMessagesWords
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

/** Single-line header subtitle: typing wins, else group roster when present, else `subline` (#5409). */
fun PageChat.headerSubtitle(typingNames: List<String>): String {
    typingLine(typingNames, isGroup)?.let { return it }
    if (isGroup) {
        val roster = memberNames.orEmpty().map { it.trim() }.filter { it.isNotEmpty() }.joinToString(", ")
        if (roster.isNotEmpty()) return roster
    }
    return subline
}

/** Rich call card display data matching `ChatCall.Presentation` (#5410). */
data class CallPresentation(
    val title: String,
    val detail: String,
    val isMissedIncoming: Boolean,
    val accessibilityLabel: String,
)

/** Known call duration formatted for display; distinguishes explicit `0 s` from unknown/negative (`null`). */
val ChatMessage.Call.formattedDuration: String?
    get() {
        val secs = seconds ?: return null
        if (secs < 0) return null
        if (secs < 60) return "$secs s"
        val minutes = (secs / 60.0).roundToInt()
        if (minutes < 60) return "$minutes min"
        val hours = minutes / 60
        val remainder = minutes % 60
        return if (remainder == 0) "$hours h" else "$hours h $remainder min"
    }

/** Direction, outcome, known duration and clock time for a `CallCard` (#5410). */
fun ChatMessage.Call.presentation(fromMe: Boolean, time: String): CallPresentation {
    val kind = if (video) "video call" else "call"
    val isMissedIncoming = missed && !fromMe
    val title: String
    val detail: String
    when {
        isMissedIncoming -> {
            title = "Missed $kind"
            detail = time
        }
        missed -> {
            title = "Outgoing $kind"
            detail = "No answer · $time"
        }
        else -> {
            title = "${if (fromMe) "Outgoing" else "Incoming"} $kind"
            detail = formattedDuration?.let { "$it · $time" } ?: time
        }
    }
    val spokenDetail = detail.replace(" · ", ", ")
    return CallPresentation(
        title = title,
        detail = detail,
        isMissedIncoming = isMissedIncoming,
        accessibilityLabel = "$title, $spokenDetail",
    )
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

/** Where a day begins or messages pick up after an hour of quiet: "Today 19:46" (`DateSeparator.swift`). */
fun pauseLine(day: LocalDate, today: LocalDate, time: String): String = "${dayLine(day, today)} $time"

/** The line over `row`; null when it needs none. */
fun lineOver(row: MessageRow, today: LocalDate, clock: HisClock): String? =
    if (row.newDay == null && !row.isPause) null else pauseLine(row.message.at.atZone(clock.zone).toLocalDate(), today, clock.time(row.message.at))

/** Delivery caption words under the owner's newest message (`MessageCaption.swift`). */
fun deliveryCaption(delivery: String?): String? = when (delivery) {
    "sent" -> "Sent"
    "delivered" -> "Delivered"
    "read" -> "Read"
    else -> null
}

/** The message that says how far it went (`ChatSends.captioned`): his newest, unless what he types still stands under it.
 * While a draft goes, the one before it keeps its own: gone, it would move the chat. */
internal fun captionedMessageId(messages: List<ChatMessage>, sends: ChatSends): String? {
    if (sends.standing.isNotEmpty()) return null
    val last = messages.lastOrNull { it.fromMe && !it.isLine && !sends.holdsLine(it) } ?: return null
    val isStopped = last.sentByCard != null && sends.activeDrafts.values.any { it.draft.remainderOf == last.sentByCard }
    return last.id.takeUnless { isStopped }
}

/** Others' messages newer than the one he scrolled up from, newest first: his own, sent from another device, are not new
 * to him. None once that one is no longer drawn. */
internal fun newCount(messages: List<ChatMessage>, leftAt: String?): Int =
    messages.take(messages.indexOfFirst { it.id == leftAt }.coerceAtLeast(0)).count { !it.fromMe }

/** What waits out of sight at a chat's foot (`NewMessagesPill.swift` / `ChatDraftReveal.waitingPill`). */
sealed interface WaitingPill {
    data class Messages(val count: Int) : WaitingPill
    data class Reaction(val key: String) : WaitingPill
    data object Draft : WaitingPill
    data object Nothing : WaitingPill

    val label: String?
        get() = when (this) {
            is Messages -> newMessagesWords(count)
            is Reaction -> "$key to your message"
            Draft -> "Draft ready"
            Nothing -> null
        }

    val hint: String
        get() = when (this) {
            is Reaction -> "Goes to the message"
            Draft -> "Goes to the draft"
            is Messages, Nothing -> "Goes to the newest"
        }
}

fun waitingPill(
    newMessagesCount: Int,
    reactionKey: String?,
    hasDraft: Boolean,
    showsSends: Boolean,
    isAtFoot: Boolean,
    isAtNewest: Boolean,
    isHeadedToFoot: Boolean,
    isFarUp: Boolean,
): WaitingPill? {
    if (newMessagesCount > 0) return WaitingPill.Messages(newMessagesCount)
    if (reactionKey != null) return WaitingPill.Reaction(reactionKey)
    if (hasDraft && !showsSends && !isHeadedToFoot && (!isAtNewest || !isAtFoot)) return WaitingPill.Draft
    if (isAtNewest) return null
    return if (isFarUp) WaitingPill.Nothing else null
}

/** Detects a new reaction from someone else (ignoring the owner's own `mine` count). */
fun newReactionKey(before: ChatMessage, after: ChatMessage): String? {
    val prev = before.reactions.associate { it.key to (it.count - if (it.mine) 1 else 0).coerceAtLeast(0) }
    for (r in after.reactions) {
        val others = (r.count - if (r.mine) 1 else 0).coerceAtLeast(0)
        if (others > (prev[r.key] ?: 0)) return r.key
    }
    return null
}

/** One run of message text, marking resolved `@mentions` (`ChatStrip.swift` `TextRun`). */
data class TextRun(val text: String, val isMention: Boolean)

/** Cuts `text` at each `@mention` in order without matching prefixes of longer word tokens. */
fun mentionRuns(text: String, mentions: List<ChatMessage.Mention>): List<TextRun> {
    if (mentions.isEmpty()) return if (text.isEmpty()) emptyList() else listOf(TextRun(text, isMention = false))
    val runs = mutableListOf<TextRun>()
    var from = 0
    for (mention in mentions) {
        val needle = "@${mention.name}"
        var at = text.indexOf(needle, startIndex = from)
        while (at >= 0) {
            val end = at + needle.length
            val followedByWord = end < text.length && (text[end].isLetterOrDigit() || text[end] == '_')
            if (!followedByWord) break
            at = text.indexOf(needle, startIndex = at + 1)
        }
        if (at < 0) break
        if (from < at) runs += TextRun(text.substring(from, at), isMention = false)
        runs += TextRun(text.substring(at, at + needle.length), isMention = true)
        from = at + needle.length
    }
    if (from < text.length) runs += TextRun(text.substring(from), isMention = false)
    return runs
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
