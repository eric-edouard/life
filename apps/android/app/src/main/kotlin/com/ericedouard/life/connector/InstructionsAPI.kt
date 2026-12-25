package com.ericedouard.life.connector

import com.ericedouard.life.settings.InstructionRequest
import com.ericedouard.life.settings.InstructionsView
import com.ericedouard.life.settings.Yesterday
import com.ericedouard.life.settings.text
import com.ericedouard.life.thread.SavedLineAnswer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** His instructions, with every one he replaced or ended (`read_instructions`); `held` itself when nothing changed since. */
suspend fun LifeAPI.readInstructions(held: InstructionsView? = null): InstructionsView {
    val history = mutableListOf<JsonElement>()
    val cursors = mutableSetOf<String>()
    var cursor: String? = null
    while (true) {
        val text = call("read_instructions", buildJsonObject {
            put("history", true)
            put("limit", 100)
            if (cursor == null) held?.version?.let { put("ifNot", it) } else put("cursor", cursor)
        })
        val read = withContext(Dispatchers.Default) {
            failingAsLifeError {
                val page = LifeAPI.json.parseToJsonElement(text).jsonObject
                if (cursor == null && held != null && page["unchanged"] == JsonPrimitive(true)) return@failingAsLifeError held
                history += page["history"]?.jsonArray.orEmpty()
                cursor = page["next"]?.text
                cursor?.let { require(cursors.add(it)) { "the same page twice" } }
                if (cursor == null) LifeAPI.json.decodeFromJsonElement<InstructionsView>(JsonObject(page + ("history" to JsonArray(history)))) else null
            }
        }
        if (read != null) return read
    }
}

/** His instruction, made on his screen (`apply_owner_instruction`). */
suspend fun LifeAPI.applyOwnerInstruction(request: InstructionRequest) {
    call("apply_owner_instruction", JsonObject(LifeAPI.json.encodeToJsonElement(request).jsonObject + ("via" to JsonPrimitive("tap"))), isChange = true)
}

/** Deletes one, `said` its own words: Life says first what would go, then does it (`delete_from_memory`). */
suspend fun LifeAPI.deleteInstruction(id: String, said: String) {
    val deletion = buildJsonObject {
        putJsonArray("refs") { add(id) }
        put("said", said)
    }
    val preview = call("delete_from_memory", deletion)
    val confirm = failingAsLifeError { requireNotNull(LifeAPI.json.parseToJsonElement(preview).jsonObject["confirm"]?.text) { "no preview" } }
    call("delete_from_memory", JsonObject(deletion + ("confirm" to JsonPrimitive(confirm))), isChange = true)
}

/** Removes one saved line (`msg:told-life|…`) via `delete_from_memory`: preview first (`confirm = null`), then delete on its digest. */
suspend fun LifeAPI.removeSavedLine(ref: String, said: String, confirm: String? = null): SavedLineAnswer {
    val args = buildJsonObject {
        putJsonArray("refs") { add(ref) }
        put("said", said)
        confirm?.let { put("confirm", it) }
    }
    val reply = call("delete_from_memory", args, isChange = confirm != null, silenceSeconds = 60)
    return failingAsLifeError { SavedLineAnswer.parse(reply, LifeAPI.json) }
}

/** What Life asked or told him yesterday (`read_settings`, its notifications alone); null when it has no such day. */
suspend fun LifeAPI.readYesterday(): Yesterday? {
    val text = call("read_settings", buildJsonObject { put("section", "notifications") })
    return withContext(Dispatchers.Default) {
        failingAsLifeError {
            LifeAPI.json.parseToJsonElement(text).jsonObject["yesterday"]?.takeIf { it != JsonNull }?.let { LifeAPI.json.decodeFromJsonElement<Yesterday>(it) }
        }
    }
}
