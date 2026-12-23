package com.ericedouard.life.connector

import com.ericedouard.life.answers.WireInstant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** His messages holding every word of `words`, newest first, and the chats named like them, in every network; the page after `before`. */
suspend fun LifeAPI.searchChats(words: String, before: String? = null): ChatSearch {
    val text = call("search_chat_messages", buildJsonObject {
        put("q", words)
        before?.let { put("before", it) }
    })
    return withContext(Dispatchers.Default) { failingAsLifeError { LifeAPI.json.decodeFromString(text) } }
}

/** `earlier`: the cursor of the next page; null at the end. */
@Serializable data class ChatSearch(val chats: List<Chat> = emptyList(), val hits: List<Hit> = emptyList(), val earlier: String? = null) {
    @Serializable data class Chat(
        val ref: String, val name: String, val source: String,
        /** What a 1:1's other side is; null for a group, or someone Life does not know. */
        val partyKind: String? = null,
        val picture: ChatPicture? = null,
    )

    @Serializable data class Hit(val chat: Chat, val message: Message)

    /** `snippet`: its words around the match, each matched one between U+0002 and U+0003. */
    @Serializable data class Message(val id: String, val at: WireInstant, val fromMe: Boolean = false, val senderName: String? = null, val snippet: String = "")
}
