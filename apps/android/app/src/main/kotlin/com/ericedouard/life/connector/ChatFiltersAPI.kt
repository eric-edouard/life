package com.ericedouard.life.connector

import com.ericedouard.life.settings.CaughtChat
import com.ericedouard.life.settings.ChatFilter
import com.ericedouard.life.settings.ChatFilterChange
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** `read_chat_list`: his chat filters, and a page of the chats one of them keeps out. */
@Serializable data class FilteredChats(val filters: List<ChatFilter> = emptyList(), val chats: List<CaughtChat> = emptyList(), val earlier: String? = null)

/** His chat filters and, with `filter`'s id, the chats it keeps out, newest first, from `before` on. */
suspend fun LifeAPI.readChatFilters(filter: String? = null, before: String? = null): FilteredChats {
    val text = call(
        "read_chat_list", buildJsonObject {
            put("limit", if (filter == null) 1 else 100)
            filter?.let { put("filter", it) }
            before?.let { put("before", it) }
        },
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString<FilteredChats>(text) }
}

/** One change of his chat filters, or of a chat one keeps out (`change_local_chat_state`): in Life only, never on the network. */
suspend fun LifeAPI.changeChatFilter(change: ChatFilterChange) {
    call("change_local_chat_state", change.arguments, isChange = true)
}

private val ChatFilterChange.arguments: JsonObject
    get() = when (this) {
        is ChatFilterChange.Add -> filter { put("words", words) }
        is ChatFilterChange.Reword -> filter { put("id", id); put("words", words) }
        is ChatFilterChange.Turn -> filter { put("id", id); put("on", isOn) }
        is ChatFilterChange.Remove -> filter { put("id", id); put("remove", true) }
        // Unarchived by him, it stays in his list whatever his filters say.
        is ChatFilterChange.Keep -> buildJsonObject {
            putJsonArray("chats") { addJsonObject { put("chat", chat) } }
            put("archived", false)
        }
    }

private fun filter(fields: JsonObjectBuilder.() -> Unit) = buildJsonObject { putJsonObject("filter", fields) }
