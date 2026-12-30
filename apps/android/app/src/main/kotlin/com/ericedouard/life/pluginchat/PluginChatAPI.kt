package com.ericedouard.life.pluginchat

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readable
import com.ericedouard.life.files.ThreadFile
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.buffer
import okio.sink
import java.io.File
import java.net.URLEncoder

/** One selectable model from the plugin's live list. */
@Serializable
data class PluginChatModelChoice(
    val id: String = "",
    val name: String = "",
    val detail: String? = null,
    val variant: String? = null,
    val family: String = "",
    val takesPictures: Boolean = true,
) {
    val effectiveFamily: String get() = family.ifBlank { id }
    /** Display name for UI; never falls back to a raw id. */
    val displayName: String get() = name.trim().ifEmpty { "Model" }
    val cleanDetail: String? get() = detail?.trim()?.ifEmpty { null }
    val cleanVariant: String? get() = variant?.trim()?.ifEmpty { null }

    /** Muted detail beside the model's name in the top pill (detail, variant, or both). */
    val pillDetail: String?
        get() = listOfNotNull(cleanDetail, cleanVariant).joinToString(" · ").ifEmpty { null }

    /** Spoken description for TalkBack: name and detail/variant, never an id. */
    val spokenLabel: String
        get() = listOfNotNull(name.trim().ifEmpty { null }, cleanDetail, cleanVariant)
            .joinToString(", ")
            .ifEmpty { "Model" }
}

/** Models grouped by `family` so the picker shows each family once and offers its variants apart. */
data class PluginChatModelFamily(
    val family: String,
    val name: String,
    val detail: String?,
    val takesPictures: Boolean,
    val choices: List<PluginChatModelChoice>,
) {
    val hasVariants: Boolean get() = choices.size > 1
    val defaultChoice: PluginChatModelChoice
        get() = choices.firstOrNull { it.cleanVariant == null } ?: choices.first()

    val spokenLabel: String
        get() = listOfNotNull(
            name.trim().ifEmpty { null },
            detail?.trim()?.ifEmpty { null },
            if (!takesPictures) "No pictures" else null,
        ).joinToString(", ").ifEmpty { "Model" }
}

/** Groups `models` by `effectiveFamily`, preserving wire order. */
internal fun groupModelFamilies(models: List<PluginChatModelChoice>): List<PluginChatModelFamily> {
    if (models.isEmpty()) return emptyList()
    val grouped = LinkedHashMap<String, MutableList<PluginChatModelChoice>>()
    for (choice in models) {
        grouped.getOrPut(choice.effectiveFamily) { mutableListOf() }.add(choice)
    }
    return grouped.map { (family, choices) ->
        val lead = choices.firstOrNull { it.cleanVariant == null } ?: choices.first()
        PluginChatModelFamily(
            family = family,
            name = lead.displayName,
            detail = lead.cleanDetail,
            takesPictures = choices.any { it.takesPictures },
            choices = choices,
        )
    }
}

/** The three switches fixed at the first message and remembered when empty. */
@Serializable
data class PluginChatSwitches(
    val continueConversation: Boolean = false,
    val knowsSituation: Boolean = false,
    val accessToLife: Boolean = false,
) {
    /** It gets nothing of Life's: no recent conversation, situation or lookup. */
    val isApart: Boolean get() = !continueConversation && !knowsSituation && !accessToLife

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

/** One file attached to a settled message in the side chat. */
@Serializable
data class PluginChatFile(
    val id: String = "",
    val name: String = "",
    val type: String = "application/octet-stream",
    val size: Long? = null,
) {
    val isImage: Boolean get() = type.startsWith("image/")
    fun asThreadFile(): ThreadFile = ThreadFile(id = id, name = name, type = type, size = size)
}

/** Live work step while a reply is under way and before its words arrive. */
@Serializable
data class PluginChatStep(
    val verb: String = "",
    val what: String? = null,
)

/** One settled message in the plugin chat. The running answer is never in `messages`. */
@Serializable
data class PluginChatMessage(
    val id: String = "",
    val by: String = "",
    val text: String = "",
    val at: String = "",
    val ended: String = "done",
    val why: String? = null,
    val files: List<PluginChatFile> = emptyList(),
) {
    val isOwner: Boolean get() = by == "owner"
    val isModel: Boolean get() = by == "model"
    val isStopped: Boolean get() = ended == "stopped"
    val isFailed: Boolean get() = ended == "failed"
}

/** What is left with the plugin's host: `fraction` of the most it held, and the same in words. */
@Serializable
data class PluginChatBudget(
    val fraction: Float,
    val text: String,
)

/** Optional icon metadata carried on `/plugin-chat` responses. */
@Serializable
data class PluginChatAppearance(
    val symbol: String? = null,
    val path: String? = null,
    val iconPaths: List<String>? = null,
)

/** Whole wire state of `/plugin-chat` and `{"chat": ...}` stream events (plan decision 7). */
@Serializable
data class PluginChatState(
    val name: String = "",
    val model: PluginChatModelChoice = PluginChatModelChoice(),
    val models: List<PluginChatModelChoice> = emptyList(),
    val switches: PluginChatSwitches = PluginChatSwitches(),
    val messages: List<PluginChatMessage> = emptyList(),
    val isReplying: Boolean = false,
    val step: PluginChatStep? = null,
    val budget: PluginChatBudget? = null,
    val deletion: String? = null,
    val unavailable: String? = null,
    val pluginId: String? = null,
    val appearance: PluginChatAppearance? = null,
) {
    val isDeleting: Boolean get() = deletion == "deleting" || deletion == "retrying"
    val isRetryingDelete: Boolean get() = deletion == "retrying"
    val hasMessages: Boolean get() = messages.isNotEmpty() || isReplying
}

/** One local file to send as a multipart `files` part on `POST /plugin-chat/send`. */
data class PluginChatUploadFile(
    val name: String,
    val type: String,
    val file: File,
)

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
private val OCTET_MEDIA = "application/octet-stream".toMediaType()

/** Keepalives arrive every 15 s; 45 s of silence means the stream dropped. */
internal const val PLUGIN_CHAT_STREAM_IDLE_SECONDS = 45L

/** Builds the JSON or multipart body for `POST /plugin-chat/send`. */
internal fun buildPluginChatSendRequestBody(
    id: String,
    text: String,
    model: String,
    switches: PluginChatSwitches,
    again: String? = null,
    files: List<PluginChatUploadFile> = emptyList(),
): RequestBody {
    val normalized = switches.normalized()
    val payload = buildJsonObject {
        put("id", id)
        put("text", text)
        put("model", model)
        putJsonObject("switches") {
            put("continueConversation", normalized.continueConversation)
            put("knowsSituation", normalized.knowsSituation)
            put("accessToLife", normalized.accessToLife)
        }
        if (again != null) put("again", again)
    }.toString()
    if (files.isEmpty()) {
        return payload.toRequestBody(JSON_MEDIA)
    }
    val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
    builder.addFormDataPart("message", null, payload.toRequestBody(JSON_MEDIA))
    for (file in files) {
        val mediaType = file.type.toMediaTypeOrNull() ?: OCTET_MEDIA
        builder.addFormDataPart("files", file.name, file.file.asRequestBody(mediaType))
    }
    return builder.build()
}

/** `GET /plugin-chat`: returns the current state, or null on 204 (no chat plugin and no kept chat). */
suspend fun LifeAPI.readPluginChat(): PluginChatState? = exchange(
    path = "/plugin-chat",
    ask = { get() },
    cancelCallOnCancel = true,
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
    again: String? = null,
    files: List<PluginChatUploadFile> = emptyList(),
) {
    val body = buildPluginChatSendRequestBody(id, text, model, switches, again, files)
    exchange(
        path = "/plugin-chat/send",
        ask = { post(body) },
        cancelCallOnCancel = true,
    ) {}
}

/** `GET /plugin-chat/files/:id`: downloads one file of the current side chat to `to`, whole or not at all. */
suspend fun LifeAPI.readPluginChatFile(id: String, to: File) {
    val safeId = id.trim()
    if (safeId.isEmpty() || safeId.contains('/') || safeId.contains('\\') || safeId.contains("..")) {
        throw LifeError.Failed("Life couldn’t open this file.")
    }
    val encoded = URLEncoder.encode(safeId, "UTF-8").replace("+", "%20")
    to.parentFile?.mkdirs()
    val part = File(to.path + ".part")
    try {
        exchange("/plugin-chat/files/$encoded", { get() }) { answer ->
            part.sink().buffer().use { it.writeAll(answer.body.source()) }
        }
        if (!part.renameTo(to)) throw LifeError.Failed("This phone could not keep the file.")
    } finally {
        part.delete()
    }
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
