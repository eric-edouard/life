package com.ericedouard.life.messaging

import com.ericedouard.life.answers.TypedMessageCard
import com.ericedouard.life.files.ThreadFile
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A chat message reference (`msg:<source>|<id>`), parsed once so callers never split ad hoc. */
data class MessageRef(val source: String, val id: String) {
    val description: String get() = "msg:$source|$id"

    /**
     * Best-effort chat target parsed from `<source>:<chat>/<id>`. When the id carries no chat (e.g. iMessage GUIDs),
     * returns an empty `ChatTarget()` so `read_messaging_chat_page` resolves the chat via `around` alone (#5134).
     */
    fun chatTargetOrEmpty(): ChatTarget {
        val prefix = "$source:"
        if (id.startsWith(prefix)) {
            val rest = id.removePrefix(prefix)
            val slash = rest.indexOf('/')
            if (slash > 0 && slash < rest.lastIndex) {
                val chatKey = rest.substring(0, slash)
                if (chatKey.isNotBlank()) return ChatTarget(chat = ChatRef(source, chatKey).description)
            }
        }
        return ChatTarget()
    }

    companion object {
        fun parse(raw: String): MessageRef? {
            if (!raw.startsWith("msg:")) return null
            val rest = raw.removePrefix("msg:")
            val bar = rest.indexOf('|')
            if (bar <= 0 || bar == rest.lastIndex) return null
            val source = rest.substring(0, bar)
            val id = rest.substring(bar + 1)
            if (source.isBlank() || id.isBlank()) return null
            return MessageRef(source = source, id = id)
        }
    }
}

/** A chat reference (`chat:<source>|<key>`), parsed once. */
data class ChatRef(val source: String, val key: String) {
    val description: String get() = "chat:$source|$key"

    /** Whether `message` belongs to this chat (`<source>:<key>/<id in the chat>`). */
    fun holds(message: MessageRef): Boolean =
        message.source == source && message.id.startsWith("$source:$key/")

    companion object {
        fun parse(raw: String): ChatRef? {
            if (!raw.startsWith("chat:")) return null
            val rest = raw.removePrefix("chat:")
            val bar = rest.indexOf('|')
            if (bar <= 0 || bar == rest.lastIndex) return null
            val source = rest.substring(0, bar)
            val key = rest.substring(bar + 1)
            if (source.isBlank() || key.isBlank()) return null
            return ChatRef(source = source, key = key)
        }
    }
}

/** What a chat page shows: one chat, or one person's 1:1 chats merged. */
sealed interface ChatPageTarget {
    data class Chat(val ref: ChatRef) : ChatPageTarget
    data class Person(val person: String) : ChatPageTarget

    val chatRef: ChatRef? get() = (this as? Chat)?.ref

    companion object {
        fun parse(raw: String): ChatPageTarget? = when {
            raw.startsWith("person:") && raw.length > "person:".length -> Person(raw)
            else -> ChatRef.parse(raw)?.let(ChatPageTarget::Chat)
        }
    }
}

/** The message a chat's next send answers or changes: a reply, or an edit of one of the owner's own messages. */
sealed interface ComposerTarget {
    data class Reply(val message: MessageRef) : ComposerTarget
    data class EditMessage(val message: MessageRef, val chat: ChatRef) : ComposerTarget
}

/** A Send returned to the composer: bubbles as composed, uploaded files, its reply/edit target, and original destination chat (never `seenUpTo`). */
data class ReturnedSend(
    val bubbles: List<ComposerBubble>,
    val files: List<ThreadFile> = emptyList(),
    val target: ComposerTarget? = null,
    val chat: ChatRef? = null,
)

/** One bubble being composed: the owner's words and (in a translated chat) what goes in the chat's language. */
data class ComposerBubble(
    val words: String,
    val translated: String? = null,
    val translatedFrom: String? = null,
    val backTranslation: String? = null,
    val differs: String? = null,
) {
    /** A card bubble's `text` and optional `translation`. */
    data class Outgoing(val text: String, val translation: String?)

    /** Exactly what the review showed goes; nil until translated or after words changed since. */
    fun outgoing(isTranslated: Boolean): Outgoing? {
        if (!isTranslated) return Outgoing(text = words, translation = null)
        if (translated == null || translatedFrom != words) return null
        return Outgoing(text = translated, translation = if (translated == words) null else words)
    }

    /** What the draft preview shows: what goes, or the owner's own words until translated. */
    fun shown(isTranslated: Boolean): Outgoing = outgoing(isTranslated) ?: Outgoing(text = words, translation = null)
}

/**
 * The owner's own message from a chat page's composer (`submit_request_for_owner`'s `typed` part).
 * Ported from `ChatSendWire.swift`: one bubble as `text`, 2 to 6 as `bubbles`, files alone as neither;
 * `onMessage` and `replacesMessage` carry bare read ids (`MessageRef.id`).
 */
data class OwnerComposedMessage(
    val draft: Draft,
    val seenUpTo: MessageRef? = null,
    override val sameSecond: List<String>? = null,
    /** Never sent on the wire: what returns to the composer if the send does not go. */
    val composed: List<ComposerBubble> = emptyList(),
) : TypedMessageCard {
    override val hasSeenUpTo: Boolean get() = seenUpTo != null
    override val hasFiles: Boolean get() = !draft.files.isNullOrEmpty()
    override fun withSameSecond(ids: List<String>): OwnerComposedMessage = copy(sameSecond = ids)
    data class Draft(
        val channel: String,
        val to: String,
        val text: String? = null,
        val translation: String? = null,
        val bubbles: List<String>? = null,
        val translations: List<String>? = null,
        val onMessage: String? = null,
        val files: List<File>? = null,
        val reaction: String? = null,
        val replacesMessage: String? = null,
        val forwards: Forward? = null,
    )

    data class Forward(val message: String, val digest: String)

    /** `size`: its bytes, for its bubble while it goes, never on the wire. */
    data class File(val upload: String, val name: String, val type: String, val size: Long? = null)

    /** One message a Send goes as. `bubble`: the one it belongs to, what Life confirms. `words`: empty for a file alone. */
    data class Part(val id: Int, val bubble: Int, val words: String, val file: File?)

    /**
     * The messages it goes as, in the order his chat will show them: its first file captioned by its first words, then each other
     * file, then its other words; through Messages.app each file alone, then its words (the iPhone's `parts`).
     */
    val parts: List<Part>
        get() {
            val texts = words.filter { it.isNotEmpty() }
            val files = draft.files.orEmpty()
            val captioned = if (draft.channel != "imessage" && texts.isNotEmpty() && files.isNotEmpty()) 1 else 0
            val parts = List(captioned) { Triple(0, texts[0], files[0]) } +
                files.drop(captioned).map { Triple(0, "", it) } +
                texts.withIndex().drop(captioned).map { Triple(it.index, it.value, null) }
            return parts.mapIndexed { id, (bubble, words, file) -> Part(id, bubble, words, file) }
        }

    /** Words sent, one per bubble; files alone become one empty bubble for display. */
    val words: List<String>
        get() = draft.bubbles ?: draft.text?.let { listOf(it) } ?: if (draft.files == null) emptyList() else listOf("")

    /** The same as he reads them: files alone by their names. */
    val shownWords: List<String> get() = words.map { said -> said.ifEmpty { draft.files?.joinToString { it.name }.orEmpty() } }

    /** Drops the first `sent` bubbles that already went in a partial stopped run, keeping only the unsent suffix. */
    fun remainder(sent: Int): OwnerComposedMessage {
        if (sent <= 0) return this
        val leftWords = words.drop(sent)
        val leftComposed = composed.drop(sent)
        val leftTranslations = draft.translations?.drop(sent)?.takeIf { it.isNotEmpty() }
        return copy(
            draft = draft.copy(
                text = leftWords.singleOrNull(),
                translation = leftTranslations?.singleOrNull(),
                bubbles = leftWords.takeIf { it.size > 1 },
                translations = leftTranslations?.takeIf { it.size > 1 },
                files = null,
                onMessage = null,
            ),
            composed = leftComposed,
        )
    }

    val chat: ChatRef get() = ChatRef(source = draft.channel, key = draft.to)

    val editedMessage: MessageRef? get() = draft.replacesMessage?.let { MessageRef(source = draft.channel, id = it) }

    val isReaction: Boolean get() = draft.reaction != null

    /** What returns to the composer if this send does not go (never its `seenUpTo`). */
    val returned: ReturnedSend
        get() = ReturnedSend(
            bubbles = composed,
            files = draft.files.orEmpty().map { ThreadFile(id = it.upload, name = it.name, type = it.type, size = it.size) },
            target = editedMessage?.let { ComposerTarget.EditMessage(it, chat) }
                ?: draft.onMessage?.let { ComposerTarget.Reply(MessageRef(source = draft.channel, id = it)) },
            chat = chat,
        )

    /** The `typed` object sent to `submit_request_for_owner` (omits `composed` and empty/null optional fields). */
    override fun toTypedJson(): JsonObject = buildJsonObject {
        put("draft", buildJsonObject {
            put("channel", draft.channel)
            put("to", draft.to)
            draft.text?.let { put("text", it) }
            draft.translation?.let { put("translation", it) }
            draft.bubbles?.let { list -> put("bubbles", JsonArray(list.map(::JsonPrimitive))) }
            draft.translations?.let { list -> put("translations", JsonArray(list.map(::JsonPrimitive))) }
            draft.onMessage?.let { put("onMessage", it) }
            draft.files?.let { list ->
                put("files", JsonArray(list.map { f ->
                    buildJsonObject {
                        put("upload", f.upload)
                        put("name", f.name)
                        put("type", f.type)
                    }
                }))
            }
            draft.reaction?.let { put("reaction", it) }
            draft.replacesMessage?.let { put("replacesMessage", it) }
            draft.forwards?.let { fwd ->
                put("forwards", buildJsonObject {
                    put("message", fwd.message)
                    put("digest", fwd.digest)
                })
            }
        })
        seenUpTo?.let { put("seenUpTo", it.description) }
        sameSecond?.takeIf { it.isNotEmpty() }?.let { list -> put("sameSecond", JsonArray(list.map(::JsonPrimitive))) }
    }

    companion object {
        const val MOST_BUBBLES = 6
        const val SEND = TypedMessageCard.SEND

        fun create(
            chat: ChatRef,
            bubbles: List<ComposerBubble.Outgoing>,
            composed: List<ComposerBubble>,
            files: List<ThreadFile> = emptyList(),
            replyTo: MessageRef? = null,
            seenUpTo: MessageRef?,
        ): OwnerComposedMessage {
            val texts = bubbles.map { it.text }
            val translations = if (bubbles.any { it.translation != null }) bubbles.map { it.translation ?: it.text } else null
            val isOne = texts.size == 1
            val isMany = texts.size > 1
            return OwnerComposedMessage(
                draft = Draft(
                    channel = chat.source,
                    to = chat.key,
                    text = if (isOne) texts[0] else null,
                    translation = if (isOne) translations?.get(0) else null,
                    bubbles = if (isMany) texts else null,
                    translations = if (isMany) translations else null,
                    onMessage = replyTo?.id,
                    files = files.takeIf { it.isNotEmpty() }?.map { File(upload = it.id, name = it.name, type = it.type, size = it.size) },
                ),
                seenUpTo = seenUpTo,
                composed = composed,
            )
        }

        fun reaction(key: String, chat: ChatRef, message: MessageRef): OwnerComposedMessage = OwnerComposedMessage(
            draft = Draft(channel = chat.source, to = chat.key, onMessage = message.id, reaction = key),
        )

        fun edit(
            message: MessageRef,
            chat: ChatRef,
            to: String,
            translation: String?,
            composed: List<ComposerBubble>,
        ): OwnerComposedMessage = OwnerComposedMessage(
            draft = Draft(channel = chat.source, to = chat.key, text = to, translation = translation, replacesMessage = message.id),
            composed = composed,
        )

        fun forward(message: MessageRef, digest: String, into: ChatRef, seenUpTo: MessageRef?): OwnerComposedMessage =
            OwnerComposedMessage(
                draft = Draft(channel = into.source, to = into.key, forwards = Forward(message.description, digest)),
                seenUpTo = seenUpTo,
            )
    }
}

/** Matches the server's forward digest over trimmed text (without U+FFFC) and each file's SHA-256 hex. */
object ForwardDigest {
    fun of(text: String, files: List<ByteArray>): String {
        val words = text.replace("\uFFFC", "").trim()
        val parts = listOf(words) + files.map(::sha256Hex)
        val json = "[" + parts.joinToString(",") { jsonString(it) } + "]"
        return sha256Hex(json.toByteArray(Charsets.UTF_8))
    }

    /** JavaScript `JSON.stringify` escaping: quotes, backslashes and control chars only. */
    internal fun jsonString(s: String): String = buildString {
        append('"')
        for (ch in s) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                else -> if (ch.code < 0x20) append("\\u%04x".format(ch.code)) else append(ch)
            }
        }
        append('"')
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

/** One content-free chat act (`act_in_chat`). */
data class ChatAct(
    val chat: ChatRef,
    val act: Act,
    val message: MessageRef? = null,
    val key: String? = null,
    val confirmed: Boolean? = null,
    val typing: Boolean? = null,
) {
    enum class Act(val wire: String) { UNREACT("unreact"), UNSEND("unsend"), READ("read"), TYPING("typing") }

    companion object {
        fun typing(isTyping: Boolean, inChat: ChatRef) = ChatAct(inChat, Act.TYPING, typing = isTyping)

        fun unreact(key: String, chat: ChatRef, message: MessageRef) = ChatAct(chat, Act.UNREACT, message = message, key = key)

        /** Only when both the network switch and the chat switch say yes; else null and nothing leaves. */
        fun read(message: MessageRef?, inChat: ChatRef, isOn: Boolean?, isTaken: Boolean?): ChatAct? {
            if (message == null || isOn != true || isTaken != true) return null
            return ChatAct(inChat, Act.READ, message = message)
        }

        fun unsend(chat: ChatRef, message: MessageRef) = ChatAct(chat, Act.UNSEND, message = message, confirmed = true)
    }
}

/** What a chat act did: done, skipped, unsure, or refused with why. */
@Serializable data class ChatActAnswer(
    val done: Boolean? = null,
    val skipped: String? = null,
    val unsure: String? = null,
    val refused: String? = null,
)

/** Distinct uncertain vs failed vs unreachable outcomes for chat acts. */
sealed interface ChatActEnd {
    data object Done : ChatActEnd
    data class NotDone(val reason: String) : ChatActEnd
    data class Unsure(val reason: String) : ChatActEnd
    data object OutOfReach : ChatActEnd
}
