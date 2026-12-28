package com.ericedouard.life.pluginchat

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/** One selectable model from the plugin's live list. */
@Serializable
data class PluginChatModelChoice(
    val id: String = "",
    val name: String = "",
)

/** The three switches fixed at the first message and remembered when empty. */
@Serializable
data class PluginChatSwitches(
    val continueConversation: Boolean = false,
    val knowsSituation: Boolean = false,
    val accessToLife: Boolean = false,
) {
    /** Access to Life always implies Knows my situation. */
    fun normalized(): PluginChatSwitches =
        if (accessToLife && !knowsSituation) copy(knowsSituation = true) else this

    fun withContinueConversation(on: Boolean): PluginChatSwitches =
        copy(continueConversation = on).normalized()

    fun withKnowsSituation(on: Boolean): PluginChatSwitches =
        if (accessToLife) copy(knowsSituation = true) else copy(knowsSituation = on)

    fun withAccessToLife(on: Boolean): PluginChatSwitches =
        if (on) copy(accessToLife = true, knowsSituation = true) else copy(accessToLife = false)
}

/** One settled message in the plugin chat. The running answer is never in `messages`. */
@Serializable
data class PluginChatMessage(
    val id: String = "",
    val by: String = "",
    val text: String = "",
    val at: String = "",
    val ended: String = "done",
    val why: String? = null,
) {
    val isOwner: Boolean get() = by == "owner"
    val isModel: Boolean get() = by == "model"
    val isStopped: Boolean get() = ended == "stopped"
    val isFailed: Boolean get() = ended == "failed"
}

/** Whole wire state of `/plugin-chat` and `{"chat": ...}` stream events (plan decision 7). */
@Serializable
data class PluginChatState(
    val name: String = "",
    val model: PluginChatModelChoice = PluginChatModelChoice(),
    val models: List<PluginChatModelChoice> = emptyList(),
    val switches: PluginChatSwitches = PluginChatSwitches(),
    val messages: List<PluginChatMessage> = emptyList(),
    val isReplying: Boolean = false,
    val deletion: String? = null,
    val unavailable: String? = null,
) {
    val isDeleting: Boolean get() = deletion == "deleting" || deletion == "retrying"
    val isRetryingDelete: Boolean get() = deletion == "retrying"
    val hasMessages: Boolean get() = messages.isNotEmpty() || isReplying
}

/** One decoded NDJSON line from `GET /plugin-chat/stream`. */
sealed interface PluginChatEvent {
    data class Chat(val state: PluginChatState) : PluginChatEvent
    data class Reply(val text: String) : PluginChatEvent
}

/** Decodes one NDJSON line from `/plugin-chat/stream`. Empty keepalives and unknown shapes return null. */
internal fun parsePluginChatStreamLine(raw: String): PluginChatEvent? {
    val line = raw.removeSuffix("\r").trim()
    if (line.isEmpty()) return null
    val obj = runCatching { LifeAPI.json.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: return null
    obj["chat"]?.let { chatElement ->
        val state = runCatching { LifeAPI.json.decodeFromJsonElement<PluginChatState>(chatElement) }.getOrNull()
        if (state != null) return PluginChatEvent.Chat(state)
    }
    obj["reply"]?.jsonPrimitive?.contentOrNull?.let { replyText ->
        return PluginChatEvent.Reply(replyText)
    }
    return null
}

private val JSON_MEDIA = "application/json".toMediaType()

/** Keepalives arrive every 15 s; 45 s of silence means the stream dropped. */
internal const val PLUGIN_CHAT_STREAM_IDLE_SECONDS = 45L

/** `GET /plugin-chat`: returns the current state, or null on 204 (no chat plugin and no kept chat). */
suspend fun LifeAPI.readPluginChat(): PluginChatState? = exchange(
    path = "/plugin-chat",
    ask = { get() },
) { response ->
    if (response.code == 204) null else readable<PluginChatState>(response.body.string())
}

/** `GET /plugin-chat/stream`: NDJSON stream of `chat` states, `reply` snapshots, and empty keepalives. */
suspend fun LifeAPI.streamPluginChat(
    onGone: () -> Unit,
    onEvent: (PluginChatEvent) -> Unit,
) {
    stream("/plugin-chat/stream", idleSeconds = PLUGIN_CHAT_STREAM_IDLE_SECONDS) { response ->
        if (response.code == 204) {
            onGone()
            return@stream
        }
        if (response.code !in 200..299) throw MCPClient.refusalOf(response)
        val source = response.body.source()
        while (true) {
            val line = source.readUtf8Line() ?: break
            parsePluginChatStreamLine(line)?.let(onEvent)
        }
    }
}

/** `POST /plugin-chat/send`: 202 accepted, same `id` twice sends once, `switches` count on first message only. */
suspend fun LifeAPI.sendPluginChat(
    id: String,
    text: String,
    model: String,
    switches: PluginChatSwitches,
) {
    val normalized = switches.normalized()
    val body = buildJsonObject {
        put("id", id)
        put("text", text)
        put("model", model)
        putJsonObject("switches") {
            put("continueConversation", normalized.continueConversation)
            put("knowsSituation", normalized.knowsSituation)
            put("accessToLife", normalized.accessToLife)
        }
    }.toString()
    exchange(
        path = "/plugin-chat/send",
        ask = { post(body.toRequestBody(JSON_MEDIA)) },
    ) {}
}

/** `POST /plugin-chat/model`: 202 accepted. */
suspend fun LifeAPI.selectPluginChatModel(model: String) {
    val body = buildJsonObject { put("model", model) }.toString()
    exchange(
        path = "/plugin-chat/model",
        ask = { post(body.toRequestBody(JSON_MEDIA)) },
    ) {}
}

/** `POST /plugin-chat/stop`: 202 accepted. */
suspend fun LifeAPI.stopPluginChat() {
    exchange(
        path = "/plugin-chat/stop",
        ask = { post("{}".toRequestBody(JSON_MEDIA)) },
    ) {}
}

/** `POST /plugin-chat/delete`: 202 accepted. */
suspend fun LifeAPI.deletePluginChat() {
    exchange(
        path = "/plugin-chat/delete",
        ask = { post("{}".toRequestBody(JSON_MEDIA)) },
    ) {}
}
