package com.ericedouard.life.messaging

import com.ericedouard.life.answers.WireInstant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.util.Base64
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** A page of his chats as Life orders them (`read_chat_list`), of these networks only (`sources`; null: all): the newest,
 * or the one after `before`. `held` itself when Life says nothing changed since. */
suspend fun LifeAPI.readChatList(
    isArchived: Boolean, isByPerson: Boolean, sources: List<String>? = null, before: String? = null, held: ChatList? = null,
    includeHidden: Boolean = false,
): ChatList {
    val text = call("read_chat_list", buildJsonObject {
        if (isArchived) put("archived", true)
        if (isByPerson) put("merged", true)
        sources?.let { put("sources", JsonArray(it.map(::JsonPrimitive))) }
        before?.let { put("before", it) }
        held?.let { put("ifNot", it.version) }
        if (includeHidden) put("includeHidden", true)
    })
    return withContext(Dispatchers.Default) {
        failingAsLifeError {
            val answer = LifeAPI.json.parseToJsonElement(text).jsonObject
            held?.takeIf { answer["unchanged"] == JsonPrimitive(true) } ?: LifeAPI.json.decodeFromJsonElement<WireChatList>(answer).read()
        }
    }
}

/** What happened in his chats past `cursor` (null: only where to go on from), held up to `waitMillis` for something to. */
suspend fun LifeAPI.pollChatChanges(cursor: String?, waitMillis: Long): ChatChanges {
    val text = poll("chat.changed", cursor, waitMillis)
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}

/** Pictures of people and groups by their ids, `PICTURES_AT_ONCE` at most; one Life has no more is left out. */
suspend fun LifeAPI.readPictures(ids: List<String>): Map<String, ByteArray> {
    val text = call("read_people_and_organization_pictures", buildJsonObject { put("ids", JsonArray(ids.map(::JsonPrimitive))) })
    return withContext(Dispatchers.Default) {
        failingAsLifeError {
            LifeAPI.json.decodeFromString<WirePictures>(text).pictures.associate { it.id to Base64.getDecoder().decode(it.data) }
        }
    }
}

const val PICTURES_AT_ONCE = 64

/** `earlier`: the cursor of the next page; null at the end. The counts are over all his chats, never this page's. */
@Serializable data class ChatList(
    val version: String, val chats: List<ChatRow>, val earlier: String?, val unreadChats: Int, val archivedCount: Int,
    val networks: List<ListedNetwork>,
    /** Whether his receipts and messages may go from this phone, by how it was paired; null: not said. */
    val sendsFromHere: Boolean?,
    /** Owner's known BCP 47 languages (null: unknown, nothing translated). */
    val ownerLanguages: List<String>? = null,
    /** Language incoming messages are translated into (BCP 47). */
    val translateInto: String? = null,
) {
    /** Metadata-only copy for the offline launch cache: zero message words or draft previews ever touch disk. */
    fun withoutMessageWords(): ChatList = copy(
        chats = chats.map { row ->
            row.copy(last = row.last.copy(preview = ""), draft = null)
        },
    )
}

@Serializable private data class WireChatList(
    val version: String, val chats: List<JsonElement>, val earlier: String? = null, val unreadChats: Int = 0,
    val archivedCount: Int = 0, val networkReach: List<ListedNetwork> = emptyList(),
    val owner: Owner = Owner(),
) {
    @Serializable data class Owner(
        val sendsFromHere: Boolean? = null,
        val languages: List<String>? = null,
        val translateInto: String? = null,
    )

    fun read() = ChatList(
        version, chats.mapNotNull { runCatching { LifeAPI.json.decodeFromJsonElement<ChatRow>(it) }.getOrNull() },
        earlier, unreadChats, archivedCount, networkReach, owner.sendsFromHere, owner.languages, owner.translateInto,
    )
}

@Serializable data class ChatChanges(val cursor: String, val events: List<Event> = emptyList()) {
    @Serializable data class Event(val data: Fact)

    /** `changes`: `message`, `edit`, `receipt`, `typing`, `marks`, `draft`, `networkReach`, or `reread` when Life can't say
     * what since the cursor. `chat` null: of no one chat. `typing`: who is, now; empty, nobody any more.
     * `readThrough`: a receipt's, its other side alone. */
    @Serializable data class Fact(
        val changes: List<String> = emptyList(), val chat: String? = null, val typing: List<String> = emptyList(), val readThrough: ReadThrough? = null,
    )
}

/** A network Life reads his chats from, and whether it can reach it now. */
@Serializable data class ListedNetwork(
    val source: String, val label: String, val state: String = "unknown", val why: String? = null,
    /** It still reads while it can't send. */
    val reads: Boolean = false,
    /** Its chats with something unread. */
    val unread: Int = 0,
    /** How a draft for one of its chats notifies, his pick. */
    val notify: String? = null,
)

/** One chat, or (`merged`) one person's chats on every network. */
@Serializable data class ChatRow(
    /** Null on a merged row, which has its `person` instead. */
    val ref: String? = null,
    val person: String? = null,
    /** Its network; a merged row's newest chat's. */
    val source: String,
    val name: String,
    /** What a 1:1's other side is; null for a group, or someone Life does not know. */
    val partyKind: String? = null,
    val picture: ChatPicture? = null,
    val isGroup: Boolean = false,
    val last: Last,
    /** Its newest message from someone else. */
    val lastIncoming: Newest? = null,
    val signals: Receipts? = null,
    val takes: Receipts? = null,
    val marks: Marks = Marks(),
    val merged: List<Member>? = null,
    val unread: Int = 0,
    val draft: Draft? = null,
    /** Someone's reaction to a message of his, newer than `last`. */
    val reaction: Reaction? = null,
    /** Deep link to open this chat in its own app (`Open in WhatsApp`, etc.). */
    val open: ChatOpen? = null,
) {
    val key: String get() = ref ?: person ?: name

    /** Its newest message; `preview` its words cut short, or its kind's ("Photo"). */
    @Serializable data class Last(
        val id: String, val at: WireInstant, val fromMe: Boolean = false, val kind: String = "text", val preview: String = "", val senderName: String? = null,
    )

    /** His own marks, kept by Life alone. `mutedUntil`: an instant, or `always`. `notify`: `on`, `quiet`, `off`, or null: the default. */
    @Serializable data class Marks(
        val pinned: Int? = null, val mutedUntil: String? = null, val markedUnread: Boolean = false, val archived: Boolean = false, val notify: String? = null,
        val hiddenInLife: Boolean = false,
    )

    @Serializable data class Newest(val id: String, val at: WireInstant)

    @Serializable data class Member(
        val ref: String, val last: Newest, val lastIncoming: Newest? = null, val signals: Receipts? = null, val takes: Receipts? = null,
    ) {
        val source: String get() = sourceOf(ref)
    }

    /** A message Life drafted for this chat, waiting on him. */
    @Serializable data class Draft(val preview: String, val requestForOwner: String)

    /** Someone's reaction to a message of his, newer than `last`. */
    @Serializable data class Reaction(val at: WireInstant, val key: String, val senderName: String? = null, val onMessage: String)
}

/** A chat's own picture (`id`), or some of its people's (`stack`) with how many `more` they are. */
@Serializable data class ChatPicture(val id: String? = null, val stack: List<String> = emptyList(), val more: Int = 0) {
    /** The conversation's own image id; null for participant stacks (even when only one person has a photo). */
    val oneID: String? get() = if (stack.isEmpty()) id else null
}

@Serializable private data class WirePictures(val pictures: List<Picture> = emptyList()) {
    @Serializable data class Picture(val id: String, val data: String)
}
