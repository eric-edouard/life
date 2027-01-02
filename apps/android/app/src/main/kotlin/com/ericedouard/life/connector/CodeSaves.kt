package com.ericedouard.life.connector

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

@Serializable
internal class CodeSaves(val vault: String, val records: List<Record>, val deleted: List<String>) {
    @Serializable
    data class Record(val id: String, val sealed: String)

    @Serializable
    class Change(
        val vault: String,
        val save: Record? = null,
        val remove: String? = null,
        val unlessCommitted: Boolean? = null,
        val create: Boolean? = null,
    )
}

internal suspend fun LifeAPI.readCodeSaves(): CodeSaves? = exchange("/code-saves", { get() }, cancelCallOnCancel = true) { response ->
    val source = response.body.source()
    if (source.request(8 * 1024 * 1024L + 1)) throw LifeError.Failed("Encrypted saves are full.")
    parseCodeSaves(source.readUtf8())
}

internal fun parseCodeSaves(body: String): CodeSaves? = try {
    Json.decodeFromString<CodeSaves?>(body)
} catch (_: IllegalArgumentException) {
    throw LifeError.Failed("Life's answer is not readable.")
}

internal suspend fun LifeAPI.changeCodeSaves(change: CodeSaves.Change) {
    exchange("/code-saves", { post(Json.encodeToString(change).toRequestBody("application/json".toMediaType())) }) { Unit }
}
