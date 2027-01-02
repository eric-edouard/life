package com.ericedouard.life.settings.privacy

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The paired computer's backup folders that this phone may start a backup into (`GET /backup`, `HostBackup.swift`). */
@Serializable
data class HostBackup(val folders: List<Folder> = emptyList(), val isKeyUnsaved: Boolean) {
    @Serializable
    data class Folder(
        val name: String,
        val path: String,
        val free: String? = null,
    )
}

@Serializable
private data class BackupStartResponse(val key: String)

/** Reads cloud folders offered by the computer for encrypted backups. Encrypted Mac link only. */
suspend fun LifeAPI.readHostBackup(): HostBackup {
    val reply = exchange("/backup", isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    return failingAsLifeError { LifeAPI.json.decodeFromString(reply.text) }
}

/** Starts backup in `folder` and returns its recovery key. Never logged or included in errors. Encrypted Mac link only. */
suspend fun LifeAPI.startHostBackup(folder: String): String {
    val body = buildJsonObject { put("folder", folder) }.toString()
    val reply = exchange("/backup/start", body = body, isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Backup didn’t start. Try again." }, reply.code)
    return failingAsLifeError { LifeAPI.json.decodeFromString<BackupStartResponse>(reply.text).key }
}

/** Tells the computer this phone has safely kept the recovery key so it stops offering it. */
suspend fun LifeAPI.saidBackupKeyKept(keyId: String) {
    val reply = exchange("/backup/key-saved", body = buildJsonObject { put("keyId", keyId) }.toString(), isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    val status = failingAsLifeError { LifeAPI.json.decodeFromString<HostBackup>(reply.text) }
    if (status.isKeyUnsaved) throw LifeError.Failed("Your computer still needs confirmation.", 409)
}

@Serializable
private data class RecoveryKeyResponse(val key: String? = null)

/** The computer's recovery key until this phone says it has it, null after or when there is none. Encrypted Mac link only. */
suspend fun LifeAPI.askForRecoveryKey(): String? {
    val reply = exchange("/recovery-key", body = "{}", isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    return failingAsLifeError { LifeAPI.json.decodeFromString<RecoveryKeyResponse>(reply.text).key }
}
