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

/** Structured tiered search for the owner's phone (`search_phone`: `fast` Life turns and screen words, `deep` pendant transcripts and the screen by meaning). */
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

/** Structured tiered search result returned by `search_phone` (`tier: fast | deep`). */
@Serializable data class PhoneSearchReply(
    val tier: Tier = Tier.UNKNOWN,
    val hits: List<PhoneSearchHit> = emptyList(),
    val notices: List<String>? = null,
) {
    fun hitsOf(kind: PhoneSearchHit.Kind) = hits.filter { it.kind == kind }

    @Serializable(with = Tier.Reader::class)
    enum class Tier(override val wire: String) : WireWord {
        FAST("fast"), DEEP("deep"), UNKNOWN("unknown");

        object Reader : WireWordReader<Tier>("PhoneSearchReply.Tier", entries, UNKNOWN)
    }
}

@Serializable data class PhoneSearchHit(
    val id: String,
    val kind: Kind = Kind.UNKNOWN,
    val title: String = "",
    val snippet: String = "",
    val at: String = "",
    val turnId: Int? = null,
    val conversationId: String? = null,
    val firstTurn: Int? = null,
    val lastTurn: Int? = null,
    val appName: String? = null,
    val screenRef: String? = null,
) {
    @Serializable(with = Kind.Reader::class)
    enum class Kind(override val wire: String) : WireWord {
        LIFE_TURN("life_turn"), SCREEN("screen"), TRANSCRIPT("transcript"), UNKNOWN("unknown");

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
