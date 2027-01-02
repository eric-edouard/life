package com.ericedouard.life.messaging

import com.ericedouard.life.voice.TimedWords

import com.ericedouard.life.connector.ChatPicture

import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftReader
import com.ericedouard.life.answers.InstantReader
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.answers.wireJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** What a chat's page shows: one chat, or one person's 1:1 chats read as one. Exactly one of the two refs. */
data class ChatTarget(val chat: String? = null, val person: String? = null)

val ChatRow.target: ChatTarget? get() = ref?.let { ChatTarget(chat = it) } ?: person?.let { ChatTarget(person = it) }

/** A page of a chat (`read_messaging_chat_page`): its newest messages, or those `before` or `after` a cursor, or `around` a message. */
suspend fun LifeAPI.readChatPage(
    target: ChatTarget, before: String? = null, after: String? = null, around: String? = null, includeHidden: Boolean = false,
): ChatPageRead {
    val text = call("read_messaging_chat_page", buildJsonObject {
        target.chat?.let { put("chat", it) }
        target.person?.let { put("person", it) }
        before?.let { put("before", it) }
        after?.let { put("after", it) }
        around?.let { put("around", it) }
        if (includeHidden) put("includeHidden", true)
    })
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireChatPage>(text).read() }
}

/** Every text an edited message had, oldest first; the last is how it reads now. */
suspend fun LifeAPI.readMessageVersions(message: String): List<MessageVersion> {
    val text = call("read_message_versions", buildJsonObject { put("message", message) })
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireVersions>(text).versions }
}

/** His `text` written in `into` (BCP 47) as he writes in `chat` (`adapt_message_to_chat_language`, his computer's AI provider). */
suspend fun LifeAPI.adaptMessageToChatLanguage(chat: String, into: String, text: String): TranslatedText {
    val reply = call(
        "adapt_message_to_chat_language",
        buildJsonObject {
            put("chat", chat)
            put("into", into)
            put("text", text)
        },
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString<TranslatedText>(reply) }
}

/** `adapt_message_to_chat_language`'s answer: translated words, back-translation in his language, and optional nuance note. */
@Serializable data class TranslatedText(val text: String, val back: String, val differs: String? = null)

/** A chat voice note's transcript with per-word timings (`read_voice_note_transcript`, contract `TimedWords`). */
suspend fun LifeAPI.readVoiceNoteTranscript(message: String): VoiceNoteWords {
    val text = call("read_voice_note_transcript", buildJsonObject { put("message", message) })
    return failingAsLifeError { LifeAPI.json.decodeFromString<VoiceNoteWords>(text) }
}

@Serializable data class VoiceNoteWords(val text: String, val words: List<List<Long>>, val durationMs: Long? = null)

@Serializable data class MessageVersion(val at: WireInstant, val text: String)
@Serializable private data class WireVersions(val versions: List<MessageVersion>)

/** `messages` newest first. `earlier`, `later`: the next pages' cursors, null where nothing is left that way. `isStart`: the first message
 * Life has of it is here. */
data class ChatPageRead(
    val chat: PageChat, val messages: List<ChatMessage>, val earlier: String?, val later: String?, val isStart: Boolean, val readThrough: ReadThrough,
    val drafts: List<ChatPageDraft> = emptyList(),
)

/** One message or draft this app cannot read is left out alone. */
@Serializable private data class WireChatPage(
    val chat: PageChat, val messages: List<JsonElement>, val earlier: String? = null, val later: String? = null,
    val isStart: Boolean = false, val readThrough: ReadThrough = ReadThrough(), val drafts: List<JsonElement> = emptyList(),
) {
    fun read() = ChatPageRead(
        chat,
        messages.mapNotNull { runCatching { LifeAPI.json.decodeFromJsonElement<ChatMessage>(it) }.getOrNull() },
        earlier,
        later,
        isStart,
        readThrough,
        drafts.mapNotNull { runCatching { ChatPageDraft.decode(it) }.getOrNull() },
    )
}

/** One open draft card shown inside a chat page (`drafts[]`, `ChatWire.swift` `ChatPage.DraftCard`). */
data class ChatPageDraft(
    val requestForOwner: String,
    val cardVersion: String,
    val at: WireInstant? = null,
    val title: String? = null,
    val question: String? = null,
    val context: String? = null,
    val deadline: WireInstant? = null,
    /** Stored draft; null when this build cannot read its shape. */
    val draft: Draft? = null,
    val matter: String? = null,
    val multiSelect: Boolean = false,
    /** Why an earlier card's run stopped, on the card that holds its rest. */
    val notSent: String? = null,
    /** His last Send of this very card that did not go (`RequestForOwner.notSent`). */
    val failedSend: RequestForOwner.NotSent? = null,
    val options: List<RequestForOwner.Option> = emptyList(),
    val remainderOf: String? = null,
    val handEditedAt: String? = null,
    val bubblesByOwner: List<Int> = emptyList(),
    val laterUntil: WireInstant? = null,
    /** `RequestForOwner.sendAt`. */
    val sendAt: WireInstant? = null,
    /** `RequestForOwner.scheduledFor`. */
    val scheduledFor: WireInstant? = null,
    val askAgainAt: WireInstant? = null,
    val edits: List<String> = emptyList(),
    val revision: RequestForOwner.Revision? = null,
    val isRevisable: Boolean = false,
    val isRecipientGuessed: Boolean = false,
    val isPayment: Boolean = false,
    val reviewFiles: List<RequestForOwner.ReviewFile> = emptyList(),
    /** Quiet annotations attached to this draft by enabled plugins. */
    val annotations: List<PluginAnnotation> = emptyList(),
) {
    /** Whether the owner can ask Life to redo this draft (`revise`): revisable agent draft, not while redoing. */
    val canRevise: Boolean get() = isRevisable && draft != null && revision?.state != RequestForOwner.Revision.State.REDOING

    companion object {
        internal fun decode(element: JsonElement): ChatPageDraft {
            val obj = element as? JsonObject ?: throw IllegalArgumentException("Draft card is not an object")
            val ref = (obj["requestForOwner"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
                ?: throw IllegalArgumentException("Missing requestForOwner")
            val version = (obj["cardVersion"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
                ?: throw IllegalArgumentException("Missing cardVersion")
            fun <T> tolerant(read: () -> T?): T? = runCatching(read).getOrNull()
            return ChatPageDraft(
                requestForOwner = ref,
                cardVersion = version,
                at = obj["at"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                title = obj["title"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                question = obj["question"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                context = obj["context"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                deadline = obj["deadline"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                draft = obj["draft"]?.let { tolerant { wireJson.decodeFromJsonElement(DraftReader, it) } },
                matter = obj["matter"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                multiSelect = obj["multiSelect"]?.let { tolerant { wireJson.decodeFromJsonElement<Boolean>(it) } } ?: false,
                notSent = obj["notSent"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                failedSend = obj["failedSend"]?.let { tolerant { wireJson.decodeFromJsonElement<RequestForOwner.NotSent?>(it) } },
                options = obj["options"]?.let { tolerant { wireJson.decodeFromJsonElement<List<RequestForOwner.Option>>(it) } }.orEmpty(),
                remainderOf = obj["remainderOf"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                handEditedAt = obj["handEditedAt"]?.let { tolerant { wireJson.decodeFromJsonElement<String>(it) } },
                bubblesByOwner = obj["bubblesByOwner"]?.let { tolerant { wireJson.decodeFromJsonElement<List<Int>>(it) } }.orEmpty(),
                laterUntil = obj["laterUntil"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                sendAt = obj["sendAt"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                scheduledFor = obj["scheduledFor"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                askAgainAt = obj["askAgainAt"]?.let { tolerant { wireJson.decodeFromJsonElement(InstantReader, it) } },
                edits = (obj["edits"] as? JsonArray)?.let { tolerant { wireJson.decodeFromJsonElement<List<String>>(it) } }.orEmpty(),
                revision = obj["revision"]?.let { tolerant { wireJson.decodeFromJsonElement<RequestForOwner.Revision>(it) } },
                isRevisable = obj["isRevisable"]?.let { tolerant { wireJson.decodeFromJsonElement<Boolean>(it) } } ?: false,
                isRecipientGuessed = obj["isRecipientGuessed"]?.let { tolerant { wireJson.decodeFromJsonElement<Boolean>(it) } } ?: false,
                isPayment = obj["isPayment"]?.let { tolerant { wireJson.decodeFromJsonElement<Boolean>(it) } } ?: false,
                reviewFiles = obj["reviewFiles"]?.let { tolerant { wireJson.decodeFromJsonElement<List<RequestForOwner.ReviewFile>>(it) } }.orEmpty(),
                annotations = obj["annotations"]?.let { tolerant { wireJson.decodeFromJsonElement<List<PluginAnnotation>>(it) } }.orEmpty(),
            )
        }
    }
}

/** How far a chat was read: `mine` by him, `theirs` of his by the other side, `delivered` to them. A merged page's members carry `mine`. */
@Serializable data class ReadThrough(val mine: String? = null, val theirs: String? = null, val delivered: String? = null)

/** A link opening a chat in its own app (`PageChat.open` / `Member.open`). */
@Serializable data class ChatOpen(val label: String, val url: String, val fallback: String? = null) {
    /** Primary URL when safe to open; null if it would silently open a blank SMS/iMessage recipient. */
    val safeUrl: String? get() = if (isBlankMessageRecipient(url)) null else url

    /** Fallback URL when safe to open. */
    val safeFallback: String? get() = fallback?.takeUnless(::isBlankMessageRecipient)

    /** First safe URL to open (primary, else fallback); null when neither is safe. */
    val openableUrl: String? get() = safeUrl ?: safeFallback

    companion object {
        /**
         * Whether `raw` is an `sms:` / `imessage:` URL missing a concrete recipient (e.g. `sms:`, `sms://`,
         * `sms:/open?addresses=...`), matching iOS `ChatOpen.isBlankMessageRecipient` (#5377).
         */
        fun isBlankMessageRecipient(raw: String): Boolean {
            val colon = raw.indexOf(':')
            if (colon <= 0) return false
            val scheme = raw.substring(0, colon).lowercase()
            if (scheme != "sms" && scheme != "imessage") return false
            val rest = raw.substring(colon + 1)
            val end = rest.indexOfFirst { it == '?' || it == '&' || it == '#' }
            val recipient = (if (end >= 0) rest.substring(0, end) else rest).trim()
            return recipient.isEmpty() || recipient.startsWith("/")
        }
    }
}

/** A chat page's own reach status for its head network (`chat.networkReach`). */
@Serializable data class NetworkReach(val state: String = "unknown", val why: String? = null, val reads: Boolean = false)

/** The chat of a page: who it is with, and its chats when it is several (`merged`). */
@Serializable data class PageChat(
    val ref: String? = null, val person: String? = null, val name: String, val isGroup: Boolean = false,
    val memberNames: List<String>? = null, val members: Int = 0,
    val merged: List<Member>? = null, val partyKind: String? = null, val picture: ChatPicture? = null, val marks: ChatRow.Marks = ChatRow.Marks(),
    val signals: Receipts? = null, val takes: ChatTakes? = null, val personNotify: PersonNotify? = null, val open: ChatOpen? = null,
    val sendVia: List<String>? = null, val networkReach: NetworkReach? = null,
    /** The chat's languages as Life knows them (BCP 47), most likely first. */
    val languages: List<String>? = null,
    /** Quiet annotations attached to this chat by enabled plugins. */
    val annotations: List<PluginAnnotation> = emptyList(),
) {
    @Serializable data class Member(
        val ref: String, val last: ChatRow.Newest, val mine: String? = null, val lastIncoming: ChatRow.Newest? = null,
        val signals: Receipts? = null, val takes: ChatTakes? = null, val open: ChatOpen? = null,
    )

    /** A 1:1's person, and how drafts for them notify in every chat: his pick. */
    @Serializable data class PersonNotify(val person: String, val notify: String? = null, val hiddenInLife: Boolean? = null)

    val chats: List<String> get() = merged?.map { it.ref } ?: listOfNotNull(ref)

    /** The network whose reach `networkReach` describes: its chat, or its first merged member. */
    val headNetwork: String? get() = (ref ?: merged?.firstOrNull()?.ref)?.let(::sourceOf)

    /** Newest first, each once. */
    val networks: List<String> get() = (merged?.sortedByDescending { it.last.at }?.map { it.ref } ?: listOfNotNull(ref)).map(::sourceOf).distinct()

    /** The app link for a specific chat ref on a merged or single page. */
    fun openFor(chatRef: String): ChatOpen? = merged?.firstOrNull { it.ref == chatRef }?.open ?: open

    /** Owner's per-network signal switches (`readReceipts`, `typing`) for `chatRef`. */
    fun signalsFor(chatRef: String): Receipts? = merged?.firstOrNull { it.ref == chatRef }?.signals ?: signals

    /** Per-chat capabilities (`file`, `mentions`, `reaction`, `reply`, `typing`, `readReceipts`, `edit`, `unsend`). */
    fun takesFor(chatRef: String): ChatTakes? = merged?.firstOrNull { it.ref == chatRef }?.takes ?: takes
}

/** The network a `chat:` ref names. */
fun sourceOf(chat: String): String = chat.removePrefix("chat:").substringBefore("|")

/** Shared plugin annotation wire type (re-exported here for messaging callers). */
typealias PluginAnnotation = com.ericedouard.life.ui.PluginAnnotation

/** `chat`: its own chat, one of the person's on a merged page. `sender` null: his own. */
@Serializable data class ChatMessage(
    val id: String, val chat: String, val at: WireInstant, val fromMe: Boolean = false, val sender: Sender? = null, val kind: String = "text",
    val text: String = "", val edited: Edited? = null, val deleted: Deleted? = null, val replyTo: ReplyTo? = null,
    val reactions: List<Reaction> = emptyList(), val files: List<File> = emptyList(), val link: Link? = null, val sticker: Sticker? = null,
    val call: Call? = null, val delivery: String? = null, val voice: Voice? = null, val unavailable: Unavailable? = null,
    /** Resolved `@mentions` inside `text` (`ChatWire.swift`). */
    val mentions: List<Mention> = emptyList(),
    /** The street addresses in `text`, as written (glossary "message address"). */
    val addresses: List<String> = emptyList(),
    val cut: Boolean? = null,
    /** He hid it in Life. */
    val hidden: Boolean = false,
    /** The card ref that sent this message, when sent through Life. */
    val sentByCard: String? = null,
    /** Message translation produced on the owner's computer (`ChatMessage.Translation`). */
    val translation: Translation? = null,
    /** Quiet annotations attached to this message by enabled plugins. */
    val annotations: List<PluginAnnotation> = emptyList(),
) {
    val writer: String get() = if (fromMe) "me" else sender?.ref ?: sender?.name.orEmpty()

    @Serializable data class Sender(val ref: String? = null, val name: String, val partyKind: String? = null, val picture: ChatPicture? = null)
    @Serializable data class Edited(val at: WireInstant, val versions: Int = 1, val approximate: Boolean = false)

    /** Its sender deleted it for everyone: `text` is what Life kept. */
    @Serializable data class Deleted(val at: WireInstant)

    /** The message it answers; `gone`, or cut, it has no `preview`. */
    @Serializable data class ReplyTo(val id: String, val gone: Boolean = false, val senderName: String? = null, val kind: String? = null, val preview: String? = null)
    @Serializable data class Reaction(val key: String, val count: Int = 1, val mine: Boolean = false, val names: List<String> = emptyList())
    @Serializable data class Mention(val name: String)
    @Serializable data class File(
        val kind: String, val name: String? = null, val token: String? = null, val mime: String = "application/octet-stream",
        val size: Long? = null, val width: Int? = null, val height: Int? = null, val present: Boolean = true,
    )
    @Serializable data class Link(val url: String? = null, val title: String? = null, val description: String? = null)

    /** `alt`: the emoji it stands for. `format`: `image`, `video`, `lottie`, or `unknown`. */
    @Serializable data class Sticker(
        val alt: String? = null, val format: String = "unknown", val animated: Boolean = false, val token: String? = null,
    )

    /** What Life cannot show of a message, and why (`ChatMessage.Unavailable` in `ChatWire.swift`). */
    @Serializable data class Unavailable(val kind: String = "unknown", val reason: String = "unknown") {
        val line: String
            get() {
                val what = when (kind) {
                    "photo" -> "Photo"
                    "video" -> "Video"
                    "voice" -> "Voice message"
                    "sticker" -> "Sticker"
                    "file" -> "File"
                    "location" -> "Location"
                    else -> "Message"
                }
                return when (reason) {
                    "view-once" -> "View-once ${what.lowercase()}"
                    "expired" -> "$what no longer available"
                    "undecryptable" -> "Waiting for this message"
                    "failed" -> "$what didn’t come through"
                    else -> if (kind == "message" || kind == "unknown") "Life can’t show this message" else what
                }
            }
    }

    /** `seconds` null: how long is not known. */
    @Serializable data class Call(val seconds: Int? = null, val video: Boolean = false, val missed: Boolean = false)
    /** A message's words in the owner's language, made on his computer. */
    @Serializable data class Translation(val into: String, val text: String? = null, val pending: Boolean? = null)
    /** A voice note's transcript state and measured length (`ChatMessage.Voice` in `ChatWire.swift`). */
    @Serializable data class Voice(
        val state: State = State.UNKNOWN,
        val transcript: String? = null,
        val durationMs: Long? = null,
    ) {
        @Serializable(with = State.Reader::class)
        enum class State(override val wire: String) : WireWord {
            PENDING("pending"),
            READY("ready"),
            NO_SPEECH("no_speech"),
            FAILED("failed"),
            UNAVAILABLE("unavailable"),
            NOT_TRANSCRIBED("not_transcribed"),
            UNKNOWN("unknown");

            object Reader : WireWordReader<State>("Voice.State", entries, UNKNOWN)
        }
    }
}
