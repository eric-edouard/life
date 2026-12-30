package com.ericedouard.life.answers

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonTransformingSerializer
import java.time.Instant

/** The exact message he approves (`memory/draft.ts`). */
@Serializable data class Draft(
    val to: String,
    val channel: String? = null,
    val text: String? = null,
    /** Beside the words, never sent. */
    val translation: String? = null,
    /** A chat draft's messages, sent in order in place of `text`. Read through `bubbleWords`. */
    val bubbles: List<String>? = null,
    val translations: List<String?>? = null,
    val reaction: String? = null,
    val files: List<File> = emptyList(),
    val quoted: Quoted? = null,
    /** The message it answers, drawn through its quote. */
    val onMessage: String? = null,
    val replacesMessage: String? = null,
    val mentions: List<Mention> = emptyList(),
    val from: String? = null,
    val cc: String? = null,
    val subject: String? = null,
    /** The chat's last messages when the card was asked, oldest first. */
    val recent: List<Recent>? = null,
    val people: Int? = null,
    /** Why Life cannot send it itself: his to copy and send. */
    val sendBlocked: String? = null,
    /** Approved formatting features stamped for the draft's target chat/mail; empty when plain or unknown. */
    val formatting: List<String> = emptyList(),
    /** Every field Life sent, a quote's as `quoted.<field>` and a mention's as `mentions.<field>`: what `isShownWhole` checks. */
    @SerialName(FIELDS) val fields: Set<String> = emptySet(),
) {
    @Serializable data class File(val name: String, val size: Long, val mime: String? = null) {
        val isPhoto: Boolean get() = mime?.startsWith("image/") == true
    }

    @Serializable data class Quoted(
        val sender: String, val subject: String? = null, val text: String, val file: Recent.File? = null,
    )

    @Serializable data class Mention(val name: String)

    @Serializable data class Recent(
        val id: String? = null,
        val at: WireInstant,
        val timeZone: String? = null,
        val sender: Party,
        val text: String? = null,
        val file: File? = null,
    ) {
        @Serializable data class File(val kind: FileKind, val name: String, val size: Long? = null, val token: String? = null)
    }

    /** What a message's file is (`fileKindOf`, `memory/message-files.ts`). */
    @Serializable(with = FileKind.Reader::class)
    enum class FileKind(override val wire: String) : WireWord {
        PHOTO("photo"), VIDEO("video"), AUDIO("audio"), PDF("pdf"), DOCUMENT("document"), UNKNOWN("unknown");

        object Reader : WireWordReader<FileKind>("FileKind", entries, UNKNOWN)
    }

    /** Its words, one per message it sends: the only reader of a draft's words. */
    val bubbleWords: List<String> get() = bubbles ?: listOfNotNull(text)

    /** A new message, not a reaction nor an edit of a sent one: a message of his own into the chat takes its place. */
    val isNewMessage: Boolean get() = reaction == null && replacesMessage == null

    /** Each bubble's translation, by `bubbleWords`' index. */
    val bubbleTranslations: List<String?>
        get() = bubbleWords.indices.map { if (bubbles == null) translation else translations?.getOrNull(it) }

    /** A mail names his address; a chat's draft never does. */
    val isMail: Boolean get() = from != null

    /** Words alone: every bubble is his sent bubble once it goes. */
    val isWordsOnly: Boolean get() = bubbleWords.isNotEmpty() && files.isEmpty() && reaction == null && replacesMessage == null

    /** Whether a screen that draws the fields `drawn` shows everything this draft sends: Life sends only a draft exactly
     * as he saw it, so a field the screen does not draw, or one Life adds later, keeps the send off. */
    fun isShownWhole(drawn: Set<String>): Boolean =
        sendBlocked == null && drawn.containsAll(fields - NEVER_SENT) && (onMessage == null || quoted != null) && (replacesMessage == null || quoted != null) &&
            // Drawn only where they are read: one kind of words, copies on a mail, each mention found in the words.
            (text == null || bubbles == null) && (cc == null || isMail) && textRuns.count { it.isMention } == mentions.size

    companion object {
        /** Only about the chat, or beside the words: nothing of these goes out. */
        private val NEVER_SENT = setOf("chat", "people", "recent", "translation", "translations", "sendBlocked", "onMessage", "formatting")
    }
}

private const val FIELDS = "\$fields"

/** Reads a draft with the names of every field Life sent, so one this app does not know is noticed (`isShownWhole`). */
object DraftReader : JsonTransformingSerializer<Draft>(Draft.serializer()) {
    override fun transformDeserialize(element: JsonElement): JsonElement {
        if (element !is JsonObject) return element
        fun JsonObject.sent() = filterValues { it !is JsonNull && it != JsonArray(emptyList()) }.keys
        val names = element.sent() + (element["quoted"] as? JsonObject)?.sent().orEmpty().map { "quoted.$it" } +
            (element["mentions"] as? JsonArray).orEmpty().flatMap { (it as? JsonObject)?.sent().orEmpty() }.map { "mentions.$it" }
        return JsonObject(element + (FIELDS to JsonArray(names.map(::JsonPrimitive))))
    }
}

/** Whose words a draft is, said once wherever it shows. */
enum class DraftProvenance(private val words: String) {
    LIFE_DRAFTED("Life’s draft"), OWN_WORDS("Your own words"), REDRAFTING("Life is redrafting…");

    /** The line over a matter page's draft, which says "not sent" only while it is not. */
    fun headerLine(delivery: DraftDelivery): String =
        if (this != REDRAFTING && delivery == DraftDelivery.NotSent) "$words · not sent" else words

    /** The note over a draft headed by its chat. */
    val note: String? get() = words.takeIf { this == OWN_WORDS }

    companion object {
        fun of(isHandEdited: Boolean, isRedrafting: Boolean) =
            if (isRedrafting) REDRAFTING else if (isHandEdited) OWN_WORDS else LIFE_DRAFTED
    }
}

/** Where a draft goes, in the words every screen draws: "Send to Jonas", then "To Jonas on WhatsApp". A recipient Life
 * guessed keeps its "~ " on every line: his only sign the name is a guess. */
data class DraftDestination(val name: String, val network: String?, val people: Int? = null, val cc: String? = null) {
    val sentTo: String get() = if (network == null) "To $name" else "To $name on $network"

    val sendLabel: String get() {
        if (people != null) return "Send to group"
        val first = if (name.startsWith("~")) name else name.split(" ").firstOrNull { it.isNotEmpty() } ?: name
        val copies = cc?.split(",")?.count { it.isNotEmpty() } ?: 0
        return "Send to $first" + if (copies > 0) " + $copies" else ""
    }

    companion object {
        fun of(draft: Draft, name: String, network: String?, isGuessed: Boolean = false): DraftDestination =
            if (draft.isMail) DraftDestination(shownName(draft.to, isGuessed), null, cc = draft.cc)
            else DraftDestination(shownName(name, isGuessed), network ?: NetworkName.of(draft.channel), draft.people)

        fun shownName(name: String, isGuessed: Boolean): String = if (isGuessed) "~ $name" else name
    }
}

/** A chat's network as he knows it, from the source Life names it by. */
object NetworkName {
    private val names = BridgedNetworks.names + mapOf("imessage" to "iMessage", "gmail" to "Mail", "mail" to "Mail")

    fun of(source: String?): String =
        if (source == null) "The chat" else names[source] ?: source.lowercase().replaceFirstChar(Char::uppercase)
}

/** A mail draft as its card shows it: the message it answers, then every field the send uses. */
data class MailSheet(val thread: Thread?, val fields: List<Field>) {
    data class Thread(val sender: String, val at: Instant?, val timeZone: String?, val text: String)
    data class Field(val label: String, val value: String, val isBold: Boolean = false)
}

/** Null for a chat's draft. The answered message is the fuller of its stored quote and the chat's last one. */
fun Draft.mailSheet(isRecipientGuessed: Boolean): MailSheet? {
    if (!isMail) return null
    val last = recent?.lastOrNull()
    val thread = quoted?.let {
        val quote = quoteBody(it.text, it.subject)
        val newest = last?.text?.trim().orEmpty()
        MailSheet.Thread(last?.sender?.name ?: it.sender, last?.at, last?.timeZone, if (quote.length >= newest.length) quote else newest)
    } ?: last?.let { MailSheet.Thread(it.sender.name, it.at, it.timeZone, it.text.orEmpty()) }
    return MailSheet(
        thread,
        listOfNotNull(
            from?.let { MailSheet.Field("From", it) },
            MailSheet.Field("To", DraftDestination.shownName(to, isRecipientGuessed)),
            cc?.let { MailSheet.Field("Cc", it) },
            subject?.let { MailSheet.Field("Subject", it, isBold = true) },
        ),
    )
}

private val replyPrefix = Regex("""^(?:(?:re|fwd|fw)\s*:\s*)+""", RegexOption.IGNORE_CASE)

/** A quote without a first line that only repeats its subject, whole or cut at the server's 300 characters. */
private fun quoteBody(text: String, subject: String?): String {
    val whole = text.trim()
    val about = subject?.wordsOrNull() ?: return whole
    val lines = whole.split("\n")
    val first = lines.first().trim()
    val (bare, bareSubject) = first.replace(replyPrefix, "") to about.replace(replyPrefix, "")
    val clipped = bare.trim('…')
    val isCut = lines.size == 1 && text.length >= 300 && clipped.isNotEmpty() && bareSubject.startsWith(clipped)
    return if (first == about || bare == bareSubject || isCut) lines.drop(1).joinToString("\n").trim() else whole
}
