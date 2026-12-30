package com.ericedouard.life.messaging

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

@Serializable
internal class CodeSaves(val vault: String, val records: List<Record>, val deleted: List<String>) {
    @Serializable
    data class Record(val id: String, val sealed: String) {
        constructor(record: VaultRecovery.Record) : this(record.id, Base64.getEncoder().encodeToString(record.sealed))
        fun decoded() = VaultRecovery.Record(id, Base64.getDecoder().decode(sealed))
    }

    @Serializable
    class Change(val vault: String, val save: Record? = null, val remove: String? = null)
}

internal suspend fun LifeAPI.readCodeSaves(): CodeSaves? = readable(phoneOnly("/code-saves", null, 15))

internal suspend fun LifeAPI.changeCodeSaves(change: CodeSaves.Change) {
    phoneOnly("/code-saves", Json.encodeToJsonElement(change).jsonObject, 15)
}
