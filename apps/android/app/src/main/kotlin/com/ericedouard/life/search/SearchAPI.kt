package com.ericedouard.life.search

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Structured tiered search for the owner's phone (`search_phone`, by `Tier`). */
suspend fun LifeAPI.searchPhone(query: String, tier: PhoneSearchReply.Tier, limit: Int? = null): PhoneSearchReply {
    val text = call("search_phone", buildJsonObject {
        put("query", query)
        put("tier", tier.wire)
        limit?.let { put("limit", it) }
    })
    return withContext(Dispatchers.Default) { failingAsLifeError { parsePhoneSearch(text) } }
}

/** Searches his chat messages (`search_chat_messages`) with hidden chats, people and messages already filtered. */
suspend fun LifeAPI.searchChatMessages(q: String, limit: Int? = null): ChatMessageSearchReply {
    val text = call("search_chat_messages", buildJsonObject {
        put("q", q)
        limit?.let { put("limit", it) }
    })
    return withContext(Dispatchers.Default) { failingAsLifeError { parseChatMessageSearch(text) } }
}

internal fun parsePhoneSearch(text: String): PhoneSearchReply = LifeAPI.json.decodeFromString(text)

internal fun parseChatMessageSearch(text: String): ChatMessageSearchReply = LifeAPI.json.decodeFromString(text)

/** Structured tiered search result returned by `search_phone` (`Tier`). */
@Serializable data class PhoneSearchReply(
    val tier: Tier = Tier.UNKNOWN,
    val hits: List<PhoneSearchHit> = emptyList(),
    val notices: List<String>? = null,
    /** His words as his memory spells them, when it holds none typed so: what a kind without them was looked through for. */
    val spelled: String? = null,
) {
    @Serializable(with = Tier.Reader::class)
    enum class Tier(override val wire: String) : WireWord {
        FAST("fast"), MEMORY("memory"), MEANING("meaning"), DEEP("deep"), UNKNOWN("unknown");

        object Reader : WireWordReader<Tier>("PhoneSearchReply.Tier", entries, UNKNOWN)
    }
}

@Serializable data class PhoneSearchHit(
    val id: String,
    val kind: Kind = Kind.UNKNOWN,
    val title: String = "",
    val snippet: String = "",
    val at: String = "",
    val group: String? = null,
    val appName: String? = null,
    val screenRef: String? = null,
    val turnId: Int? = null,
    val conversationId: String? = null,
    val firstTurn: Int? = null,
    val lastTurn: Int? = null,
    /** A matter that is over. */
    val isClosed: Boolean? = null,
    /** Who a mail is from, or to ("To Sam Ode"), and their ref when Life knows them. */
    val who: String? = null,
    val personRef: String? = null,
) {
    @Serializable(with = Kind.Reader::class)
    enum class Kind(override val wire: String) : WireWord {
        LIFE_TURN("life_turn"), MAIL("mail"), MATTER("matter"), NOTE("note"), PHOTO("photo"), PROJECT("project"),
        SCREEN("screen"), TRANSCRIPT("transcript"), UNKNOWN("unknown");

        object Reader : WireWordReader<Kind>("PhoneSearchHit.Kind", entries, UNKNOWN)
    }
}

/** Structured chat search reply returned by `search_chat_messages`. */
@Serializable data class ChatMessageSearchReply(
    val chats: List<ChatHead> = emptyList(),
    val hits: List<Hit> = emptyList(),
    val earlier: String? = null,
) {
    @Serializable data class ChatHead(
        val ref: String,
        val source: String,
        val name: String,
        val partyKind: Party.Kind? = null,
        val picture: Party.Picture? = null,
    )

    @Serializable data class HitMessage(
        val id: String,
        val at: String,
        val fromMe: Boolean = false,
        val senderName: String? = null,
        val snippet: String = "",
    )

    @Serializable data class Hit(
        val chat: ChatHead,
        val message: HitMessage,
    )
}
