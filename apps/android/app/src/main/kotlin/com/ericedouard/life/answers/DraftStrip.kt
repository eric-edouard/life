package com.ericedouard.life.answers

import java.time.Instant
import java.time.LocalDate

// What a draft's drawing says, decided here (the iPhone's `ChatStrip.swift`).

/** One of the chat's last messages over the draft. */
data class ChatLine(
    val text: String?,
    val file: Draft.Recent.File?,
    val isMine: Boolean,
    /** Who wrote it, for TalkBack: on screen its side tells, and `sender` in a group. */
    val by: String,
    /** A group's sender over the first bubble of their run: their first name. */
    val sender: String?,
    val at: Instant,
    val timeZone: String?,
    /** Its day, only when it is not the day of the line before. */
    val newDay: LocalDate?,
)

/** The last messages, oldest first. Two neighbours' days are each their own zone's; sender names show when two or more others wrote. */
fun Draft.chatLines(clock: HisClock): List<ChatLine> {
    val messages = recent.orEmpty()
    val isGroup = messages.map { it.sender }.filterNot { it.isOwner }.distinctBy { it.ref }.size > 1
    fun dayOf(message: Draft.Recent) = message.at.atZone(clock.at(message.timeZone).zone).toLocalDate()
    return messages.mapIndexed { i, message ->
        val before = messages.getOrNull(i - 1)
        val newDay = dayOf(message).takeIf { before != null && dayOf(before) != it }
        val opensRun = before?.sender?.ref != message.sender.ref || newDay != null
        ChatLine(
            message.text, message.file, message.sender.isOwner, message.sender.name,
            message.sender.name.substringBefore(' ').takeIf { isGroup && !message.sender.isOwner && opensRun },
            message.at, message.timeZone, newDay,
        )
    }
}

/** A stretch of the draft's words: a mention it names (`@Name`) is never drawn as plain text. */
data class TextRun(val text: String, val isMention: Boolean)

/** The first bubble's words, cut at each mention as the send finds them (`mentionsAt`, `sources/shared/chat-takes.ts`): in
 * order, and a name only whole. One the send would not find ends the search. */
val Draft.textRuns: List<TextRun> get() {
    val text = bubbleWords.firstOrNull() ?: return emptyList()
    val runs = mutableListOf<TextRun>()
    var from = 0
    for (mention in mentions) {
        val tag = "@${mention.name}"
        var at = text.indexOf(tag, from)
        while (at >= 0 && text.getOrNull(at + tag.length)?.isWordUnit == true) at = text.indexOf(tag, at + 1)
        if (at < 0) break
        if (from < at) runs += TextRun(text.substring(from, at), false)
        from = at + tag.length
        runs += TextRun(tag, true)
    }
    if (from < text.length) runs += TextRun(text.substring(from), false)
    return runs
}

/** A letter, a number or `_`, tested as the send does on one UTF-16 unit: half of a pair is none. */
private val Char.isWordUnit: Boolean get() = this == '_' || category.code[0] in "LN"

/** The chat its draft goes into, as its head names it; one Life only guesses, as its network does. */
val RequestForOwner.recipientName: String
    get() = (if (isRecipientGuessed) networkIdentity?.shownName else head?.name) ?: draft?.to.orEmpty()

/** The line over what goes: his own words, or the older draft it replaces. */
val RequestForOwner.draftNote: String?
    get() = DraftProvenance.of(isHandEdited, isRedrafting = false).note ?: "Replaces an older draft".takeIf { replaces != null }
