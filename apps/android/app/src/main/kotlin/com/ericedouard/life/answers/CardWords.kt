package com.ericedouard.life.answers

import java.time.DateTimeException
import java.time.ZoneId

/** What a card's body reads by its group, one rule for the app and the notification. */
sealed interface CardWord {
    /** A new matter's goal, Markdown. */
    data class Goal(val words: String) : CardWord
    /** One sentence of Life's, `**bold**` honoured. */
    data class Sentence(val words: String) : CardWord
    /** The message a guess rests on. */
    data class Said(val said: RequestForOwner.Said) : CardWord
}

/** A card's needs as the body draws them, in order. */
sealed interface NeedPart {
    data class Pay(val code: PayCode, val rows: List<NeedRow>) : NeedPart
    data class Code(val text: String, val label: String?, val canCopy: Boolean) : NeedPart
    data class Link(val need: Need) : NeedPart
    data class Event(val rows: List<NeedRow>) : NeedPart
    data class Dial(val call: Call) : NeedPart
    data class Amount(val row: NeedRow) : NeedPart
    data class Rows(val rows: List<NeedRow>) : NeedPart
}

val RequestForOwner.cardWords: List<CardWord>
    get() = when (group) {
        RequestForOwnerGroup.NEW_MATTER -> listOfNotNull(goal?.wordsOrNull()?.let(CardWord::Goal))
        RequestForOwnerGroup.ENDING -> listOfNotNull(since?.let {
            val who = it.by?.let { by -> "$by wrote " }.orEmpty()
            CardWord.Sentence("$who“${it.text}”" + said?.let { step -> ". Is **${step.text}** done?" }.orEmpty())
        })
        RequestForOwnerGroup.GUESSED_PERSON -> listOfNotNull(said?.let(CardWord::Said))
        else -> emptyList()
    }

/** The question under the title: never its repeat, never on a draft or an ending, and never where the screen draws the
 * people the card picks from, whose prompt it is. */
fun RequestForOwner.leadQuestion(title: String, drawsPeople: Boolean): String? = question.wordsOrNull()?.takeIf {
    it != title.trim() && group != RequestForOwnerGroup.ENDING && draft == null &&
        !(drawsPeople && options.any { option -> option.takes == RequestForOwner.Option.Takes.PERSON })
}

/** The context under it: a draft's whole reason, else what the title and question do not already say. */
fun RequestForOwner.leadContext(title: String): String? =
    if (draft == null) contextBeyond(context, listOf(title, question)) else context?.wordsOrNull()

/** `context`'s paragraphs, less any that only repeats a line already on screen. */
fun contextBeyond(context: String?, shown: List<String>): String? {
    fun plain(text: String) = text.trim().lowercase()
    val said = shown.map(::plain)
    return context.orEmpty().trim().split("\n\n").filter { plain(it).isNotEmpty() && plain(it) !in said }
        .joinToString("\n\n").ifEmpty { null }
}

/** The words of the link that opens its context, by what it asks; null with no context. */
val RequestForOwner.contextLinkTitle: String?
    get() = when {
        context?.wordsOrNull() == null -> null
        draft != null -> "Why this reply?"
        group == RequestForOwnerGroup.ENDING -> "Why done?"
        group == RequestForOwnerGroup.NEW_MATTER || group == RequestForOwnerGroup.YOUR_MOVE -> "What Life saw"
        isAboutWho -> "Why ${networkIdentity?.shownName ?: askedName ?: contactsCard?.name ?: suggestedParty?.name ?: "this person"}?"
        else -> "Why it asks"
    }

/** The option filled as the card's one pick: Life's, but none beside a call's button, which comes first. */
val RequestForOwner.filledPick: String? get() = recommended.takeIf { needParts.none { it is NeedPart.Dial } }

val RequestForOwner.needParts: List<NeedPart> get() {
    payCode?.let { return listOf(NeedPart.Pay(it, shownNeedRows)) }
    fun special(need: Need): NeedPart? = when (need.kind) {
        Need.Kind.LINK -> NeedPart.Link(need)
        Need.Kind.EVENT -> NeedPart.Event(need.rows)
        Need.Kind.CALL -> need.call?.let(NeedPart::Dial)
        Need.Kind.TEXT -> need.code.takeIf { group == RequestForOwnerGroup.FIX }
        else -> null
    }
    val (amounts, others) = needs.filter { special(it) == null }.flatMap(Need::rows).partition { it.glyph == NeedRow.Glyph.AMOUNT }
    return needs.mapNotNull(::special) + amounts.map(NeedPart::Amount) + listOfNotNull(others.ifEmpty { null }?.let(NeedPart::Rows))
}

/** Who to whom, where and when, over the words said: "Camille, WhatsApp, Sat 14 Nov". What Life does not know is left out. */
fun RequestForOwner.Said.line(clock: HisClock): String {
    val there = timeZone?.let { try { clock.copy(zone = ZoneId.of(it)) } catch (_: DateTimeException) { null } } ?: clock
    return listOfNotNull(
        by, to?.takeIf { it != by }?.let { "to $it" }, channel?.let(NetworkName::of),
        at?.let(there::parse)?.let { (said, _) -> there.day(said) },
    ).joinToString(", ")
}
