package com.ericedouard.life.connector

import com.ericedouard.life.answers.WireInstant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

/** What a chat's page shows: one chat, or one person's 1:1 chats read as one. Exactly one of the two refs. */
data class ChatTarget(val chat: String? = null, val person: String? = null)

val ChatRow.target: ChatTarget? get() = ref?.let { ChatTarget(chat = it) } ?: person?.let { ChatTarget(person = it) }

/** A page of a chat (`read_messaging_chat_page`): its newest messages, or those `before` or `after` a cursor, or `around` a message. */
suspend fun LifeAPI.readChatPage(target: ChatTarget, before: String? = null, after: String? = null, around: String? = null): ChatPageRead {
    val text = call("read_messaging_chat_page", buildJsonObject {
        target.chat?.let { put("chat", it) }
        target.person?.let { put("person", it) }
        before?.let { put("before", it) }
        after?.let { put("after", it) }
        around?.let { put("around", it) }
    })
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireChatPage>(text).read() }
}

/** Every text an edited message had, oldest first; the last is how it reads now. */
suspend fun LifeAPI.readMessageVersions(message: String): List<MessageVersion> {
    val text = call("read_message_versions", buildJsonObject { put("message", message) })
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireVersions>(text).versions }
}

@Serializable data class MessageVersion(val at: WireInstant, val text: String)
@Serializable private data class WireVersions(val versions: List<MessageVersion>)

/** `messages` newest first. `earlier`, `later`: the next pages' cursors, null where nothing is left that way. `isStart`: the first message
 * Life has of it is here. */
data class ChatPageRead(
    val chat: PageChat, val messages: List<ChatMessage>, val earlier: String?, val later: String?, val isStart: Boolean, val readThrough: ReadThrough,
)

/** One message or more this app cannot read are left out alone. */
@Serializable private data class WireChatPage(
    val chat: PageChat, val messages: List<JsonElement>, val earlier: String? = null, val later: String? = null,
    val isStart: Boolean = false, val readThrough: ReadThrough = ReadThrough(),
) {
    fun read() = ChatPageRead(
        chat, messages.mapNotNull { runCatching { LifeAPI.json.decodeFromJsonElement<ChatMessage>(it) }.getOrNull() }, earlier, later, isStart, readThrough,
    )
}

/** How far a chat was read: `mine` by him, `theirs` of his by the other side, `delivered` to them. A merged page's members carry `mine`. */
@Serializable data class ReadThrough(val mine: String? = null, val theirs: String? = null, val delivered: String? = null)

/** A link opening a chat in its own app (`PageChat.open` / `Member.open`). */
@Serializable data class ChatOpen(val label: String, val url: String)

/** The chat of a page: who it is with, and its chats when it is several (`merged`). */
@Serializable data class PageChat(
    val ref: String? = null, val person: String? = null, val name: String, val isGroup: Boolean = false, val members: Int = 0,
    val merged: List<Member>? = null, val partyKind: String? = null, val picture: ChatPicture? = null, val marks: ChatRow.Marks = ChatRow.Marks(),
    val signals: Receipts? = null, val takes: Receipts? = null, val personNotify: PersonNotify? = null, val open: ChatOpen? = null,
) {
    @Serializable data class Member(
        val ref: String, val last: ChatRow.Newest, val mine: String? = null, val lastIncoming: ChatRow.Newest? = null,
        val signals: Receipts? = null, val takes: Receipts? = null, val open: ChatOpen? = null,
    )

    /** A 1:1's person, and how drafts for them notify in every chat: his pick. */
    @Serializable data class PersonNotify(val person: String, val notify: String? = null)

    val chats: List<String> get() = merged?.map { it.ref } ?: listOfNotNull(ref)

    /** Newest first, each once. */
    val networks: List<String> get() = (merged?.sortedByDescending { it.last.at }?.map { it.ref } ?: listOfNotNull(ref)).map(::sourceOf).distinct()

    /** The app link for a specific chat ref on a merged or single page. */
    fun openFor(chatRef: String): ChatOpen? = merged?.firstOrNull { it.ref == chatRef }?.open ?: open
}

/** The network a `chat:` ref names. */
fun sourceOf(chat: String): String = chat.removePrefix("chat:").substringBefore("|")

/** `chat`: its own chat, one of the person's on a merged page. `sender` null: his own. */
@Serializable data class ChatMessage(
    val id: String, val chat: String, val at: WireInstant, val fromMe: Boolean = false, val sender: Sender? = null, val kind: String = "text",
    val text: String = "", val edited: Edited? = null, val deleted: Deleted? = null, val replyTo: ReplyTo? = null,
    val reactions: List<Reaction> = emptyList(), val files: List<File> = emptyList(), val link: Link? = null, val sticker: Sticker? = null,
    val call: Call? = null, val delivery: String? = null, val voice: Voice? = null, val unavailable: Unavailable? = null,
    /** He hid it in Life. */
    val hidden: Boolean = false,
) {
    val writer: String get() = if (fromMe) "me" else sender?.ref ?: sender?.name.orEmpty()

    @Serializable data class Sender(val ref: String? = null, val name: String, val partyKind: String? = null, val picture: ChatPicture? = null)
    @Serializable data class Edited(val at: WireInstant)

    /** Its sender deleted it for everyone: `text` is what Life kept. */
    @Serializable data class Deleted(val at: WireInstant)

    /** The message it answers; `gone`, or cut, it has no `preview`. */
    @Serializable data class ReplyTo(val id: String, val gone: Boolean = false, val senderName: String? = null, val kind: String? = null, val preview: String? = null)
    @Serializable data class Reaction(val key: String, val count: Int = 1, val names: List<String> = emptyList())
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
    @Serializable data class Voice(val transcript: String? = null)
}
